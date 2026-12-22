export interface SqlOutputToken {text:string;kind:'keyword'|'string'|'number'|'comment'|'type'|null}
const keywords=new Set('SELECT FROM WHERE ORDER BY ASC DESC NULLS FIRST LAST LIMIT OFFSET COUNT AS CAST SUBSTR AND OR NOT IS NULL IN LIKE INSERT INTO UPDATE SET DELETE VALUES JOIN ON LEFT RIGHT INNER OUTER GROUP HAVING DISTINCT BEGIN COMMIT ROLLBACK SHOW'.split(' '));

export function sqlOutputTokens(sql:string):SqlOutputToken[]{
 if(sql.length>65536)return [{text:sql,kind:null}];
 const pattern=/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^'\\]|\\.|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z_0-9]*\b/g;
 const tokens:SqlOutputToken[]=[];
 let end=0;
 for(const match of sql.matchAll(pattern)){
  if(match.index>end)tokens.push({text:sql.slice(end,match.index),kind:null});
  const text=match[0];
  tokens.push({text,kind:text.startsWith('--')||text.startsWith('/*')?'comment':text.startsWith("'")?'string':text.startsWith('"')||text.startsWith('`')?'type':/^\d/.test(text)?'number':keywords.has(text.toUpperCase())?'keyword':null});
  end=match.index+text.length;
 }
 if(end<sql.length)tokens.push({text:sql.slice(end),kind:null});
 return tokens;
}
