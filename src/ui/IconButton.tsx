import {usePressFeedback} from "./usePressFeedback";
import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
  ref?: Ref<HTMLButtonElement>;
  busy?: boolean;
  children: ReactNode;
  label: string;
}

export function IconButton({ active = false, children, className = "", label, busy = false, disabled, onClick, ...props }: IconButtonProps) {
  const press=usePressFeedback(onClick);
  return (
    <button
      aria-label={label}
      className={`icon-button ${active ? "is-active" : ""} ${className}`.trim()}
      title={label}
      type="button"
      {...props}
      disabled={disabled||busy}
      aria-busy={busy||props['aria-busy']}
      data-press-feedback={press.pressed||undefined}
      onClick={press.onClick}
    >
      {children}
    </button>
  );
}
