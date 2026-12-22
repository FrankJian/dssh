import {usePressFeedback} from "./usePressFeedback";
import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  ref?: Ref<HTMLButtonElement>;
  busy?: boolean;
  children: ReactNode;
  variant?: ButtonVariant;
}

export function Button({ children, className = "", variant = "secondary", busy = false, disabled, onClick, ...props }: ButtonProps) {
  const press=usePressFeedback(onClick);
  return (
    <button className={`button button--${variant} ${className}`.trim()} type="button" {...props} disabled={disabled||busy} aria-busy={busy||props['aria-busy']} data-press-feedback={press.pressed||undefined} onClick={press.onClick}>
      {children}
    </button>
  );
}
