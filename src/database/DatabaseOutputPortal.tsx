import type {ReactNode} from 'react';
import {createPortal} from 'react-dom';

/** Keep output stores mounted while the workspace owns their full-width surface. */
export function DatabaseOutputPortal({host,children}:{host?:HTMLElement|null;children:ReactNode}){
  return host?createPortal(children,host):children;
}
