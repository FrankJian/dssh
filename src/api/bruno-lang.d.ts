declare module '@usebruno/lang' {
 export function bruToJsonV2(text:string): Record<string, any>;
 export function jsonToBruV2(value:Record<string,unknown>):string;
}
declare module '@usebruno/lang' {
 export function collectionBruToJson(text:string):Record<string,any>;
 export function jsonToCollectionBru(value:Record<string,unknown>):string;
 export function bruToEnvJsonV2(text:string):Record<string,any>;
 export function envJsonToBruV2(value:Record<string,unknown>):string;
}
