/** Static suggestions only: never retain credentials or previously entered values. */
export const headerNames = [
 {value:'Accept',label:'接受的响应格式'},
 {value:'Content-Type',label:'请求正文格式'},
 {value:'Authorization',label:'身份认证'},
 {value:'X-API-Key',label:'API 密钥'},
 {value:'Accept-Language',label:'响应语言'},
 {value:'Accept-Encoding',label:'响应压缩方式'},
 {value:'Cache-Control',label:'缓存策略'},
 {value:'User-Agent',label:'客户端标识'},
 {value:'Origin',label:'请求来源'},
 {value:'Referer',label:'来源页面'},
 {value:'X-Request-ID',label:'请求追踪标识'},
 {value:'If-None-Match',label:'ETag 条件请求'},
 {value:'If-Modified-Since',label:'修改时间条件请求'},
 {value:'Range',label:'请求内容范围'},
];
const mediaTypes = ['application/json','application/xml','text/plain','text/html','application/octet-stream'];
const values:Record<string,string[]> = {
 accept:[...mediaTypes,'*/*','text/event-stream'],
 'content-type':[...mediaTypes,'application/x-www-form-urlencoded','multipart/form-data'],
 authorization:['Bearer ','Basic '],
 'accept-language':['zh-CN,zh;q=0.9','en-US,en;q=0.9','zh-CN,zh;q=0.9,en;q=0.8'],
 'accept-encoding':['gzip, deflate, br','gzip','identity'],
 'cache-control':['no-cache','no-store','max-age=0'],
 range:['bytes=0-1023','bytes=0-'],
};
export function headerValues(name:string){
 const key=name.trim().toLowerCase();
 return (Object.prototype.hasOwnProperty.call(values,key)?values[key]:[]).map(value=>({value}));
}
