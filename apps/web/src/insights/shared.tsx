import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  CircleAlert,
  Info,
  LoaderCircle,
  RefreshCw,
  TriangleAlert,
  WifiOff,
} from "lucide-react";
import { Button } from "@tapebell/ui";
import {
  detailMessage,
  fmtAge,
  fmtDate,
  gapAreaLabel,
  messageOf,
  timedSignal,
  type LocaleProfile,
} from "./format";
import type { FeatureProps } from "../feature";
import type { Gap, SourceStatus } from "./types";

export type ResourceState<T> = {
  data: T | null;
  error: string | null;
  loading: boolean;
  updatedAt: number | null;
  stale: boolean;
  reload: () => void;
};

type InternalResource<T> = {
  key: string;
  data: T | null;
  error: string | null;
  loading: boolean;
  updatedAt: number | null;
  stale: boolean;
};

/**
 * Load one module resource independently. Previous data stays visible with a
 * stale marker when a refresh fails. Each hook owns its abort controller.
 */
export function useResource<T>(
  key: string,
  load: (signal: AbortSignal) => Promise<T>,
  timeoutMs = 15_000,
): ResourceState<T> {
  const [state, setState] = useState<InternalResource<T>>({
    key,
    data: null,
    error: null,
    loading: true,
    updatedAt: null,
    stale: false,
  });
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    const controller = new AbortController();
    const timed = timedSignal(controller.signal, timeoutMs);
    setState((previous) => ({
      key,
      data: previous.key === key ? previous.data : null,
      error: null,
      loading: true,
      updatedAt: previous.key === key ? previous.updatedAt : null,
      stale: previous.key === key ? previous.stale : false,
      // The key check ensures a reload keeps the previous data while new keys start empty.
    }));
    loadRef
      .current(timed.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setState({
          key,
          data: result,
          error: null,
          loading: false,
          updatedAt: Date.now(),
          stale: false,
        });
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        setState((previous) => ({
          ...previous,
          key,
          error: messageOf(caught),
          loading: false,
          stale: previous.data !== null,
        }));
      })
      .finally(() => timed.done());
    return () => {
      controller.abort();
      timed.done();
    };
  }, [key, tick, timeoutMs]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const current = state.key === key;
  return {
    data: current ? state.data : null,
    error: current ? state.error : null,
    loading: current ? state.loading : true,
    updatedAt: current ? state.updatedAt : null,
    stale: current ? state.stale : false,
    reload,
  };
}

export function Loading({ label = "Wird geladen …" }: { label?: string }) {
  return (
    <p className="insights-loading" role="status" aria-live="polite">
      <LoaderCircle className="insights-spin" aria-hidden="true" />
      {label}
    </p>
  );
}

export function ErrorNote({
  message,
  onRetry,
  stale,
}: {
  message: string;
  onRetry?: () => void;
  stale?: boolean;
}) {
  return (
    <div className="insights-error" role="alert">
      <CircleAlert aria-hidden="true" />
      <div>
        <strong>
          {stale
            ? "Aktualisierung fehlgeschlagen – letzter Stand bleibt sichtbar."
            : "Daten konnten nicht geladen werden."}
        </strong>
        <p>{detailMessage(message)}</p>
      </div>
      {onRetry && (
        <Button type="button" onClick={onRetry}>
          <RefreshCw aria-hidden="true" /> Erneut versuchen
        </Button>
      )}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  children,
  action,
}: {
  icon?: ReactNode;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="insights-empty">
      {icon}
      <strong>{title}</strong>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function PanelHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="insights-panel-head">
      <div>
        <h2>{title}</h2>
        {subtitle && <p className="insights-panel-sub">{subtitle}</p>}
      </div>
      {actions && <div className="insights-panel-actions">{actions}</div>}
    </header>
  );
}

export function Badge({
  children,
  tone = "neutral",
  title,
}: {
  children: ReactNode;
  tone?: "neutral" | "up" | "down" | "warn" | "info" | "muted";
  title?: string;
}) {
  return (
    <span className={`insights-badge insights-badge-${tone}`} title={title}>
      {children}
    </span>
  );
}

export function DelayedBadge({
  delayed,
  feed,
}: {
  delayed: boolean | null | undefined;
  feed?: string | null;
}) {
  if (delayed === true) {
    return (
      <Badge tone="warn" title="Quelle kennzeichnet den Kurs als verzögert.">
        Verzögert{feed ? ` · ${feed}` : ""}
      </Badge>
    );
  }
  if (delayed === false) {
    return (
      <Badge
        tone="info"
        title="Quelle kennzeichnet den Kurs als nicht verzögert."
      >
        Nicht verzögert{feed ? ` · ${feed}` : ""}
      </Badge>
    );
  }
  return (
    <Badge tone="muted" title="Quelle liefert keine Verzögerungsangabe.">
      Verzögerung unbekannt{feed ? ` · ${feed}` : ""}
    </Badge>
  );
}

export function Dash({ label = "Daten fehlen" }: { label?: string }) {
  return (
    <span className="insights-dash" aria-label={label} title={label}>
      —
    </span>
  );
}

