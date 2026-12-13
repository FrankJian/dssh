export interface WorkbenchGeometry {sidebar:number;tableTop:number}
export const defaultWorkbenchGeometry:WorkbenchGeometry={sidebar:260,tableTop:240};
export const geometryKey=(scope:string)=>`dssh.database.workbenchGeometry.v1.${encodeURIComponent(scope)}`;
export function readWorkbenchGeometry(storage:Pick<Storage,'getItem'>,scope:string):WorkbenchGeometry{
 try{const value=JSON.parse(storage.getItem(geometryKey(scope))??'null');if(!value||Object.keys(value).length!==2||!Number.isFinite(value.sidebar)||value.sidebar<180||value.sidebar>520||!Number.isFinite(value.tableTop)||value.tableTop<100||value.tableTop>10000)return {...defaultWorkbenchGeometry};return {sidebar:value.sidebar,tableTop:value.tableTop};}catch{return {...defaultWorkbenchGeometry};}
}
export function writeWorkbenchGeometry(storage:Pick<Storage,'setItem'>,scope:string,value:WorkbenchGeometry){storage.setItem(geometryKey(scope),JSON.stringify({sidebar:value.sidebar,tableTop:value.tableTop}));}
