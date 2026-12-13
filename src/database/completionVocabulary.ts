/** Local, bounded dialect vocabulary. Catalog suggestions remain session-scoped. */
const common = [
  'SELECT','FROM','WHERE','JOIN','LEFT JOIN','RIGHT JOIN','INNER JOIN','CROSS JOIN','ON','AS',
  'AND','OR','NOT','NULL','IS NULL','IS NOT NULL','IN','EXISTS','BETWEEN','LIKE','DISTINCT',
  'GROUP BY','ORDER BY','HAVING','LIMIT','OFFSET','ASC','DESC','UNION','UNION ALL',
  'INSERT INTO','VALUES','UPDATE','SET','DELETE FROM','CREATE TABLE','ALTER TABLE','DROP TABLE',
  'CREATE VIEW','ALTER VIEW','DROP VIEW','CREATE INDEX','DROP INDEX','CREATE DATABASE','DROP DATABASE',
  'ALTER DATABASE','CREATE TRIGGER','DROP TRIGGER','WITH','RECURSIVE','CASE','WHEN','THEN','ELSE','END',
  'BEGIN','COMMIT','ROLLBACK','SAVEPOINT','RELEASE SAVEPOINT','ROLLBACK TO SAVEPOINT','EXPLAIN',
  'PARTITION BY','OVER','ROWS BETWEEN','CURRENT ROW','UNBOUNDED PRECEDING','UNBOUNDED FOLLOWING',
  'CHECK','UNIQUE','PRIMARY KEY','FOREIGN KEY','REFERENCES','DEFAULT','NOT NULL','CONSTRAINT',
];
const dialects: Record<string, string[]> = {
  mysql: ['USE','SHOW DATABASES','SHOW TABLES','SHOW COLUMNS','SHOW CREATE TABLE','SHOW INDEX',
    'SHOW VARIABLES','SHOW STATUS','SHOW PROCESSLIST','DESCRIBE','EXPLAIN ANALYZE','SET ROLE',
    'SET DEFAULT ROLE','SET PASSWORD','SET NAMES','SET SESSION','SET GLOBAL','SET TRANSACTION',
    'ALTER SERVER','CREATE SERVER','DROP SERVER','CREATE PROCEDURE','CREATE FUNCTION',
    'ALTER PROCEDURE','DROP PROCEDURE','DROP FUNCTION','START TRANSACTION','TRUNCATE TABLE',
    'REPLACE INTO','ON DUPLICATE KEY UPDATE','GRANT','REVOKE','ANALYZE TABLE'],
  mariadb: ['RETURNING','CREATE SEQUENCE','ALTER SEQUENCE','DROP SEQUENCE'],
  postgres: ['SET ROLE','SET SESSION AUTHORIZATION','SET SESSION','SET LOCAL','SET search_path',
    'CREATE SCHEMA','ALTER SCHEMA','DROP SCHEMA','CREATE SEQUENCE','ALTER SEQUENCE','DROP SEQUENCE',
    'CREATE FUNCTION','CREATE PROCEDURE','CREATE MATERIALIZED VIEW','REFRESH MATERIALIZED VIEW',
    'ALTER SYSTEM','ON CONFLICT','RETURNING','ILIKE','NULLS FIRST','NULLS LAST',
    'EXPLAIN ANALYZE','TRUNCATE TABLE','GRANT','REVOKE','VACUUM','ANALYZE'],
  sqlite: ['PRAGMA','ATTACH DATABASE','DETACH DATABASE','INSERT OR REPLACE','INSERT OR IGNORE',
    'ON CONFLICT','RETURNING','EXPLAIN QUERY PLAN','BEGIN IMMEDIATE','BEGIN EXCLUSIVE','VACUUM','ANALYZE'],
};
const commonFunctions = ['COUNT','SUM','AVG','MIN','MAX','COALESCE','NULLIF','CAST','LOWER','UPPER',
  'LENGTH','TRIM','SUBSTRING','REPLACE','ROUND','ABS','ROW_NUMBER','RANK','DENSE_RANK','LAG','LEAD'];
const functions: Record<string,string[]> = {
  mysql:['IFNULL','IF','CONCAT','CONCAT_WS','NOW','DATE_FORMAT','DATEDIFF','JSON_EXTRACT','JSON_UNQUOTE','GROUP_CONCAT'],
  postgres:['STRING_AGG','ARRAY_AGG','JSON_AGG','JSONB_AGG','TO_CHAR','DATE_TRUNC','NOW','GREATEST','LEAST'],
  sqlite:['IFNULL','GROUP_CONCAT','STRFTIME','DATETIME','JULIANDAY','JSON_EXTRACT','TOTAL'],
};
export interface SqlVocabularyItem {label:string;insertText:string;detail:string;kind:'keyword'|'function'|'snippet'}
export function sqlVocabulary(engine:string):SqlVocabularyItem[] {
  const family=engine==='mariadb'?'mysql':engine;
  const keywords=[...new Set([...common,...(dialects[family]??[]),...(engine==='mariadb'?dialects.mariadb:[])])];
  return [
    ...keywords.map(label=>({label,insertText:label,detail:'SQL',kind:'keyword' as const})),
    ...[...new Set([...commonFunctions,...(functions[family]??[])])].map(label=>({label,insertText:`${label}(\${1}) $0`,detail:'函数',kind:'function' as const})),
    {label:'sel',insertText:'SELECT * FROM ${1:table} $0',detail:'从表中选择所有行',kind:'snippet'},
    {label:'selc',insertText:'SELECT * FROM ${1:table} LIMIT ${2:100} $0',detail:'选择表中的特定行数',kind:'snippet'},
    {label:'ins',insertText:'INSERT INTO ${1:table} (${2:columns}) VALUES (${3:values}) $0',detail:'插入行',kind:'snippet'},
    {label:'upd',insertText:'UPDATE ${1:table} SET ${2:column} = ${3:value} WHERE ${4:condition} $0',detail:'更新行',kind:'snippet'},
  ];
}
export function sqlCompletionRank(label:string,prefix:string):number|null {
  const value=label.toLowerCase(),needle=prefix.toLowerCase();
  if(!needle||value.startsWith(needle))return 0;
  if(value.includes(needle))return 1;
  let at=0;for(const letter of value){if(letter===needle[at])at++;if(at===needle.length)return 2;}
  return null;
}
