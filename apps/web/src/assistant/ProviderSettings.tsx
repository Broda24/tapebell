import { useRef, useState, type FormEvent } from "react";
import { Button } from "@tapebell/ui";
import { api } from "../feature";
import { useResource } from "./shared";
import "./provider.css";

type Provider = {
  configured: boolean;
  source: "environment" | "saved" | "none";
  url: string;
  model: string;
};

type AssistantLimit = {
  ai: { dailyLimit: number };
};

const path = "assistant/provider";

function providerError(reason: unknown, saving: boolean): string {
  const raw = reason instanceof Error ? reason.message : "";
  const status = /\((\d{3})\)/.exec(raw)?.[1];
  if (status === "400")
    return "Eingaben prüfen: HTTPS-URL mit /chat/completions, gültige Modell-ID und API-Key.";
  if (status === "403")
    return "Zugriff gesperrt. Prüfe die Serveradresse und verwende HTTPS.";
  if (status === "413") return "Die Eingaben sind zu lang.";
  if (status === "503")
    return "Speichern derzeit nicht möglich. Serverkonfiguration und Datenbank prüfen.";
  return saving
    ? "Speichern fehlgeschlagen. Eingaben prüfen und API-Key erneut eingeben."
    : "Löschen fehlgeschlagen. Verbindung prüfen und erneut versuchen.";
}

function sourceLabel(source: Provider["source"]): string {
  if (source === "environment") return "Serverumgebung";
  if (source === "saved") return "Gespeichert";
  return "Nicht eingerichtet";
}

export function ProviderSettings({
  onChange,
  showQuotaNotice = true,
}: {
  onChange?: () => void;
  showQuotaNotice?: boolean;
}) {
  const { data, error, reload, replace } = useResource<Provider>(path);
  const assistant = useResource<AssistantLimit>(
    showQuotaNotice ? "assistant/status" : null,
  );
  const key = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState<boolean | undefined>(undefined);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [message, setMessage] = useState("");
  const open = editing ?? !data?.configured;
  const insecureHttp =
    typeof window !== "undefined" && window.location.protocol === "http:";
  const dailyLimitZero = assistant.data?.ai.dailyLimit === 0;

  async function submit(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (busy) return;
    const form = event ? new FormData(event.currentTarget) : null;
    const url = String(form?.get("url") ?? "").trim();
    const model = String(form?.get("model") ?? "").trim();
    const apiKey = key.current?.value.trim() ?? "";
    if (key.current) key.current.value = "";
    setMessage("");
    setFailure("");
    if (form && (!url || !model || !apiKey)) {
      setFailure("Bitte URL, Modell und API-Key vollständig eingeben.");
      return;
    }
    setBusy(true);
    try {
      const result = await api<Provider>(
        path,
        form ? { url, model, apiKey } : { reset: true },
      );
      replace(result);
      setConfirm(false);
      setEditing(!result.configured);
      setMessage(
        form
          ? "KI-Zugang gespeichert."
          : result.configured
            ? "Gespeicherter KI-Zugang gelöscht. Serverkonfiguration gilt."
            : "KI-Zugang gelöscht.",
      );
      onChange?.();
    } catch (reason) {
      setFailure(providerError(reason, Boolean(form)));
    } finally {
      setBusy(false);
    }
  }

  function toggle() {
    if (busy) return;
    setEditing(!open);
    setFailure("");
    setConfirm(false);
    setMessage("");
    if (key.current) key.current.value = "";
  }

  return (
    <section className="ai-provider" aria-label="KI-Anbieter">
      <header>
        <div>
          <h2>KI-Anbieter</h2>
          <p role="status">
            {data
              ? data.configured
                ? `${data.model} · ${sourceLabel(data.source)}`
                : "Nicht eingerichtet"
              : error
                ? "Status unbekannt"
                : "Lade Status …"}
          </p>
        </div>
        {data && (
          <Button disabled={busy} aria-expanded={open} onClick={toggle}>
            {open ? "Schließen" : data.configured ? "Bearbeiten" : "Einrichten"}
          </Button>
        )}
      </header>
      {error && (
        <div className="ai-error-row" role="alert">
          <span>{error}</span>
          <Button onClick={reload}>Erneut laden</Button>
        </div>
      )}
      {data && open && (
        <form
          key={`${data.source}|${data.url}|${data.model}`}
          autoComplete="off"
          onSubmit={(event) => void submit(event)}
        >
          <p>
            OpenAI-kompatible API für den Copilot. Die Aktivierung erfolgt
            separat.
          </p>
          {showQuotaNotice && dailyLimitZero && (
            <div className="ai-warning" role="note">
              <span>
                KI-Anfragen sind gesperrt: Das Tageskontingent ist 0. Du kannst
                den Anbieter trotzdem speichern. Für Anfragen musst du die KI
                aktivieren und freies Kontingent haben.
              </span>
              <details className="ai-details">
                <summary>Technischer Hinweis</summary>
                <code>ASSISTANT_DAILY_REQUESTS=0</code>
              </details>
            </div>
          )}
          <div className="ai-fields">
            <label>
              API-URL
              <input
                type="url"
                name="url"
                required
                pattern="https://.+/chat/completions"
                title="HTTPS-Adresse mit /chat/completions am Ende"
                defaultValue={data.url}
                placeholder="https://api.openai.com/v1/chat/completions"
                autoCapitalize="none"
                spellCheck={false}
              />
            </label>
            <label>
              Modell
              <input
                name="model"
                required
                maxLength={120}
                defaultValue={data.model}
                placeholder="Modell-ID des Anbieters"
                autoCapitalize="none"
                spellCheck={false}
              />
            </label>
            <label>
              API-Key
              <input
                ref={key}
                type="password"
                required
                maxLength={4096}
                autoComplete="new-password"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={
                  data.configured
                    ? "Neuen Schlüssel eingeben"
                    : "Schlüssel eingeben"
                }
              />
            </label>
          </div>
          {insecureHttp && (
            <p className="ai-warning" role="note">
              HTTP im LAN: Der API-Key wird unverschlüsselt an TAPEBELL
              übertragen. Nur im vertrauenswürdigen LAN verwenden, sonst HTTPS.
            </p>
          )}
          <div className="ai-actions">
            <Button
              className="primary"
              type="submit"
              disabled={busy || confirm}
            >
              {busy && !confirm ? "Speichere …" : "KI-Zugang speichern"}
            </Button>
            {data.source === "saved" && !confirm && (
              <Button
                type="button"
                disabled={busy}
                onClick={() => {
                  setConfirm(true);
                  setFailure("");
                  setMessage("");
                }}
              >
                Löschen
              </Button>
            )}
          </div>
          {confirm && (
            <div className="ai-confirm">
              <p>
                Gespeicherten Zugang löschen? Falls vorhanden, gilt danach die
                Serverkonfiguration.
              </p>
              <div className="ai-actions">
                <Button
                  className="danger"
                  type="button"
                  disabled={busy}
                  onClick={() => void submit()}
                >
                  {busy ? "Lösche …" : "Löschen bestätigen"}
                </Button>
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirm(false)}
                >
                  Abbrechen
                </Button>
              </div>
            </div>
          )}
        </form>
      )}
      {failure && (
        <div className="ai-error" role="alert">
          {failure}
        </div>
      )}
      {message && (
        <div className="ai-success" role="status">
          {message}
        </div>
      )}
    </section>
  );
}
