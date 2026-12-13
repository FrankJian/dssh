import {sqlVocabulary,sqlCompletionRank} from './completionVocabulary.ts';
import type {DatabaseQueryTarget} from "../models/database.ts";
import * as api from "../services/database.ts";
import type * as Monaco from "monaco-editor";
import {defaultDatabaseSchema} from "./catalogView.ts";

export interface CompletionTable {name:string;kind:string}
export interface CompletionColumn {name:string;type:string}
export interface CompletionSource {
  target:DatabaseQueryTarget;
  defaultSchema:string|null;
  engine?:string;
  schemas?():Promise<string[]>;
  objects?(schema:string|null):Promise<CompletionTable[]>;
  columns?(schema:string|null,table:string):Promise<CompletionColumn[]>;
}

export interface SqlCompletionContext {
  prefix:string;
  qualifier:string|null;
  role:"table"|"column"|"schema"|"auto";
}

const TABLE_KEYWORD=/(?:^|[\s,(])(?:FROM|JOIN|UPDATE|INTO|TABLE)\s+(?:[A-Za-z_][A-Za-z0-9_$]*)?$/i;
const TABLE_REF=/(?:^|[\s,(])(?:FROM|JOIN|UPDATE|INTO)\s+([A-Za-z_][A-Za-z0-9_$]*)(?:\s*\.\s*([A-Za-z_][A-Za-z0-9_$]*))?(?:\s+(?:AS\s+)?([A-Za-z_][A-Za-z0-9_$]*))?/gi;
const NOT_ALIAS=new Set(["where","on","join","left","right","inner","outer","full","cross","group","order","limit","offset","union","returning","set","using","natural","as"]);

/** Returns the statement containing the cursor; completion never crosses `;`. */
function statementStart(sql:string,offset:number):number{
  let start=0,quote:null|"'"|'"'=null;
  for(let index=0;index<offset;index++){
    const char=sql[index];
    if(quote){
      if(char===quote){
        if(sql[index+1]===quote){index++;continue;}
        quote=null;
      }
      continue;
    }
    if(char==="'"||char==='"'){quote=char;continue;}
    if(char===";")start=index+1;
  }
  return start;
}

/** Conservative: avoid suggesting inside a string or a line/block comment. */
function inLiteralOrComment(sql:string,start:number,offset:number):boolean{
  let quote:null|"'"|'"'=null,block=false,line=false;
  for(let index=start;index<offset;index++){
    const char=sql[index],next=sql[index+1];
    if(line){if(char==="\n")line=false;continue;}
    if(block){if(char==="*"&&next==="/"){block=false;index++;}continue;}
    if(quote){
      if(char===quote){
        if(sql[index+1]===quote){index++;continue;}
        quote=null;
      }
      continue;
    }
    if(char==="-"&&next==="-"){line=true;index++;continue;}
    if(char==="/"&&next==="*"){block=true;index++;continue;}
    if(char==="'"||char==='"')quote=char;
  }
  return !!quote||block||line;
}

/**
 * Minimal, engine-neutral completion context. The provider resolves an
 * ambiguous qualifier as an alias first, then as a schema, then as a table.
 */
export function sqlCompletionContext(sql:string,offset:number):SqlCompletionContext|null{
  const clamped=Math.max(0,Math.min(offset,sql.length));
  const start=statementStart(sql,clamped);
  if(inLiteralOrComment(sql,start,clamped))return null;
  const before=sql.slice(start,clamped);
  // Keywords are not table names; only trigger table completion when the word
  // after FROM/JOIN/INTO is still being typed.
  const reference=before.match(/[A-Za-z_][A-Za-z0-9_$]*(?:\s*\.\s*(?:[A-Za-z_][A-Za-z0-9_$]*)?)*$/)?.[0]??"";
  const parts=reference.split(".").map(part=>part.trim());
  const prefix=parts[parts.length-1]??"";
  const qualifier=parts.length>1?(parts[parts.length-2]||null):null;
  if(qualifier)return {prefix,qualifier,role:"auto"};
  // `FROM ` or `JOIN ` with an empty prefix is table context; a partially
  // typed table name is handled by the same regex and keeps the prefix.
  if(TABLE_KEYWORD.test(before))return {prefix,qualifier:null,role:"table"};
  return {prefix,qualifier:null,role:"column"};
}

export interface TableReference {schema:string|null;table:string;alias:string|null}

/** Extracts a bounded list of real FROM/JOIN/UPDATE/INTO references. */
export function tableReferences(sql:string,offset=sql.length,max=8):TableReference[]{
  const start=statementStart(sql,offset);
  const statement=sql.slice(start,offset);
  const refs:TableReference[]=[];
  for(const match of statement.matchAll(TABLE_REF)){
    const [,first,second,alias]=match;
    const schema=second?first:null;
    const table=second??first;
    const candidate=alias&&!NOT_ALIAS.has(alias.toLowerCase())?alias:null;
    refs.push({schema,table,alias:candidate});
    if(refs.length>=max)break;
  }
  return refs;
}

/**
 * Per-model source registry. A single Monaco provider serves every SQL model,
 * but only models with an active database pane return catalog suggestions.
 * Caches are bounded and keyed by the physical session generation, so an old
 * completion cannot be reused after reconnecting or changing configuration.
 */
const sources=new Map<string,CompletionSource>();
type CompletionCache={expires:number;schemas?:Promise<string[]>;objects:Map<string,Promise<CompletionTable[]>>;columns:Map<string,Promise<CompletionColumn[]>>};
const caches=new Map<string,CompletionCache>();
let provider:Monaco.IDisposable|null=null;
let providerApi:typeof Monaco|null=null;
const CACHE_MS=30_000, CACHE_ENTRIES=16;

function cached(source:CompletionSource){
  const key=`${source.target.sessionId}:${source.target.sessionGeneration}`;
  const now=Date.now();
  const existing=caches.get(key);
  if(existing&&existing.expires>now)return existing;
  if(caches.size>=CACHE_ENTRIES)caches.delete(caches.keys().next().value!);
  const next:CompletionCache={expires:now+CACHE_MS,objects:new Map<string,Promise<CompletionTable[]>>(),columns:new Map<string,Promise<CompletionColumn[]>>()};
  caches.set(key,next);
  return next;
}

function apiSource(source:CompletionSource){
  const target=source.target;
  const schemas=source.schemas??(async()=>{
    const page=await api.getDatabaseCatalog({target,query:{section:"schemas",schema:null,object:null,search:"",after:null,limit:200},refresh:false});
    if(page.status==="permissionRequired"||page.status==="unavailable")throw new Error("没有可读取的 schema。");
    return page.status==="unsupported"?[]:page.rows.flatMap(row=>row[0]?.text?[row[0].text]:[]);
  });
  const objects=source.objects??(async(schema:string|null)=>{
    const page=await api.getDatabaseCatalog({target,query:{section:"objects",schema,object:null,search:"",after:null,limit:100},refresh:false});
    if(page.status==="permissionRequired"||page.status==="unavailable")return [];
    return page.rows.flatMap(row=>{const name=row[0]?.text;return name?[{name,kind:row[1]?.text??"table"}]:[]});
  });
  const columns=source.columns??(async(schema:string|null,table:string)=>{
    const page=await api.getDatabaseCatalog({target,query:{section:"columns",schema,object:table,search:"",after:null,limit:200},refresh:false});
    if(page.status==="permissionRequired"||page.status==="unavailable"||page.status==="unsupported")return [];
    return page.rows.flatMap(row=>{const name=row[0]?.text;return name?[{name,type:row[2]?.text??""}]:[]});
  });
  return {schemas,objects,columns};
}

export async function suggestDatabaseCompletion(source:CompletionSource,context:SqlCompletionContext,sql:string,offset:number):Promise<Monaco.languages.CompletionItem[]>{
  const cache=cached(source);
  const apiSourceValue=apiSource(source);
  const schemaList=async()=>{
    cache.schemas??=apiSourceValue.schemas();
    return cache.schemas;
  };
  const objectList=async(schema:string|null)=>{
    const key=schema??"";
    let pending=cache.objects.get(key);
    if(!pending){pending=apiSourceValue.objects(schema);cache.objects.set(key,pending);}
    return pending;
  };
  const columnList=async(schema:string|null,table:string)=>{
    const key=`${schema??""}.${table}`;
    let pending=cache.columns.get(key);
    if(!pending){pending=apiSourceValue.columns(schema,table);cache.columns.set(key,pending);}
    return pending;
  };
  const lower=context.prefix.toLowerCase();
  const match=(name:string)=>name.toLowerCase().startsWith(lower)||name.toLowerCase().includes(lower);
  const defaultSchema=source.defaultSchema??defaultDatabaseSchema(source.engine??"",await schemaList(),null);
  const refs=tableReferences(sql,offset);
  let targetSchema=defaultSchema;
  let reason:"table"|"column"="column";
  if(context.qualifier){
    const qualified=context.qualifier;
    if(refs.some(ref=>ref.alias?.toLowerCase()===qualified.toLowerCase()||ref.table.toLowerCase()===qualified.toLowerCase()))reason="column";
    else if((await schemaList()).some(schema=>schema.toLowerCase()===qualified.toLowerCase())){reason="table";targetSchema=qualified;}
    else reason="column";
  }else if(context.role==="table")reason="table";
  const range={startLineNumber:1,startColumn:1,endLineNumber:1,endColumn:1};
  if(reason==="table"){
    const objects=await objectList(targetSchema);
    return objects.filter(object=>match(object.name)).slice(0,100).map(object=>({label:object.name,kind:providerApi!.languages.CompletionItemKind.Struct,detail:`${targetSchema??"default"} · ${object.kind}`,insertText:object.name,range}));
  }
  const selected=context.qualifier
    ? refs.filter(ref=>ref.alias?.toLowerCase()===context.qualifier!.toLowerCase()||ref.table.toLowerCase()===context.qualifier!.toLowerCase())
    : refs;
  if(!selected.length)return [];
  const suggestions:Monaco.languages.CompletionItem[]=[];
  for(const ref of selected.slice(0,4)){
    const columns=await columnList(ref.schema??defaultSchema,ref.table);
    for(const column of columns.filter(column=>match(column.name)).slice(0,200)){
      suggestions.push({label:column.name,kind:providerApi!.languages.CompletionItemKind.Field,detail:`${ref.table} · ${column.type}`,insertText:column.name,range});
      if(suggestions.length>=400)return suggestions;
    }
  }
  return suggestions;
}

/**
 * Registers the shared Monaco provider once and associates this SQL model with
 * one database session. Disposing the result drops the association; it does not
 * unregister other panes' completion sources.
 */
export function registerDatabaseCompletion(monaco:typeof Monaco,model:Monaco.editor.ITextModel,source:CompletionSource):Monaco.IDisposable{
  providerApi=monaco;
  if(!provider){
    provider=monaco.languages.registerCompletionItemProvider("sql",{
      triggerCharacters:["."," ","\n"],
      provideCompletionItems:async(model,position,_context,token)=>{
        const source=sources.get(model.uri.toString());
        if(!source)return {suggestions:[]};
        const word=model.getWordUntilPosition(position);
        const offset=model.getOffsetAt(position);
        const parsed=sqlCompletionContext(model.getValue(),offset);
        if(!parsed)return {suggestions:[]};
        const trailingSpace=model.getLineContent(position.lineNumber)[word.endColumn-1]===' ';
        const range={startLineNumber:position.lineNumber,startColumn:word.startColumn,endLineNumber:position.lineNumber,endColumn:trailingSpace?word.endColumn+1:word.endColumn};
        const keywords=!parsed.qualifier&&parsed.role!=="table"
          ?sqlVocabulary(source.engine??'').flatMap(item=>{
            const rank=sqlCompletionRank(item.label,parsed.prefix);
            if(rank===null)return [];
            return [{label:item.label,insertText:item.insertText,filterText:item.label,preselect:item.label==='SELECT'&&rank===0,
              sortText:`${rank}${item.kind==='keyword'?'0':'1'}${item.label}`,detail:item.detail,range,
              kind:item.kind==='keyword'?monaco.languages.CompletionItemKind.Keyword:item.kind==='function'?monaco.languages.CompletionItemKind.Function:monaco.languages.CompletionItemKind.Snippet,
              insertTextRules:item.kind==='keyword'?undefined:monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet}];
          }):[];
        // Keywords remain available while catalog access is unavailable.
        let metadata:Monaco.languages.CompletionItem[]=[];
        if(parsed.qualifier||parsed.role==="table"||tableReferences(model.getValue(),offset).length){
          try{metadata=await suggestDatabaseCompletion(source,parsed,model.getValue(),offset);}
          catch{/* Catalog failures must not suppress local keyword suggestions. */}
        }
        if(token.isCancellationRequested)return {suggestions:[]};
        return {suggestions:[...metadata,...keywords].map(item=>({...item,insertText:item.insertTextRules?item.insertText:`${item.insertText} `,range}))};
      },
    });
  }
  const key=model.uri.toString();
  sources.set(key,source);
  return {dispose:()=>{sources.delete(key);}};
}

/** Test-only reset; avoids leaking a provider or cache between module instances. */
export function resetDatabaseCompletionForTests(){sources.clear();caches.clear();}
