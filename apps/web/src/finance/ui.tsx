import type { ReactNode } from "react";
import { Button } from "@tapebell/ui";

export type Tone = "ok" | "warn" | "danger" | "muted" | "info";

export function FinPageHead({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="fin-head">
      <div className="fin-head-text">
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {children && <div className="fin-head-actions">{children}</div>}
    </header>
  );
}

export function FinLoading({
  label = "Daten werden geladen …",
}: {
  label?: string;
}) {
  return (
    <p className="fin-status" role="status">
      {label}
    </p>
  );
}

export function FinError({
  message,
  retry,
}: {
  message: string;
  retry?: () => void;
}) {
  return (
    <div className="fin-alert" role="alert">
      <span>{message}</span>
      {retry && <Button onClick={retry}>Erneut versuchen</Button>}
    </div>
  );
}

export function FinEmpty({
  title,
  children,
}: {
  title?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="fin-empty">
      {title && <strong className="fin-empty-title">{title}</strong>}
      {children}
    </div>
  );
}

export function FinBadge({
  tone = "muted",
  children,
}: {
  tone?: Tone;
  children: ReactNode;
}) {
  return <span className={`fin-badge fin-badge-${tone}`}>{children}</span>;
}

export function FinNotice({
  tone = "info",
  children,
}: {
  tone?: "info" | "ok" | "warn" | "danger";
  children: ReactNode;
}) {
  return (
    <div
      className={`fin-notice fin-notice-${tone}`}
      role={tone === "danger" ? "alert" : "status"}
    >
      {children}
    </div>
  );
}

export function FinTabs<T extends string>({
  label,
  items,
  active,
  onChange,
}: {
  label: string;
  items: Array<{ id: T; label: string }>;
  active: T;
  onChange: (id: T) => void;
}) {
  return (
    <div className="fin-tabs" role="tablist" aria-label={label}>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={active === item.id}
          className={active === item.id ? "fin-tab-active" : ""}
          onClick={() => onChange(item.id)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
