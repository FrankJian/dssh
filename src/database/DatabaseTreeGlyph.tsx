import type {SVGProps} from 'react';

export type DatabaseTreeGlyphName='field'|'table'|'column'|'key'|'index'|'foreignKey'|'view'|'server'|'database'|'schema'|'folder'|'viewFolder'|'collation';

interface DatabaseTreeGlyphProps extends SVGProps<SVGSVGElement> {
  name:DatabaseTreeGlyphName;
  primary?:boolean;
}

/** Dense object-tree glyphs that stay legible at 14px. */
export function DatabaseTreeGlyph({name,primary=false,...props}:DatabaseTreeGlyphProps) {
  return <svg
    aria-hidden="true"
    className={`database-tree-glyph${primary?' is-primary':''}`}
    data-tree-glyph={name}
    fill="none"
    height="15"
    stroke="currentColor"
    strokeLinecap="round"
    strokeLinejoin="round"
    strokeWidth="1.35"
    viewBox="0 0 16 16"
    width="15"
    {...props}
  >
    {name==='field'?<><rect x="3" y="2" width="11" height="11" rx="1"/><path d="M6 2v11" stroke="var(--icon-object)"/><circle cx="3" cy="13" r="1.6" fill="var(--bg-panel)"/>{primary?<><circle cx="13" cy="10" r="1.5" stroke="var(--icon-key)"/><path d="M13 11.5v3m0-1h2" stroke="var(--icon-key)"/></>:null}</>:null}
    {name==='table'?<>
      <rect height="12.5" rx=".8" width="13" x="1.5" y="1.8"/>
      <path d="M1.5 5.9h13M1.5 10h13M5.8 1.8v12.5M10.2 1.8v12.5"/>
    </>:null}
    {name==='view'?<>
      <path d="M1.8 8s2.2-4 6.2-4 6.2 4 6.2 4-2.2 4-6.2 4S1.8 8 1.8 8Z"/>
      <circle cx="8" cy="8" r="1.8"/>
    </>:null}
    {name==='column'?<>
      <path d="M4.5 2.2h-1a1 1 0 0 0-1 1v9.6a1 1 0 0 0 1 1h1M11.5 2.2h1a1 1 0 0 1 1 1v9.6a1 1 0 0 1-1 1h-1"/>
      <path d="M5.2 5.6h5.6M5.2 8h4.2M5.2 10.4h3"/>
    </>:null}
    {name==='key'?<>
      <circle cx="5.2" cy="5.2" r="2.4"/>
      <path d="m6.9 6.9 5.5 5.5M10.1 10.1l1.5-1.5M11.6 11.6l1.5-1.5"/>
    </>:null}
    {name==='index'?<>
      <path d="M5.5 3.2h7M5.5 6.4h5.2M5.5 9.6h7M5.5 12.8h4.2"/>
      <path d="M3 2.2h.01M3 5.4h.01M3 8.6h.01M3 11.8h.01"/>
    </>:null}
    {name==='foreignKey'?<>
      <circle cx="4" cy="4" r="1.7"/>
      <circle cx="12" cy="12" r="1.7"/>
      <path d="M5.7 4h3.1a2 2 0 0 1 2 2v4.3M9.2 9.2 10.8 10.8"/>
    </>:null}
    {name==='server'?<>
      <rect height="5" rx="1" width="12" x="2" y="2"/>
      <rect height="5" rx="1" width="12" x="2" y="9"/>
      <path d="M4.5 4.5h.01M4.5 11.5h.01M7 4.5h4.5M7 11.5h4.5"/>
    </>:null}
    {name==='collation'?<>
      <path d="M4 2.5v10.7M1.5 10.6 4 13.2l2.5-2.6"/>
      <path d="M9 2.8h4.8v3H9zM9 8.3h4.8v3H9z"/>
    </>:null}
    {name==='database'?<>
      <ellipse cx="8" cy="4.3" rx="5.4" ry="2"/>
      <path d="M2.6 4.3v3.6c0 1.1 2.4 2 5.4 2s5.4-.9 5.4-2V4.3M2.6 7.9v3.6c0 1.1 2.4 2 5.4 2s5.4-.9 5.4-2V7.9"/>
    </>:null}
    {name==='schema'?<>
      <rect height="5.4" rx=".7" width="5.4" x="1.6" y="1.9"/>
      <rect height="5.4" rx=".7" width="5.4" x="8.9" y="1.9"/>
      <rect height="5.4" rx=".7" width="5.4" x="1.6" y="8.7"/>
      <path d="M9.7 8.7h4.6v4.6H9.7z"/>
    </>:null}
    {name==='folder'?<>
      <path d="M1.8 4.2h4.8l1.4 1.7h6.2a.8.8 0 0 1 .8.8v5.7a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1Z"/>
    </>:null}
    {name==='viewFolder'?<>
      <path d="M1.8 4.2h4.8l1.4 1.7h6.2a.8.8 0 0 1 .8.8v5.7a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1Z"/>
    </>:null}
  </svg>;
}
