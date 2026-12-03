import type { ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

export function ConnectionFormGroup({ title, icon, children, collapsible = false }: {
  title: string;
  icon: IconName;
  children: ReactNode;
  collapsible?: boolean;
}) {
  const label = <><Icon name={icon} width="16" height="16" /><span>{title}</span></>;
  const body = <div className="connection-form-group__fields">{children}</div>;
  return collapsible ? (
    <details className="connection-form-group">
      <summary className="connection-form-group__heading">
        {label}<Icon className="connection-form-group__chevron" name="chevron-right" width="14" height="14" />
      </summary>
      {body}
    </details>
  ) : (
    <section className="connection-form-group">
      <h3 className="connection-form-group__heading">{label}</h3>
      {body}
    </section>
  );
}
