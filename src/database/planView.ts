export type ExplainMode='plan'|'analyze';

const MAX_SQL=2*1024*1024;

/**
 * Wraps exactly one statement in an engine-specific plan command.
 *
 * The UI never sends a hand-written `EXPLAIN` string: the backend classifier
 * decides whether the wrapped SQL needs production approval. We still reject
 * obvious multi-statement input here so a trailing `;DROP` cannot be smuggled
 * into the analysis, and refuse statements that already carry their own plan
 * prefix (where the engine would reject or reinterpret the nesting).
 */
export function planStatement(sql:string,mode:ExplainMode,engine:string):{ok:true;sql:string}|{ok:false;message:string}{
 const trimmed=sql.trim();
 if(!trimmed)return {ok:false,message:'请先输入或选择要分析的 SQL 语句。'};
 if(trimmed.length>MAX_SQL)return {ok:false,message:'计划分析仅支持 2 MiB 以内的单条语句。'};
 // Unknown engines are not assumed to accept PostgreSQL syntax. Only the
 // engines with a verified plan grammar get an entry point at all.
 if(engine!=='postgres'&&engine!=='mysql'&&engine!=='mariadb'&&engine!=='sqlite')return {ok:false,message:'当前引擎不支持计划分析。'};
 if(mode==='analyze'&&engine==='sqlite')return {ok:false,message:'SQLite 没有可用的实际执行分析；可查看普通查询计划。'};
 if(/^\s*(explain|describe|desc)\b/i.test(trimmed))return {ok:false,message:'不能嵌套分析命令；请直接分析目标语句。'};
 const body=trimmed.replace(/;\s*$/,'');
 if(body.includes(';'))return {ok:false,message:'计划分析一次只接受一条语句，请移除多余的分号内容。'};
 // PostgreSQL and MySQL/MariaDB have different ANALYZE spellings. SQLite
 // supports only the plain EXPLAIN QUERY PLAN form.
 // Keep the plan-only form option-free: the backend treats any EXPLAIN options
 // as unknown and would demand a write approval even for a plain read.
 const prefix=mode==='analyze'?(engine==='mysql'||engine==='mariadb'?'EXPLAIN ANALYZE ':'EXPLAIN ANALYZE '):engine==='sqlite'?'EXPLAIN QUERY PLAN ':'EXPLAIN ';
 return {ok:true,sql:`${prefix}${body}`};
}
