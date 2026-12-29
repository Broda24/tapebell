import { useLayoutEffect, useRef, type ComponentProps, type ReactNode } from "react";

export function Button({ children, ...props }: ComponentProps<"button">) {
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
}: ComponentProps<"button"> & { label: string }) {
  return (
    <Button className="tool" aria-label={label} title={label} {...props}>
      {children}
    </Button>
  );
}
/**
 * TAPEBELL-Signet: eigenes blaues geometrisches T.
 * Pfade und Farben entsprechen der Desktop-Pro-Marke.
 */
export function Signet({
  size = 28,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      className={className ? `signet ${className}` : "signet"}
      width={size}
      height={size}
      viewBox="0 0 28 28"
      aria-hidden="true"
      focusable="false"
    >
      <path
        className="signet-stem"
        d="M1 3L20.4 3L16.95 9L16.95 23L10.95 26.4L10.95 9L1 9L1 3Z"
        fill="#5B8CFF"
      />
      <path
        className="signet-accent"
        d="M22.7 3L28 3L24.54 9L19.24 9L22.7 3Z"
        fill="#8BCBFF"
      />
    </svg>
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
type DialogProps = {
  title: string;
  close: () => void;
  children: ReactNode;
};

export function Dialog({
  title,
  close,
  children,
  className,
  closeOnBackdrop,
}: DialogProps & { className?: string; closeOnBackdrop?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const trigger = document.activeElement;
    el.showModal();
    el.querySelector<HTMLInputElement>(
      'input:enabled:not([type="hidden"])',
    )?.focus();
    return () => {
      // Close before React detaches the dialog, while native focus restoration works.
      el.close();
      if (trigger instanceof HTMLElement && trigger.isConnected && trigger !== document.body)
        trigger.focus({ preventScroll: true });
      else document.querySelector("main")?.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={className}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (!closeOnBackdrop || event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right ||
            event.clientY < bounds.top || event.clientY > bounds.bottom) close();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Tab" || event.defaultPrevented) return;
        const stops = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
          "button, input, select, textarea, a[href], [tabindex], [contenteditable=true]",
        )).filter((node) => node.tabIndex >= 0 && !node.matches(":disabled") &&
          !node.closest("[inert]") && node.checkVisibility({ visibilityProperty: true }));
        const first = stops[0], last = stops.at(-1);
        if (!first || !last || (event.shiftKey ? first : last) === document.activeElement) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }}
    >
      {children}
    </dialog>
  );
}

export function Modal({ title, close, children }: DialogProps) {
  return (
    <Dialog title={title} close={close}>
      <header>
        <h2>{title}</h2>
        <Tool label="Schließen" onClick={close}>
          ✕
        </Tool>
      </header>
      {children}
    </Dialog>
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
