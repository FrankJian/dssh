import type {DatabaseQueryTarget} from './database';
export type DatabaseCatalogSection='databases'|'schemas'|'collations'|'objects'|'columns'|'indexes'|'foreignKeys'|'ddl';
export interface DatabaseCatalogQuery {section:DatabaseCatalogSection;schema:string|null;object:string|null;search:string;after:string|null;limit:number}
export interface DatabaseCatalogRequest {target:DatabaseQueryTarget;query:DatabaseCatalogQuery;refresh:boolean}
export type DatabaseCatalogStatus='complete'|'truncated'|'permissionRequired'|'unsupported'|'unavailable';
export interface DatabaseCatalogCell {text:string|null;truncated:boolean}
export interface DatabaseCatalogPage {cacheVersion:string;status:DatabaseCatalogStatus;columns:string[];rows:DatabaseCatalogCell[][];next:string|null;visibleOnly:boolean;note:string|null}
