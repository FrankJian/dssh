import {memo,useRef} from 'react';
import {Icon} from '../ui/Icon';
export function CodeInput({label,language,value,onChange,placeholder}:{label:string;language:string;value:string;onChange:(value:string)=>void;placeholder?:string}){
 const gutter=useRef<HTMLPreElement>(null);const lines=Math.min(10000,value.split('\n').length);
 return <div className="api-code-surface"><div className="api-code-caption"><Icon name="code"/><span>{language}</span></div><div className="api-code-input-area"><pre className="api-code-gutter" aria-hidden="true" ref={gutter}>{Array.from({length:lines},(_,i)=>i+1).join('\n')}</pre><textarea className="api-code-textarea" aria-label={label} value={value} placeholder={placeholder} spellCheck={false} wrap="off" autoComplete="off" autoCapitalize="off" onChange={event=>onChange(event.target.value)} onScroll={event=>{if(gutter.current)gutter.current.scrollTop=event.currentTarget.scrollTop;}}/></div></div>;
}
export const JsonText=memo(function JsonText({text}:{text:string}){
 // Keep large responses as one text node rather than expanding thousands of DOM elements.
 if(text.length>150000)return <>{text}</>;
 const tokens=text.split(/("(?:\\.|[^"\\])*"\s*:|"(?:\\.|[^"\\])*"|\btrue\b|\bfalse\b|\bnull\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g);
 if(tokens.length>6000)return <>{text}</>;
 return <>{tokens.map((token,index)=>{const kind=token.startsWith('"')?(token.trimEnd().endsWith(':')?'key':'string'):/^(true|false|null)$/.test(token)?'literal':/^-?\d/.test(token)?'number':'';return kind?<span key={index} className={`api-json-${kind}`}>{token}</span>:token;})}</>;
});