export function AsOf({
  ms,
  profile,
  label = "Stand",
}: {
  ms: number | null | undefined;
  profile: Pick<LocaleProfile, "locale" | "zone" | "clock24">;
  label?: string;
}) {
  return (
    <span className="insights-asof">
      {label}: {ms ? `${fmtDate(ms, profile)} (${fmtAge(ms)})` : "unbekannt"}
    </span>
  );
}

export function GapList({
  gaps,
  title = "Datenlücken & Hinweise",
}: {
  gaps: Gap[];
  title?: string;
}) {
  const critical = gaps.some(
    (gap) =>
      gap.code === "unavailable" ||
      gap.code === "invalid_response" ||
      gap.code === "timeout" ||
      gap.code === "unconfigured",
  );
  const mapped = gaps.map((gap) => ({
    ...gap,
    displayMessage: detailMessage(gap.message),
  }));
  const unique = mapped.filter(
    (gap, index) =>
      mapped.findIndex(
        (other) =>
          other.area === gap.area &&
          other.code === gap.code &&
          other.displayMessage === gap.displayMessage,
      ) === index,
  );
  const [open, setOpen] = useState(
    critical || (unique.length > 0 && unique.length <= 2),
  );
  if (!unique.length) return null;
  return (
    <section
      className={`insights-gaps ${open ? "insights-gaps-open" : ""}`}
      aria-label={title}
    >
      <button
        type="button"
        className="insights-gaps-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <TriangleAlert aria-hidden="true" />
        <span>
          {title} ({unique.length})
        </span>
        <small>{open ? "ausblenden" : "anzeigen"}</small>
      </button>
      {open && (
        <ul>
          {unique.map((gap, index) => (
            <li key={`${gap.area}-${gap.code}-${index}`}>
              <Badge tone={gap.code === "unconfigured" ? "muted" : "warn"}>
                {gapAreaLabel(gap.area)}
              </Badge>
              <span>{gap.displayMessage}</span>
              {gap.symbols && gap.symbols.length > 0 && (
                <code>
                  {gap.symbols.slice(0, 10).join(", ")}
                  {gap.symbols.length > 10
                    ? ` +${gap.symbols.length - 10}`
                    : ""}
                </code>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function SourceList({
  sources,
  profile,
  showMessages = true,
}: {
  sources: SourceStatus[];
  profile: Pick<LocaleProfile, "locale" | "zone" | "clock24">;
  showMessages?: boolean;
}) {
  const [open, setOpen] = useState(
    sources.some((source) => source.configured && !source.ok),
  );
  if (!sources.length) return null;
  return (
    <section className="insights-sources" aria-label="Datenquellen">
      <button
        type="button"
        className="insights-gaps-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Info aria-hidden="true" />
        <span>Quellen & Datenstände ({sources.length})</span>
        <small>{open ? "ausblenden" : "anzeigen"}</small>
      </button>
      {open && (
        <div className="insights-table-scroll">
          <table className="insights-table insights-table-compact">
            <thead>
              <tr>
                <th scope="col">Quelle</th>
                <th scope="col">Rolle</th>
                <th scope="col">Status</th>
                <th scope="col">Stand</th>
                {showMessages && <th scope="col">Hinweis</th>}
              </tr>
            </thead>
            <tbody>
              {sources.map((source) => (
                <tr key={`${source.name}-${source.role}`}>
                  <td>{source.name}</td>
                  <td>{source.role}</td>
                  <td>
                    {!source.configured ? (
                      <Badge tone="muted">nicht eingerichtet</Badge>
                    ) : source.ok ? (
                      <Badge tone="info">OK</Badge>
                    ) : (
                      <Badge tone="warn">Fehler</Badge>
                    )}
                  </td>
                  <td>{source.asOf ? fmtDate(source.asOf, profile) : "—"}</td>
                  {showMessages && (
                    <td>
                      {source.message ? detailMessage(source.message) : "—"}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function RefreshButton({
  onClick,
  loading,
  label = "Aktualisieren",
}: {
  onClick: () => void;
  loading: boolean;
  label?: string;
}) {
  return (
    <Button
      type="button"
      onClick={onClick}
      disabled={loading}
      aria-label={label}
    >
      <RefreshCw
        aria-hidden="true"
        className={loading ? "insights-spin" : undefined}
      />
      {label}
    </Button>
  );
}

export function OfflineHint({ error }: { error: string }) {
  return (
    <span className="insights-offline" role="status">
      <WifiOff aria-hidden="true" /> {error}
    </span>
  );
}

const INSIGHT_TABS: { page: FeatureProps["page"]; label: string }[] = [
  { page: "D00", label: "Dashboard" },
  { page: "D09", label: "Screener" },
  { page: "D25", label: "Kalender" },
  { page: "D26", label: "Fundamentaldaten" },
  { page: "D27", label: "Optionen" },
];

export function InsightsTabs({
  page,
  go,
}: {
  page: FeatureProps["page"];
  go: FeatureProps["go"];
}) {
  return (
    <nav className="insights-subtabs" aria-label="Analysebereiche">
      {INSIGHT_TABS.map((tab) => (
        <button
          key={tab.page}
          type="button"
          className={
            tab.page === page
              ? "insights-subtab insights-subtab-active"
              : "insights-subtab"
          }
          aria-current={tab.page === page ? "page" : undefined}
          onClick={() => {
            if (tab.page !== page) go(tab.page);
          }}
        >
          {tab.label}
        </button>
      ))}
    </nav>
  );
}
