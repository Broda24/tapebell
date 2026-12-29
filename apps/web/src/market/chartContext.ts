// Vela exposes the requested market before it paints. Ignore late or empty loads.
export function confirmedTicker(loaded: string, requested: string, bars: number) {
  return bars > 0 && loaded === requested ? loaded : "";
}

export function chartTarget(explicit: string | undefined, previous: string) {
  return explicit?.trim().toUpperCase() || previous;
}
