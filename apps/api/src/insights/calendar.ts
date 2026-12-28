import type { SessionState, VenueSession } from "./types";

type Wall = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number; // 0 = Sunday
};

const WEEKDAYS: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/** Read wall-clock parts of an instant in an IANA time zone. */
export function zonedParts(ms: number, timeZone: string): Wall {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    weekday: "short",
  });
  const parts = formatter.formatToParts(new Date(ms));
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  const hour = Number(pick("hour")) % 24;
  return {
    year: Number(pick("year")),
    month: Number(pick("month")),
    day: Number(pick("day")),
    hour,
    minute: Number(pick("minute")),
    second: Number(pick("second")),
    weekday: WEEKDAYS[pick("weekday")] ?? 0,
  };
}

/**
 * Convert a wall-clock time in an IANA zone to UTC. Fixed-point iteration
 * compares the represented local wall time with the requested target wall time
 * (not with the current UTC guess), so it converges for every non-UTC zone and
 * across DST transitions.
 */
export function wallTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): number {
  const target = Date.UTC(year, month - 1, day, hour, minute, 0);
  let guess = target;
  for (let i = 0; i < 3; i += 1) {
    const local = zonedParts(guess, timeZone);
    const represented = Date.UTC(
      local.year,
      local.month - 1,
      local.day,
      local.hour,
      local.minute,
      local.second,
    );
    const delta = represented - target;
    if (delta === 0) break;
    guess -= delta;
  }
  return guess;
}

type DateParts = { year: number; month: number; day: number; weekday: number };

function dateFromUtc(date: Date): DateParts {
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    weekday: date.getUTCDay(),
  };
}

function localDate(ms: number, timeZone: string): DateParts {
  const p = zonedParts(ms, timeZone);
  return { year: p.year, month: p.month, day: p.day, weekday: p.weekday };
}

function addDays(parts: DateParts, days: number): DateParts {
  return dateFromUtc(
    new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days)),
  );
}

function sameDate(a: DateParts, b: DateParts): boolean {
  return a.year === b.year && a.month === b.month && a.day === b.day;
}

function nthWeekday(
  year: number,
  month: number,
  weekday: number,
  n: number,
): DateParts {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const offset = (weekday - first.getUTCDay() + 7) % 7;
  return dateFromUtc(
    new Date(Date.UTC(year, month - 1, 1 + offset + (n - 1) * 7)),
  );
}

function lastWeekday(year: number, month: number, weekday: number): DateParts {
  const last = new Date(Date.UTC(year, month, 0));
  const offset = (last.getUTCDay() - weekday + 7) % 7;
  return dateFromUtc(new Date(Date.UTC(year, month, 0 - offset)));
}

function observedFixed(parts: DateParts): DateParts {
  if (parts.weekday === 6) return addDays(parts, -1);
  if (parts.weekday === 0) return addDays(parts, 1);
  return parts;
}

/** Gregorian Easter Sunday (anonymous Gregorian algorithm). */
function easterSunday(year: number): DateParts {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return dateFromUtc(new Date(Date.UTC(year, month - 1, day)));
}

function goodFriday(year: number): DateParts {
  return addDays(easterSunday(year), -2);
}

function easterMonday(year: number): DateParts {
  return addDays(easterSunday(year), 1);
}

type CalendarSpec = {
  exchange: string;
  timezone: string;
  open: [number, number];
  close: [number, number];
  pre: [number, number] | null;
  post: [number, number] | null;
  holiday: (date: DateParts) => string | null;
  earlyClose: (date: DateParts) => [number, number] | null;
};

function usHoliday(date: DateParts): string | null {
  const { year } = date;
  const fixed = (m: number, d: number) =>
    observedFixed({
      year,
      month: m,
      day: d,
      weekday: new Date(Date.UTC(year, m - 1, d)).getUTCDay(),
    });
  const newYear: DateParts | null = (() => {
    const jan1 = Date.UTC(year, 0, 1);
    const weekday = new Date(jan1).getUTCDay();
    // NYSE does not observe New Year's Day on the preceding Friday when Jan 1 is Saturday.
    if (weekday === 6) return null;
    const parts = dateFromUtc(new Date(jan1));
    return observedFixed(parts);
  })();
  const checks: { date: DateParts | null; name: string }[] = [
    { date: newYear, name: "Neujahr" },
    { date: nthWeekday(year, 1, 1, 3), name: "Martin Luther King Jr. Day" },
    { date: nthWeekday(year, 2, 1, 3), name: "Presidents' Day" },
    { date: goodFriday(year), name: "Karfreitag" },
    { date: lastWeekday(year, 5, 1), name: "Memorial Day" },
    { date: fixed(6, 19), name: "Juneteenth" },
    { date: fixed(7, 4), name: "Unabhängigkeitstag" },
    { date: nthWeekday(year, 9, 1, 1), name: "Labor Day" },
    { date: nthWeekday(year, 11, 4, 4), name: "Thanksgiving" },
    { date: fixed(12, 25), name: "Weihnachten" },
  ];
  const hit = checks.find((item) => item.date && sameDate(item.date, date));
  return hit ? hit.name : null;
}

function usEarlyClose(date: DateParts): [number, number] | null {
  const thanksgiving = nthWeekday(date.year, 11, 4, 4);
  const afterThanksgiving = addDays(thanksgiving, 1);
  if (
    sameDate(date, afterThanksgiving) &&
    date.weekday >= 1 &&
    date.weekday <= 5
  ) {
    return [13, 0];
  }
  if (
    date.month === 12 &&
    date.day === 24 &&
    date.weekday >= 1 &&
    date.weekday <= 5 &&
    usHoliday(date) === null
  ) {
    return [13, 0];
  }
  if (
    date.month === 7 &&
    date.day === 3 &&
    date.weekday >= 1 &&
    date.weekday <= 5 &&
    usHoliday(date) === null
  ) {
    return [13, 0];
  }
  return null;
}

