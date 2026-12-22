import {copyToolText} from '../services/toolsService';
import {toast} from './ToastHost';

/** For copy actions without their own inline completion state. Never expose the copied content. */
export async function copyWithFeedback(text:string):Promise<boolean>{
 try {await copyToolText(text);toast('已复制到剪贴板','success');return true;}
 catch {toast('复制失败，请重试或检查剪贴板权限。','error');return false;}
}
