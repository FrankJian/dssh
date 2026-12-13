import Decimal from 'decimal.js';
interface Row {id:number;values:(string|null)[]}
self.onmessage=(event:MessageEvent<{data:Row[];fields:number[];sort:{column:number;direction:number;numeric:boolean}|null;filters:Record<number,string>}>)=>{
 const {data,fields,sort,filters}=event.data;
 const active=Object.entries(filters).filter(([,value])=>value).map(([col,value])=>({index:fields.indexOf(Number(col)),value:value.toLocaleLowerCase()}));
 const rows=data.filter(row=>active.every(filter=>(row.values[filter.index]??'').toLocaleLowerCase().includes(filter.value)));
 if(sort){const index=fields.indexOf(sort.column);rows.sort((a,b)=>{const x=a.values[index],y=b.values[index];let cmp=0;if(x===null||y===null)cmp=x===y?0:x===null?-1:1;else if(sort.numeric&&x.length<1024&&y.length<1024&&/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d{1,3})?$/i.test(x)&&/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d{1,3})?$/i.test(y))cmp=new Decimal(x).cmp(y);else cmp=x.localeCompare(y);return cmp*sort.direction||a.id-b.id;});}
 self.postMessage(rows.map(row=>row.id));
};