function europeHoliday(date: DateParts): string | null {
  const { year, month, day } = date;
  const fixed: { month: number; day: number; name: string }[] = [
    { month: 1, day: 1, name: "Neujahr" },
    { month: 5, day: 1, name: "Tag der Arbeit" },
    { month: 12, day: 24, name: "Heiligabend (Xetra geschlossen)" },
    { month: 12, day: 25, name: "Erster Weihnachtstag" },
    { month: 12, day: 26, name: "Zweiter Weihnachtstag" },
    { month: 12, day: 31, name: "Silvester (Xetra geschlossen)" },
  ];
  const fixedHit = fixed.find((f) => f.month === month && f.day === day);
  if (fixedHit) return fixedHit.name;
  if (sameDate(date, goodFriday(year))) return "Karfreitag";
  if (sameDate(date, easterMonday(year))) return "Ostermontag";
  return null;
}

const US_SPEC: CalendarSpec = {
  exchange: "NYSE/Nasdaq",
  timezone: "America/New_York",
  open: [9, 30],
  close: [16, 0],
  pre: [4, 0],
  post: [20, 0],
  holiday: usHoliday,
  earlyClose: usEarlyClose,
};

const EU_SPEC: CalendarSpec = {
  exchange: "Xetra",
  timezone: "Europe/Berlin",
  open: [9, 0],
  close: [17, 30],
  pre: null,
  post: null,
  holiday: europeHoliday,
  earlyClose: () => null,
};

type DaySchedule = {
  date: DateParts;
  trading: boolean;
  holiday: string | null;
  earlyClose: boolean;
  openAt: number | null;
  closeAt: number | null;
  preAt: number | null;
  postAt: number | null;
};

function scheduleFor(spec: CalendarSpec, date: DateParts): DaySchedule {
  const weekend = date.weekday === 0 || date.weekday === 6;
  const holiday = weekend ? null : spec.holiday(date);
  if (weekend || holiday) {
    return {
      date,
      trading: false,
      holiday: holiday ?? (weekend ? "Wochenende" : null),
      earlyClose: false,
      openAt: null,
      closeAt: null,
      preAt: null,
      postAt: null,
    };
  }
  const early = spec.earlyClose(date);
  const close = early ?? spec.close;
  const at = (hour: number, minute: number) =>
    wallTimeToUtc(date.year, date.month, date.day, hour, minute, spec.timezone);
  return {
    date,
    trading: true,
    holiday: null,
    earlyClose: early !== null,
    openAt: at(spec.open[0], spec.open[1]),
    closeAt: at(close[0], close[1]),
    preAt: spec.pre ? at(spec.pre[0], spec.pre[1]) : null,
    postAt: spec.post ? at(spec.post[0], spec.post[1]) : null,
  };
}

function venueSession(spec: CalendarSpec, now: number): VenueSession {
  const today = localDate(now, spec.timezone);
  const todaySchedule = scheduleFor(spec, today);
  let state: SessionState = "closed";
  let currentHoliday: string | null = null;

  if (todaySchedule.trading) {
    const open = todaySchedule.openAt!;
    const close = todaySchedule.closeAt!;
    if (now >= open && now < close) state = "open";
    else if (
      todaySchedule.preAt !== null &&
      now >= todaySchedule.preAt &&
      now < open
    )
      state = "pre";
    else if (
      todaySchedule.postAt !== null &&
      now >= close &&
      now < todaySchedule.postAt
    )
      state = "post";
  } else {
    currentHoliday = todaySchedule.holiday;
  }

  let nextOpen: number | null = null;
  let nextClose: number | null = null;
  let nextSchedule: DaySchedule | null = null;
  for (let offset = 0; offset <= 20; offset += 1) {
    const schedule = scheduleFor(spec, addDays(today, offset));
    if (!schedule.trading) continue;
    if (schedule.openAt! > now) {
      nextOpen = schedule.openAt;
      nextClose = schedule.closeAt;
      nextSchedule = schedule;
      break;
    }
    if (schedule.closeAt! > now) {
      nextOpen = schedule.openAt! > now ? schedule.openAt : null;
      nextClose = schedule.closeAt;
      nextSchedule = schedule;
      break;
    }
  }

  const exchangeHoliday = todaySchedule.trading ? null : currentHoliday;
  return {
    exchange: spec.exchange,
    timezone: spec.timezone,
    state,
    nextOpen,
    nextClose,
    asOf: now,
    earlyClose: nextSchedule?.earlyClose ?? todaySchedule.earlyClose,
    holiday: exchangeHoliday,
    source: "lokal berechnet (Intl/Feiertagsregeln)",
    coverage:
      "Regelmäßige Sitzungen und gesetzliche Feiertage; verkürzte Handelstage nach US-Regeln. Börsenkalender des Providers nicht geprüft.",
  };
}

/**
 * Compute sessions for the selected market focus. This is a deterministic
 * calendar approximation, labelled as such in every response; it is not a
 * provider-verified exchange calendar.
 */
export function marketSessions(
  market: string,
  now = Date.now(),
): VenueSession[] {
  if (market === "Europa") return [venueSession(EU_SPEC, now)];
  if (market === "Global")
    return [venueSession(US_SPEC, now), venueSession(EU_SPEC, now)];
  return [venueSession(US_SPEC, now)];
}

/** Local calendar date (YYYY-MM-DD) for an instant in an IANA zone. */
export function localDateString(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ms));
}
