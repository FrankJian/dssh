import type { DatabaseBatch, DatabaseColumn, DatabaseQueryEvent, DatabaseQuerySubscription, DatabaseValueKind } from "../models/database.ts";

const TAG_BYTES = 16 * 1024 * 1024;
const WINDOW_BYTES = 64 * 1024 * 1024;
const MAX_BATCH = 1024 * 1024;
interface PackedColumn { kind: DatabaseValueKind; bytes: Uint8Array; ends: Uint32Array; nulls: Uint8Array; truncated: Uint8Array }
interface Block { start: number; rows: number; columns: PackedColumn[]; bytes: number }
export function blockHasTruncatedValues(block: Block){return block.columns.some(column=>column.truncated.some(Boolean));}
export interface ResultSet { id: string; columns: DatabaseColumn[]; blocks: Block[]; rows: number; evictedThrough: number }
export type ResultMessage = {kind:"message";statement:number;message:string}|{kind:"affected";statement:number;rows:string};
export interface ResultSnapshot {
  sets:{id:string;columns:DatabaseColumn[];rows:number;evictedThrough:number;blocks:{start:number;batch:DatabaseBatch}[]}[];
  messages:ResultMessage[];
  terminal:DatabaseResultStore['terminal'];
  trimmed:boolean;
}
export interface Cell { value: string; isNull: boolean; truncated: boolean; binary: boolean }
const decoder = new TextDecoder("utf-8", { fatal: true });
const stores = new Set<DatabaseResultStore>();
let clock = 0;
const externalCaches=new Map<symbol,{bytes:number;touched:number;evict:()=>void}>();
/** Table pages and packed query results share the same 64 MiB window budget. */
export function reserveDatabasePage(key:symbol,bytes:number,evict:()=>void):boolean {
 if(!Number.isSafeInteger(bytes)||bytes<0||bytes>TAG_BYTES)return false;
 externalCaches.set(key,{bytes,touched:++clock,evict});DatabaseResultStore.trimWindowCache();return externalCaches.has(key);
}
export function touchDatabasePage(key:symbol){const cache=externalCaches.get(key);if(cache)cache.touched=++clock;}
export function releaseDatabasePage(key:symbol){externalCaches.delete(key);}

