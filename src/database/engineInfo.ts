import type {DatabaseConfig,DatabaseEngineInfo} from "../models/database.ts";
import {knownDatabaseEngine} from "../models/database.ts";
export function databaseEngineLabel(engine:string):string {
  switch(engine){case "postgres":return "PostgreSQL";case "mysql":return "MySQL";case "mariadb":return "MariaDB";case "sqlite":return "SQLite";default:return engine;}
}
export function databaseDefaultPort(engine:string):number {return engine==="mysql"||engine==="mariadb"?3306:5432;}
export function databaseEngineAvailable(config:DatabaseConfig,infos:readonly DatabaseEngineInfo[]):boolean {
  return knownDatabaseEngine(config.engine)!==null && !!infos.find(info=>info.capabilities.engine===config.engine)?.capabilities.available && (config.engine==="sqlite"?config.target.kind==="file":config.target.kind==="network");
}
