// @ts-check
const port = Number(process.env.ALERT_PORT ?? "8788");
const rawHost =
  process.env.ALERT_HEALTH_HOST?.trim() ||
  process.env.ALERT_BIND_HOST?.trim() ||
  "127.0.0.1";
const host =
  rawHost.includes(":") && !rawHost.startsWith("[") ? `[${rawHost}]` : rawHost;
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), 3_000);
try {
  const response = await fetch(`http://${host}:${port}/healthz`, {
    headers: { Accept: "application/json" },
    signal: controller.signal,
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = await response.json();
  if (!body || typeof body !== "object" || body.status === undefined)
    throw new Error("Ungültige Gesundheitsantwort");
  process.exitCode = 0;
} catch {
  process.exitCode = 1;
} finally {
  clearTimeout(timer);
}
