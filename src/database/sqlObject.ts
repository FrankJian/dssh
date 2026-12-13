import type {CatalogStructure} from './catalogView';

/** Quote one SQL identifier using the engine's native delimiter. */
export function quoteDatabaseIdentifier(engine:string,name:string):string{
 return engine==='mysql'||engine==='mariadb'?`\`${name.replace(/`/g,'``')}\``:`"${name.replace(/"/g,'""')}"`;
}

/** Build an unexecuted SELECT for the current table and selected columns. */
export function tableSelectSql(engine:string,schema:string|null,table:string,structure:Pick<CatalogStructure,'columns'>):string{
 const scope=schema?`${quoteDatabaseIdentifier(engine,schema)}.${quoteDatabaseIdentifier(engine,table)}`:quoteDatabaseIdentifier(engine,table);
 return `SELECT ${structure.columns.map(column=>quoteDatabaseIdentifier(engine,column.name)).join(', ')} FROM ${scope};`;
}
