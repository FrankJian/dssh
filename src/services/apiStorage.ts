import {invokeCommand} from './tauri';
export type DiskDocument={id:string;name:string;text:string;version:string};
export const openApiCollectionFile=()=>invokeCommand<DiskDocument|null>('api_open_collection_file');
export const apiCollectionFileVersion=(id:string)=>invokeCommand<string>('api_collection_file_version',{id});
export const reloadApiCollectionFile=(id:string)=>invokeCommand<DiskDocument>('api_reload_collection_file',{id});
export const saveApiCollectionFile=(text:string,current?:Pick<DiskDocument,'id'|'version'>)=>invokeCommand<DiskDocument|null>('api_save_collection_file',{request:{id:current?.id??null,expectedVersion:current?.version??null,text}});
export const importApiCollectionFolder=()=>invokeCommand<import('../api/brunoCollection').CollectionFile[]|null>('api_import_collection_folder');
export const exportApiCollectionFolder=(files:import('../api/brunoCollection').CollectionFile[])=>invokeCommand<string|null>('api_export_collection_folder',{files});
