import type {DatabaseCatalogCell} from './databaseCatalog.ts';
import type {DatabaseQueryTarget} from './database.ts';

export type DatabaseBrowseDirection='asc'|'desc';
export type DatabaseBrowseNulls='first'|'last';
export type DatabaseBrowseFilterOp='eq'|'ne'|'lt'|'lte'|'gt'|'gte'|'contains'|'isNull'|'isNotNull';
export type DatabaseBrowseMode='keyset'|'offset';
export interface DatabaseBrowseFilter {column:string;op:DatabaseBrowseFilterOp;value:string|null}
export interface DatabaseBrowseSort {column:string;direction:DatabaseBrowseDirection;nulls:DatabaseBrowseNulls}
export interface DatabaseBrowseRequest {
  target:DatabaseQueryTarget; schema:string|null; table:string; columns:string[];
  filters:DatabaseBrowseFilter[]; sorts:DatabaseBrowseSort[];
  after:(string|null)[]|null; offset:number; limit:number; count:boolean;
  countOnly?:boolean;
}
export interface DatabaseBrowseStatement {sql:string;parameters:string[]}
export interface DatabaseBrowsePage {
  statements?:DatabaseBrowseStatement[];
  mode:DatabaseBrowseMode; offset:number; columns:string[]; rows:DatabaseCatalogCell[][];
  hasMore:boolean; next:(string|null)[]|null; count:string|null; live:boolean; note:string|null;
}
export interface DatabaseBrowseTarget {schema:string|null;table:string}

export const BROWSE_MAX_OFFSET=10_000;
