import type { DatabaseBatch, DatabaseColumn, DatabaseQueryEvent, DatabaseQuerySubscription, DatabaseValueKind } from "../models/database.ts";

const TAG_BYTES = 16 * 1024 * 1024;
const WINDOW_BYTES = 64 * 1024 * 1024;
const MAX_BATCH = 1024 * 1024;
interface PackedColumn { kind: DatabaseValueKind; bytes: Uint8Array; ends: Uint32Array; nulls: Uint8Array; truncated: Uint8Array }
interface Block { start: number; rows: number; columns: PackedColumn[]; bytes: number }
export function blockHasTruncatedValues(block: Block){return block.columns.some(column=>column.truncated.some(Boolean));}
export interface ResultSet { id: string; columns: DatabaseColumn[]; blocks: Block[]; rows: number; evictedThrough: number }
export type ResultMessage = {kind:"message";statement:number;message:string}|{kind:"affected";statement:number;rows:string};
export interface Cell { value: string; isNull: boolean; truncated: boolean; binary: boolean }
const decoder = new TextDecoder("utf-8", { fatal: true });
const stores = new Set<DatabaseResultStore>();
let clock = 0;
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
    while([...stores].reduce((sum,store)=>sum+store.bytes,0)>WINDOW_BYTES){
      const oldest=[...stores].filter(store=>[...store.sets.values()].some(set=>set.blocks.length)).sort((a,b)=>a.touched-b.touched)[0];
      if(!oldest?.evict())break;
    }
    this.changed(); return true;
  }
  private decode(batch: DatabaseBatch, start: number, count: number): Block {
    if (!Number.isInteger(batch.rowCount) || batch.rowCount < 1 || batch.rowCount > 500 || batch.columns.length !== count || JSON.stringify(batch).length > MAX_BATCH) invalid();
    let bytes = 128;
    const columns = batch.columns.map(column => {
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
