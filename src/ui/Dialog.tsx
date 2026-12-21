import { useLayoutEffect, useId, useRef, type ReactNode, type CSSProperties, type HTMLAttributes, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";

interface DialogProps {
  title: string;
  className?: string;
  descriptionId?: string;
  onClose: () => void;
  busy?: boolean;
  initialFocusSelector?: string;
  children: ReactNode;
  footer?: ReactNode;
  style?: CSSProperties;
  dialogRef?: RefObject<HTMLDialogElement | null>;
  headerProps?: HTMLAttributes<HTMLElement>;
  chrome?: ReactNode;
}

/** Native modal isolation also works while every action is temporarily disabled. */
export function Dialog({ title, className = "", descriptionId, onClose, busy = false, initialFocusSelector, children, footer, style, dialogRef, headerProps, chrome }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const previousFocus = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const previous = previousFocus.current;
    dialog.showModal();
    if (initialFocusSelector) dialog.querySelector<HTMLElement>(initialFocusSelector)?.focus({ preventScroll: true });
    return () => {
      dialog.close();
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return createPortal(
    <dialog ref={node=>{ref.current=node;if(dialogRef)dialogRef.current=node;}} style={style} className={`profile-editor app-dialog is-glass-overlay ${className}`.trim()} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descriptionId}
      onCancel={(event) => { event.preventDefault(); event.stopPropagation(); if (!busy) onClose(); }}
      onKeyDown={(event) => {
        if (event.key === "Escape") event.stopPropagation();
      }}>
      {chrome}
      <header {...headerProps} className={`profile-editor__topbar ${headerProps?.className??''}`.trim()}>
        <h2 id={titleId}>{title}</h2>
        <IconButton label="关闭" disabled={busy} onClick={onClose}><Icon name="close" /></IconButton>
      </header>
      <div className="app-dialog__body">{children}</div>
      {footer ? <footer className="app-dialog__footer">{footer}</footer> : null}
    </dialog>, document.body,
  );
}
