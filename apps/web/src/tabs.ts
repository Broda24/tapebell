import type { KeyboardEvent } from "react";

// The active tab owns the shared panel. All tabs remain mounted during loading.
export function tabProps(group: string, value: string, active: string) {
  return {
    role: "tab",
    id: `${group}-${value}`,
    tabIndex: active === value ? 0 : -1,
    "aria-selected": active === value,
    "aria-controls": `${group}-panel`,
    onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
      const tabs = Array.from(
        event.currentTarget
          .closest('[role="tablist"]')!
          .querySelectorAll<HTMLButtonElement>('[role="tab"]'),
      );
      const index = tabs.indexOf(event.currentTarget);
      const target = {
        Home: 0,
        End: tabs.length - 1,
        ArrowLeft: index - 1,
        ArrowRight: index + 1,
      }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      const next = tabs[(target + tabs.length) % tabs.length]!;
      next.focus();
      next.click();
    },
  };
}

export function panelProps(group: string, active: string) {
  return {
    role: "tabpanel",
    id: `${group}-panel`,
    "aria-labelledby": `${group}-${active}`,
    tabIndex: 0,
  };
}