function invalid(): never { throw new Error("数据库结果格式无效或超过缓存预算。"); }
function bytes64(text: string) { if (text.length > MAX_BATCH * 2) invalid(); return Uint8Array.from(atob(text), c => c.charCodeAt(0)); }
function bit(bytes: Uint8Array, row: number) { return !!(bytes[row >>> 3] & (1 << (row & 7))); }
export function sameQuery(a: DatabaseQuerySubscription, b: DatabaseQuerySubscription) {
  return a.queryId === b.queryId && a.sessionId === b.sessionId && a.sessionGeneration === b.sessionGeneration && a.subscriptionGeneration === b.subscriptionGeneration && a.ownerWindow === b.ownerWindow;
}
/** Keeps packed columns and batch indexes; React receives only a revision number. */
export class DatabaseResultStore {
  sets = new Map<string, ResultSet>();
  identity: DatabaseQuerySubscription | null = null;
  /** Exact submitted SQL (never re-rendered) for explicit full export. */
  submittedSql: string | null = null;
  terminal: Extract<DatabaseQueryEvent["body"], { kind: "finished" }> | null = null;
  messages:ResultMessage[]=[];
  phase:"idle"|"queued"|"running"|"finished"="idle";
  affected: { statement: number; rows: string }[] = [];
  bytes = 0;
  touched = ++clock;
  private metadataBytes = 0;
  private sequence = 0n;
  private version = 0;
  private listeners = new Set<() => void>();
  constructor() {}
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.version;
  private changed() { this.version++; this.listeners.forEach(listener => listener()); }
  begin(identity: DatabaseQuerySubscription, submittedSql?: string) { stores.add(this); this.clear(); this.identity = identity; this.submittedSql = submittedSql ?? null; this.changed(); }
  clear() { this.identity = null; this.submittedSql = null; this.sets.clear(); this.terminal = null; this.affected = []; this.messages=[];this.phase="idle";this.bytes = 0; this.metadataBytes = 0; this.sequence = 0n; }
  dispose() { this.clear(); stores.delete(this); this.listeners.clear(); }
  /** Returns false for an old generation: callers must not ACK stale messages. */
  ingest(event: DatabaseQueryEvent): boolean {
    if (!this.identity || !sameQuery(this.identity, event.query)) return false;
    const body = event.body;
    if (this.terminal) return false;
    if(body.kind==="queued")this.phase="queued";
    else if(body.kind==="started")this.phase="running";
    else if (body.kind === "columns") {
      if (this.sets.has(body.resultSetId) || !body.columns.length || body.columns.length > 4096 || this.sets.size >= 1000) invalid();
      const bytes = JSON.stringify(body.columns).length * 2 + body.columns.length * 128;
      if (this.metadataBytes + bytes > 1024 * 1024) invalid();
      this.metadataBytes += bytes; this.bytes += bytes;
      this.sets.set(body.resultSetId, { id: body.resultSetId, columns: body.columns, blocks: [], rows: 0, evictedThrough: 0 });
    } else if (body.kind === "batch") {
      const set = this.sets.get(body.resultSetId);
      if (!set || !/^[1-9]\d*$/.test(body.sequence) || BigInt(body.sequence) !== this.sequence + 1n) invalid();
      const block = this.decode(body.batch, set.rows, set.columns.length);
      set.blocks.push(block); set.rows += block.rows; this.bytes += block.bytes;
      this.sequence = BigInt(body.sequence); this.touched = ++clock;
    } else if (body.kind === "finished") {this.terminal = body;this.phase="finished";}
    else if (body.kind === "affected") { if (this.affected.length >= 1000 || this.messages.length>=2000) invalid(); this.affected.push({ statement: body.statementIndex, rows: body.rowsAffected });this.messages.push({kind:"affected",statement:body.statementIndex,rows:body.rowsAffected}); }
    else if(body.kind==="message"){
      const size=body.message.length*2+64;
      if(size>32*1024 || this.metadataBytes+size>1024*1024 || this.messages.length>=2000)invalid();
      this.metadataBytes+=size;this.bytes+=size;this.messages.push({kind:"message",statement:body.statementIndex,message:body.message});
    }
    while(this.bytes>TAG_BYTES && this.evict()){}
    DatabaseResultStore.trimWindowCache();
    this.changed(); return true;
  }
  /** Preserve packed batches within a separate 1 MiB transfer budget. */
  capture():ResultSnapshot {
    const result:ResultSnapshot={sets:[],messages:[],terminal:this.terminal,trimmed:false};
    const size=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value)).byteLength;
    let budget=1024*1024-size(result)-256;
    for(const message of this.messages){const bytes=size(message)+1;if(bytes>budget){result.trimmed=true;break;}result.messages.push(message);budget-=bytes;}
    for(const set of this.sets.values()){
      const copy:ResultSnapshot['sets'][number]={id:set.id,columns:set.columns,rows:set.rows,evictedThrough:set.rows,blocks:[]};
      const metadata=size(copy)+1;
      if(metadata>budget){result.trimmed=true;continue;}budget-=metadata;
      // Keep a contiguous tail. Discarding old blocks is explicit, never a replay.
      for(let index=set.blocks.length-1;index>=0;index--){
        const block=set.blocks[index];
        const packed={start:block.start,batch:{rowCount:block.rows,columns:block.columns.map(column=>{
          let binary='';for(let start=0;start<column.bytes.length;start+=8192)binary+=String.fromCharCode(...column.bytes.subarray(start,start+8192));
          return {valueKind:column.kind,data:btoa(binary),ends:Array.from(column.ends),nulls:Array.from(column.nulls),truncated:Array.from(column.truncated)};
        })}};
        const bytes=size(packed)+1;if(bytes>budget){result.trimmed=true;break;}
        budget-=bytes;copy.blocks.unshift(packed);copy.evictedThrough=block.start;
      }
      if(copy.evictedThrough>0)result.trimmed=true;
      result.sets.push(copy);
    }
    return result;
  }
  /** Validate/restore without registering a running subscription or emitting ACKs. */
  restore(snapshot:ResultSnapshot,submittedSql:string|null):void {
    if(new TextEncoder().encode(JSON.stringify(snapshot)).byteLength>1024*1024 || !Array.isArray(snapshot.sets) || snapshot.sets.length>1000 || !Array.isArray(snapshot.messages)||snapshot.messages.length>2000)invalid();
    this.clear();
    for(const set of snapshot.sets){
      if(typeof set.id!=='string'||!set.id||set.id.length>256||!Array.isArray(set.columns)||set.columns.some(column=>!column||typeof column.name!=='string'||typeof column.typeName!=='string'||!(column.nullable===null||typeof column.nullable==='boolean')||!(column.origin===null||typeof column.origin?.table==='string'&&typeof column.origin?.column==='string'&&(column.origin.schema===null||typeof column.origin.schema==='string')))||!Array.isArray(set.blocks)||!Number.isSafeInteger(set.rows)||set.rows<0||!Number.isSafeInteger(set.evictedThrough)||set.evictedThrough<0||set.evictedThrough>set.rows)invalid();
      // Reuse the native column validation and metadata accounting.
      this.identity={queryId:'snapshot',sessionId:'snapshot',sessionGeneration:'snapshot',subscriptionGeneration:'snapshot',ownerWindow:'snapshot'};
      this.ingest({query:this.identity,body:{kind:'columns',resultSetId:set.id,columns:set.columns}});
      const restored=this.sets.get(set.id)!;restored.rows=set.rows;restored.evictedThrough=set.evictedThrough;
      let next=set.evictedThrough;
      for(const packed of set.blocks){if(packed.start!==next)invalid();const block=this.decode(packed.batch,next,set.columns.length);next+=block.rows;restored.blocks.push(block);this.bytes+=block.bytes;}
      if(next!==set.rows)invalid();
    }
    for(const message of snapshot.messages){
      if(!Number.isSafeInteger(message.statement)||message.statement<0)invalid();
      if(message.kind==='message'){
        if(typeof message.message!=='string'||message.message.length>16*1024)invalid();
        this.bytes+=message.message.length*2+64;
      }else if(message.kind==='affected'){
        if(typeof message.rows!=='string'||!/^\d{1,30}$/.test(message.rows))invalid();
        this.affected.push({statement:message.statement,rows:message.rows});
      }else invalid();
    }
    if(typeof snapshot.trimmed!=='boolean')invalid();
    const terminal=snapshot.terminal;
    if(terminal!==null&&(!terminal||terminal.kind!=='finished'||!['done','cancelled','failed','unknown'].includes(terminal.outcome)||!['idle','open','failed','possible','unknown'].includes(terminal.transactionState)||typeof terminal.rowsRead!=='string'||!/^\d{1,30}$/.test(terminal.rowsRead)||typeof terminal.elapsedMicros!=='string'||!/^\d{1,30}$/.test(terminal.elapsedMicros)||!(terminal.truncation===null||['rowLimit','byteLimit','valueLimit'].includes(terminal.truncation))||!(terminal.failure===null||typeof terminal.failure?.code==='string'&&typeof terminal.failure?.message==='string')))invalid();
    this.messages=snapshot.messages;this.terminal=snapshot.terminal;this.submittedSql=submittedSql;
    this.phase=this.terminal?'finished':'idle';this.identity=null;
    if(this.bytes>TAG_BYTES)invalid();
    this.changed();
  }
  activateRestored(identity:DatabaseQuerySubscription){
    this.identity=identity;stores.add(this);this.touched=++clock;
    DatabaseResultStore.trimWindowCache();
    this.changed();
  }
  static trimWindowCache(){
    const total=()=>[...stores].reduce((sum,store)=>sum+store.bytes,0)+[...externalCaches.values()].reduce((sum,cache)=>sum+cache.bytes,0);
    while(total()>WINDOW_BYTES){
      const store=[...stores].filter(store=>[...store.sets.values()].some(set=>set.blocks.length)).sort((a,b)=>a.touched-b.touched)[0];
      const external=[...externalCaches.entries()].sort((a,b)=>a[1].touched-b[1].touched)[0];
      if(external&&(!store||external[1].touched<store.touched)){externalCaches.delete(external[0]);external[1].evict();}
      else if(!store?.evict())break;
    }
  }
  private decode(batch: DatabaseBatch, start: number, count: number): Block {
    if (!Number.isInteger(batch.rowCount) || batch.rowCount < 1 || batch.rowCount > 500 || batch.columns.length !== count || JSON.stringify(batch).length > MAX_BATCH) invalid();
    let bytes = 128;
    const columns = batch.columns.map(column => {
      if (!['text','binary','integer','decimal','boolean','dateTime','json'].includes(column.valueKind)) invalid();
      if (column.ends.length !== batch.rowCount || column.nulls.length !== Math.ceil(batch.rowCount / 8) || column.truncated.length !== column.nulls.length) invalid();
      if (![...column.nulls, ...column.truncated].every(value => Number.isInteger(value) && value >= 0 && value <= 255)) invalid();
      const data = bytes64(column.data); let previous = 0;
      for (const end of column.ends) { if (!Number.isInteger(end) || end < previous || end > data.length || end - previous > 4096) invalid(); previous = end; }
      if (previous !== data.length) invalid();
      if (column.valueKind !== "binary") {
        decoder.decode(data);
        for (const end of column.ends) if (end < data.length && (data[end] & 0xc0) === 0x80) invalid();
      }
      const packed = { kind: column.valueKind, bytes: data, ends: Uint32Array.from(column.ends), nulls: Uint8Array.from(column.nulls), truncated: Uint8Array.from(column.truncated) };
      bytes += data.byteLength + packed.ends.byteLength + packed.nulls.byteLength + packed.truncated.byteLength + 192;
      return packed;
    });
    return { start, rows: batch.rowCount, columns, bytes };
  }
  private evict(): boolean {
    for (const set of this.sets.values()) {
      const block = set.blocks.shift(); if (!block) continue;
      this.bytes -= block.bytes; set.evictedThrough = block.start + block.rows; this.changed(); return true;
    }
    return false;
  }
  cell(setId: string, row: number, column: number): Cell | null {
    this.touched = ++clock;
    const set = this.sets.get(setId); if (!set || row < set.evictedThrough || row >= set.rows) return null;
    let low = 0, high = set.blocks.length - 1;
    while (low <= high) {
      const mid = (low + high) >>> 1; const block = set.blocks[mid];
      if (row < block.start) high = mid - 1;
      else if (row >= block.start + block.rows) low = mid + 1;
      else return decodeCell(block, row, column);
    }
    return null;
  }
  /** Decode an entire row with one block lookup, used by bounded exports. */
  rowCells(setId: string, row: number): Cell[] | null {
    this.touched = ++clock;
    const set = this.sets.get(setId); if (!set || row < set.evictedThrough || row >= set.rows) return null;
    let low = 0, high = set.blocks.length - 1;
    while (low <= high) {
      const mid = (low + high) >>> 1; const block = set.blocks[mid];
      if (row < block.start) high = mid - 1;
      else if (row >= block.start + block.rows) low = mid + 1;
      else return block.columns.map((_, column) => decodeCell(block, row, column)!);
    }
    return null;
  }
}
function decodeCell(block: Block, row: number, column: number): Cell | null {
  const packed = block.columns[column]; if (!packed) return null;
  const local = row - block.start; const start = local ? packed.ends[local - 1] : 0;
  const value = packed.bytes.subarray(start, packed.ends[local]); const binary = packed.kind === "binary";
  return { value: binary ? Array.from(value, byte => byte.toString(16).padStart(2, "0")).join("") : decoder.decode(value), isNull: bit(packed.nulls, local), truncated: bit(packed.truncated, local), binary };
}
