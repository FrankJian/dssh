import type {DatabaseQueryTarget} from './database';
export interface GridField {column:string;value:string|null}
export interface GridChange {kind:'insert'|'update'|'delete';values:GridField[];original:GridField[]}
export interface GridEditRequest {target:DatabaseQueryTarget;schema:string;table:string;changes:GridChange[]}
