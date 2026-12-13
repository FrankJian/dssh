import type {SVGProps} from 'react';
import {knownDatabaseEngine} from '../models/database';
import {databaseEngineLabel} from './engineInfo';

interface DatabaseEngineIconProps extends SVGProps<SVGSVGElement> {
  engine:string;
  size?:number;
}

/**
 * Compact, single-color engine marks for the object tree. These are original
 * line drawings: recognisable at 16px without shipping vendor brand assets.
 */
export function DatabaseEngineIcon({engine,size=17,...props}:DatabaseEngineIconProps) {
  const known=knownDatabaseEngine(engine)??(engine==='postgresql'?'postgres':null);
  const common={fill:'none',stroke:'currentColor',strokeLinecap:'round' as const,strokeLinejoin:'round' as const,strokeWidth:1.55};
  return <svg aria-hidden="true" data-database-engine={known??'unknown'} height={size} viewBox="0 0 24 24" width={size} {...props}>
    {known==='mysql'?<g {...common}>
      <path d="M3.3 16.7c2.5-2.3 4.9-4 7.2-5.1 2.1-1 4-1.2 5.9-.8 1.1.2 2.1.7 3.1 1.5-1.3.1-2.2.5-2.9 1.2.9.2 1.6.7 2 1.4-1.3-.1-2.4.1-3.3.6" />
      <path d="M6.4 15.3c.2-1.2 1.2-2.1 2.8-2.4 1-.2 2 0 2.9.5" />
      <path d="M8.1 17.2c2.4.7 4.7.5 6.9-.5" />
      <circle cx="15.3" cy="8.4" r=".65" fill="currentColor" stroke="none" />
    </g>:null}
    {known==='mariadb'?<g {...common}>
      <path d="M3 16.2c1.9-.3 3.4-1.1 4.6-2.4 1.2-1.3 2.1-2.6 3.1-3.6 1.3-1.3 2.8-1.9 4.3-1.7 1.6.2 2.8 1 3.6 2.4" />
      <path d="M6.2 15.2c.8-2.1 2.2-3.3 4.2-3.7M9.3 15.8c.6-1.5 1.5-2.5 2.8-3M12.6 15.8c.5-1 1.1-1.7 1.9-2.1" />
      <path d="M14.3 10.7c.8-1.2 1.7-1.9 2.8-2.2" />
    </g>:null}
    {known==='postgres'?<g {...common}>
      <path d="M8.1 4.6c2.1-.9 4.2-1 6.2-.2 2.5 1 4.1 3.1 4.5 6.1.2 1.6-.1 3.1-.8 4.6-.4.8-.5 1.6-.2 2.7.1.4 0 .7-.3.8-.5.1-1.7-.2-2.2-.8-.5-.6-.7-1.5-.6-2.6" />
      <path d="M8.1 4.6c-2.1 1.4-3.2 3.6-3.1 6.5.1 3.2 1.5 5.6 4.1 7.1" />
      <path d="M9.1 9.1c.6-.5 1.4-.7 2.3-.6 1.1.1 1.8.6 2.2 1.4M8.7 12.9c.7.3 1.5.4 2.3.3" />
      <circle cx="15.1" cy="9.9" r=".65" fill="currentColor" stroke="none" />
      <path d="M13.9 16.9c.5-.4 1-.5 1.4-.3" />
    </g>:null}
    {known==='sqlite'?<g {...common}>
      <path d="M5.2 19.1c2.4-3.9 4.9-7.5 7.6-10.9 1.1-1.4 2.2-2.6 3.5-3.6" />
      <path d="M9.8 18.4c1.4-2.9 3-5.3 4.9-7.4M6.4 15.8c1.3-.8 2.6-1.2 4-1.4M8.2 12.5c1.1-.6 2.2-.9 3.3-1" />
    </g>:null}
    {!known?<g {...common}>
      <ellipse cx="12" cy="5.5" rx="7.3" ry="2.7" />
      <path d="M4.7 5.5v6c0 1.5 3.3 2.7 7.3 2.7s7.3-1.2 7.3-2.7v-6M4.7 11.5v6c0 1.5 3.3 2.7 7.3 2.7s7.3-1.2 7.3-2.7v-6" />
    </g>:null}
  </svg>;
}

export function databaseEngineAccessibleName(engine:string):string {
  return databaseEngineLabel(engine);
}
