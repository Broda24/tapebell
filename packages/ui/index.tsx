import {
  useEffect,
  useRef,
  type ReactNode,
  type ButtonHTMLAttributes,
} from "react";

export function Button({
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...props}>
      {children}
    </button>
  );
}
export function Tool({
  label,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <Button className="tool" aria-label={label} title={label} {...props}>
      {children}
    </Button>
  );
}
export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}
export function Panel({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="panel">
      <header>
        <h2>{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}
export function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.querySelector<HTMLInputElement>('input:enabled:not([type="hidden"])')?.focus();
    return () => el.close();
  }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={close}>
      <header>
        <h2>{title}</h2>
        <Tool label="Schließen" onClick={close}>
          ✕
        </Tool>
      </header>
      {children}
    </dialog>
  );
}
export function Tabs({
  label,
  items,
  active,
  select,
}: {
  label?: string;
  items: string[];
  active: number;
  select: (index: number) => void;
}) {
  return (
    <nav className="tabs" aria-label={label}>
      {items.map((item, i) => (
        <Button
          key={item}
          aria-pressed={i === active}
          onClick={() => select(i)}
        >
          {item}
        </Button>
      ))}
    </nav>
  );
}
