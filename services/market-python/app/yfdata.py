"""yfinance data adapter for the companion service.

All functions are synchronous and run inside a worker thread. They only read market
and research data; no order, account or trading function exists here.
"""

from __future__ import annotations

import math
import re
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urlparse

import pandas as pd
import yfinance as yf


class HttpFailure(Exception):
    def __init__(self, status: int, code: str) -> None:
        super().__init__(code)
        self.status = status
        self.code = code


SYMBOL_RE = re.compile(
    r"^(?:[A-Z0-9][A-Z0-9.:^/\-]{0,30}|\^[A-Z0-9][A-Z0-9.:^/\-]{0,29})$"
)
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
YF_MINUTE_INTERVALS = {1, 2, 5, 15, 30, 60, 90}
US_EXCHANGE_CODES = {"NMS", "NYQ", "NGM", "NCM", "ASE", "PCX", "BTS", "BATS"}

_CACHE_LOCK = threading.Lock()
_INFO_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_CURRENCY_CACHE: dict[str, tuple[float, str | None]] = {}


def _now_ms() -> int:
    return int(time.time() * 1000)


def _symbol(raw: str) -> str:
    symbol = raw.strip().upper()
    if not SYMBOL_RE.match(symbol):
        raise HttpFailure(422, "invalid_symbol")
    return symbol


def _number(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return number


def _text(value: Any, max_length: int = 300) -> str | None:
    if not isinstance(value, str):
        return None
    trimmed = value.strip()
    return trimmed[:max_length] if trimmed else None


def _bool(value: Any) -> bool | None:
    if isinstance(value, bool):
        return value
    if type(value).__name__ == "bool_":
        return bool(value)
    return None


def _http_url(value: Any) -> str | None:
    text = _text(value, 1000)
    if not text:
        return None
    try:
        parsed = urlparse(text)
    except ValueError:
        return None
    return text if parsed.scheme in ("http", "https") and parsed.netloc else None


def _date_only(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, str):
        match = re.match(r"^(\d{4}-\d{2}-\d{2})", value.strip())
        return match.group(1) if match else None
    try:
        stamp = pd.Timestamp(value)
    except Exception:
        return None
    if pd.isna(stamp):
        return None
    return stamp.strftime("%Y-%m-%d")


def _ms_from(value: Any) -> int | None:
    if value is None:
        return None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        number = float(value)
        if not math.isfinite(number):
            return None
        ms = int(number if number >= 1e12 else number * 1000)
        return ms if ms > 0 else None
    try:
        stamp = pd.Timestamp(value)
    except Exception:
        return None
    if pd.isna(stamp):
        return None
    if stamp.tzinfo is None:
        stamp = stamp.tz_localize("UTC")
    return int(stamp.timestamp() * 1000)


def _parse_interval(raw: str) -> tuple[str, int | None]:
    value = raw.strip()
    if value in ("D", "1D"):
        return ("day", None)
    if value in ("W", "1W"):
        return ("week", None)
    if value in ("M", "1M"):
        return ("month", None)
    if re.match(r"^[1-9][0-9]{0,3}$", value):
        minutes = int(value)
        if 1 <= minutes <= 1440:
            return ("minutes", minutes)
    raise HttpFailure(422, "invalid_interval")


def _ticker(symbol: str) -> Any:
    try:
        return yf.Ticker(symbol)
    except Exception as exc:  # pragma: no cover - network/library failure path
        raise HttpFailure(502, "upstream") from exc


def _info(symbol: str, ticker: Any) -> dict[str, Any]:
    now = time.monotonic()
    with _CACHE_LOCK:
        cached = _INFO_CACHE.get(symbol)
    if cached and cached[0] > now:
        return cached[1]
    try:
        raw = ticker.info
    except Exception as exc:
        message = str(exc).lower()
        if "404" in message or "not found" in message:
            raise HttpFailure(404, "not_found") from exc
        raise HttpFailure(502, "upstream") from exc
    info = raw if isinstance(raw, dict) else {}
    if info:
        with _CACHE_LOCK:
            _INFO_CACHE[symbol] = (now + 45.0, info)
    return info


def _fast(ticker: Any) -> Any:
    try:
        return ticker.fast_info
    except Exception:
        return None


def _fast_get(fast: Any, *keys: str) -> Any:
    if fast is None:
        return None
    # yfinance's FastInfo.get() exposes camelCase keys (lastPrice, previousClose);
    # older plain-dict fallbacks may use snake_case. Try both without letting one
    # unavailable optional field block the others.
    for key in keys:
        try:
            value = fast.get(key)
        except Exception:
            continue
        if value is not None:
            return value
    return None


def _fast_text(fast: Any, *keys: str) -> str | None:
    return _text(_fast_get(fast, *keys), 80)


def _fast_num(fast: Any, *keys: str) -> float | None:
    return _number(_fast_get(fast, *keys))


def _aggregate(rows: list[dict[str, Any]], interval_ms: int) -> list[dict[str, Any]]:
    buckets: dict[int, dict[str, Any]] = {}
    for bar in rows:
        bucket = (int(bar["time"]) // interval_ms) * interval_ms
        existing = buckets.get(bucket)
        if existing is None:
            buckets[bucket] = {
                "time": bucket,
                "open": bar["open"],
                "high": bar["high"],
                "low": bar["low"],
                "close": bar["close"],
                "volume": bar["volume"],
            }
        else:
            existing["high"] = max(existing["high"], bar["high"])
            existing["low"] = min(existing["low"], bar["low"])
            existing["close"] = bar["close"]
            existing["volume"] += bar["volume"]
    return [buckets[key] for key in sorted(buckets)]


def _period_for(fetch_interval: str) -> tuple[str, int]:
    if fetch_interval.endswith("m"):
        base = int(fetch_interval[:-1])
        if base <= 2:
            return ("5d", 7)
        if base <= 30:
            return ("1mo", 40)
        return ("6mo", 200)
    if fetch_interval == "1d":
        return ("2y", 760)
    if fetch_interval == "1wk":
        return ("5y", 1900)
    return ("10y", 3800)


def _recent_period(fetch_interval: str) -> str:
    """Short upstream window for tail/poll requests (small limit, no explicit from)."""
    if fetch_interval.endswith("m"):
        base = int(fetch_interval[:-1])
        if base <= 30:
            return "5d"
        return "1mo"
    if fetch_interval == "1d":
        return "1mo"
    if fetch_interval == "1wk":
        return "6mo"
    return "1y"


def fetch_bars(
    symbol: str,
    interval: str,
    limit: int,
    from_ms: int | None,
    to_ms: int | None,
) -> dict[str, Any]:
    sym = _symbol(symbol)
    kind, minutes = _parse_interval(interval)
    aggregate_minutes: int | None = None
    if kind == "minutes":
        assert minutes is not None
        if minutes in YF_MINUTE_INTERVALS:
            base = minutes
            fetch_interval = f"{minutes}m"
        else:
            base = next(
                (candidate for candidate in (90, 60, 30, 15, 5, 1) if minutes % candidate == 0),
                1,
            )
            fetch_interval = f"{base}m"
            aggregate_minutes = minutes
    elif kind == "day":
        fetch_interval = "1d"
    elif kind == "week":
        fetch_interval = "1wk"
    else:
        fetch_interval = "1mo"

    ticker = _ticker(sym)
    kwargs: dict[str, Any] = {"interval": fetch_interval, "auto_adjust": False, "actions": False, "prepost": False}
    if from_ms is not None or to_ms is not None:
        end_date = (
            datetime.fromtimestamp(to_ms / 1000, tz=timezone.utc).date()
            if to_ms is not None
            else datetime.now(timezone.utc).date()
        )
        if from_ms is not None:
            start_date = datetime.fromtimestamp(from_ms / 1000, tz=timezone.utc).date()
        else:
            _, days = _period_for(fetch_interval)
            start_date = end_date - timedelta(days=days)
        kwargs["start"] = start_date.isoformat()
        kwargs["end"] = (end_date + timedelta(days=1)).isoformat()
    else:
        if limit <= 20:
            kwargs["period"] = _recent_period(fetch_interval)
        else:
            period, _ = _period_for(fetch_interval)
            kwargs["period"] = period

    try:
        frame = ticker.history(**kwargs)
    except Exception as exc:
        message = str(exc).lower()
        if isinstance(exc, ValueError) or "data not available" in message or "period" in message:
            raise HttpFailure(422, "range_unavailable") from exc
        raise HttpFailure(502, "upstream") from exc

    rows: list[dict[str, Any]] = []
    if isinstance(frame, pd.DataFrame) and not frame.empty:
        for index, row in frame.iterrows():
            bar_time = _ms_from(index)
            open_ = _number(row.get("Open"))
            high = _number(row.get("High"))
            low = _number(row.get("Low"))
            close = _number(row.get("Close"))
            if (
                bar_time is None
                or open_ is None
                or high is None
                or low is None
                or close is None
                or open_ <= 0
                or high <= 0
                or low <= 0
                or close <= 0
            ):
                continue
            volume = _number(row.get("Volume"))
            rows.append(
                {
                    "time": bar_time,
                    "open": open_,
                    "high": high,
                    "low": low,
                    "close": close,
                    "volume": volume if volume is not None and volume >= 0 else 0.0,
                }
            )
    rows.sort(key=lambda bar: bar["time"])
    if aggregate_minutes is not None:
        rows = _aggregate(rows, aggregate_minutes * 60_000)
    if from_ms is not None:
        rows = [bar for bar in rows if bar["time"] >= from_ms]
    if to_ms is not None:
        rows = [bar for bar in rows if bar["time"] <= to_ms]
    if len(rows) > limit:
        rows = rows[-limit:]

    fast = _fast(ticker)
    currency = _fast_text(fast, "currency")
    if currency is None:
        try:
            currency = _text(_info(sym, ticker).get("currency"), 12)
        except HttpFailure:
            currency = None
    if currency is not None:
        currency = currency.upper()
    return {
        "symbol": sym,
        "feed": "yfinance",
        "currency": currency,
        # auto_adjust=False alone does not prove that splits are unadjusted;
        # label the price basis as unverified and never apply a second adjustment.
        "adjustment": "unverified",
        "delayed": True,
        "fetchedAt": _now_ms(),
        "bars": rows,
    }


def _quote_fields(sym: str, ticker: Any) -> dict[str, Any]:
    fast = _fast(ticker)
    try:
        info = _info(sym, ticker)
    except HttpFailure:
        info = {}
    # Prefer .info (single cached request). Only fall back to FastInfo if .info
    # is rate-limited or lacks the field; FastInfo may perform its own history
    # request, which must not run on every healthy quote.
    price = _number(info.get("currentPrice")) or _number(info.get("regularMarketPrice"))
    if price is None or price <= 0:
        price = _fast_num(fast, "lastPrice", "last_price")
    previous_close = _number(info.get("regularMarketPreviousClose")) or _number(
        info.get("previousClose")
    )
    if previous_close is None:
        previous_close = _fast_num(fast, "previousClose", "previous_close")
    bid = _number(info.get("bid"))
    ask = _number(info.get("ask"))
    currency = _text(info.get("currency"), 12) or _fast_text(fast, "currency")
    exchange = _text(info.get("exchange"), 40) or _fast_text(fast, "exchange")
    time_ms: int | None = None
    market_time = _number(info.get("regularMarketTime"))
    if market_time is not None and market_time > 0:
        time_ms = _ms_from(market_time)
    if time_ms is None:
        for kwargs in (
            {"period": "1d", "interval": "1m"},
            {"period": "5d", "interval": "1d"},
        ):
            try:
                frame = ticker.history(
                    auto_adjust=False, actions=False, prepost=False, **kwargs
                )
                if isinstance(frame, pd.DataFrame) and not frame.empty:
                    time_ms = _ms_from(frame.index[-1])
                    if time_ms is not None:
                        break
            except Exception:
                continue
    return {
        "symbol": sym,
        "name": _text(info.get("longName"), 200) or _text(info.get("shortName"), 200),
        "exchange": exchange,
        "currency": currency.upper() if currency else None,
        "price": price if price is not None and price > 0 else None,
        "previousClose": previous_close if previous_close is not None and previous_close > 0 else None,
        "bid": bid if bid is not None and bid > 0 else None,
        "ask": ask if ask is not None and ask > 0 else None,
        "time": time_ms,
        "delayed": True,
        "feed": "yfinance",
    }


def fetch_quote(symbol: str) -> dict[str, Any]:
    sym = _symbol(symbol)
    return _quote_fields(sym, _ticker(sym))


def fetch_meta(symbol: str) -> dict[str, Any]:
    sym = _symbol(symbol)
    ticker = _ticker(sym)
    fast = _fast(ticker)
    try:
        info = _info(sym, ticker)
    except HttpFailure as exc:
        if exc.status == 404:
            raise
        info = {}
    name = _text(info.get("longName"), 200) or _text(info.get("shortName"), 200)
    exchange_code = _text(info.get("exchange"), 40) or _fast_text(
        fast, "exchange"
    )
    exchange = (
        _text(info.get("fullExchangeName"), 80)
        or _text(info.get("exchDisp"), 80)
        or exchange_code
    )
    currency = _text(info.get("currency"), 12) or _fast_text(fast, "currency")
    timezone_name = (
        _text(info.get("exchangeTimezoneName"), 64)
        or _text(info.get("timezone"), 64)
        or _fast_text(fast, "timezone")
    )
    quote_type = _text(info.get("quoteType"), 40) or _fast_text(
        fast, "quoteType", "quote_type"
    )
    if (
        not any((name, exchange, currency, quote_type))
        and _fast_num(fast, "lastPrice", "last_price") is None
    ):
        raise HttpFailure(404, "not_found")
    session: dict[str, Any] | None = None
    if (
        quote_type in ("EQUITY", "ETF")
        and timezone_name == "America/New_York"
        and exchange_code in US_EXCHANGE_CODES
    ):
        session = {
            "regular": "0930-1600",
            "extended": "0400-2000",
            "timezone": "America/New_York",
        }
    return {
        "symbol": sym,
        "name": name,
        "exchange": exchange,
        "exchangeCode": exchange_code,
        "currency": currency.upper() if currency else None,
        "timezone": timezone_name,
        "assetClass": quote_type,
        "quoteType": quote_type,
        "session": session,
    }


def _lookup_currency(sym: str) -> str | None:
    now = time.monotonic()
    with _CACHE_LOCK:
        cached = _CURRENCY_CACHE.get(sym)
    if cached and cached[0] > now:
        return cached[1]
    currency: str | None = None
    try:
        ticker = yf.Ticker(sym)
        currency = _fast_text(_fast(ticker), "currency")
        if currency is None:
            currency = _text(_info(sym, ticker).get("currency"), 12)
        if currency is not None:
            currency = currency.upper()
    except Exception:
        currency = None
    with _CACHE_LOCK:
        _CURRENCY_CACHE[sym] = (now + 600.0, currency)
    return currency


def fetch_search(query: str, limit: int, currency_lookup: int) -> dict[str, Any]:
    clean = query.strip()
    if not clean or len(clean) > 64:
        raise HttpFailure(422, "invalid_query")
    try:
        try:
            search = yf.Search(clean, max_results=max(limit * 2, 10), news_count=0)
        except TypeError:
            search = yf.Search(clean, max_results=max(limit * 2, 10))
        raw_quotes = getattr(search, "quotes", None)
    except Exception as exc:
        raise HttpFailure(502, "upstream") from exc
    candidates: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    venue_counts: dict[str, int] = {}
    for raw in raw_quotes if isinstance(raw_quotes, list) else []:
        if not isinstance(raw, dict):
            continue
        symbol = _text(raw.get("symbol"), 31)
        if not symbol:
            continue
        symbol = symbol.upper()
        exchange_code = _text(raw.get("exchange"), 40)
        exchange = _text(raw.get("exchDisp"), 80) or exchange_code
        key = (symbol, (exchange_code or exchange or "").upper())
        if symbol.startswith("^") or not SYMBOL_RE.match(symbol) or key in seen:
            continue
        seen.add(key)
        # A second listing beyond the result limit still makes the ticker
        # ambiguous for the currency lookup.
        venue_counts[symbol] = venue_counts.get(symbol, 0) + 1
        if len(candidates) >= limit:
            continue
        quote_type = _text(raw.get("quoteType"), 40) or _text(raw.get("typeDisp"), 40)
        candidates.append(
            {
                "symbol": symbol,
                "name": _text(raw.get("longname"), 200)
                or _text(raw.get("shortname"), 200)
                or _text(raw.get("longName"), 200)
                or _text(raw.get("shortName"), 200),
                "exchange": exchange,
                "exchangeCode": exchange_code,
                "currency": _text(raw.get("currency"), 12),
                "assetClass": quote_type,
                "quoteType": quote_type,
            }
        )
    if candidates and currency_lookup > 0:
        # A ticker-only lookup cannot identify the currency of a second venue.
        targets = [
            item for item in candidates
            if item["currency"] is None
            and venue_counts[item["symbol"]] == 1
        ][:currency_lookup]
    else:
        targets = []
    if targets:
        try:
            with ThreadPoolExecutor(max_workers=min(4, len(targets))) as pool:
                currencies = list(pool.map(lambda item: _lookup_currency(item["symbol"]), targets))
            for item, currency in zip(targets, currencies):
                if item["currency"] is None and currency is not None:
                    item["currency"] = currency
        except Exception:
            pass
    missing: list[str] = []
    for item in candidates:
        if item["currency"] is not None:
            item["currency"] = item["currency"].upper()
        else:
            missing.append(f"currency:{item['symbol']}")
    return {
        "query": clean,
        "source": "yfinance",
        "fetchedAt": _now_ms(),
        "results": candidates,
        "missing": missing,
    }


# ---------------------------------------------------------------------------
# Research
# ---------------------------------------------------------------------------

FINANCIAL_LABELS: dict[str, list[str]] = {
    "revenue": ["Total Revenue", "Operating Revenue"],
    "grossProfit": ["Gross Profit"],
    "operatingIncome": ["Operating Income", "Total Operating Income As Reported"],
    "netIncome": [
        "Net Income",
        "Net Income Common Stockholders",
        "Net Income From Continuing Operation Net Minority Interest",
    ],
    "epsDiluted": ["Diluted EPS"],
    "totalAssets": ["Total Assets"],
    "totalLiabilities": ["Total Liabilities Net Minority Interest", "Total Liabilities"],
    "totalEquity": ["Stockholders Equity", "Total Equity Gross Minority Interest", "Common Stock Equity"],
    "operatingCashFlow": [
        "Operating Cash Flow",
        "Total Cash From Operating Activities",
        "Cash Flow From Continuing Operating Activities",
    ],
    "capitalExpenditure": ["Capital Expenditure", "Capital Expenditures"],
    "freeCashFlow": ["Free Cash Flow"],
    "dividendsPerShare": [],
    "totalDebt": ["Total Debt"],
    "cashAndCashEquivalents": ["Cash And Cash Equivalents", "Cash Cash Equivalents And Short Term Investments"],
}


def _frame(ticker: Any, name: str) -> pd.DataFrame | None:
    try:
        value = getattr(ticker, name)
    except Exception:
        return None
    return value if isinstance(value, pd.DataFrame) and not value.empty else None


def _frame_value(frame: pd.DataFrame | None, column: Any, labels: list[str]) -> float | None:
    if frame is None or column is None or not labels:
        return None
    for label in labels:
        if label not in frame.index:
            continue
        try:
            raw = frame.loc[label, column]
        except Exception:
            continue
        if isinstance(raw, pd.Series):
            raw = raw.iloc[0]
        value = _number(raw)
        if value is not None:
            return value
    return None


def _column_map(frame: pd.DataFrame | None) -> dict[str, Any]:
    if frame is None:
        return {}
    result: dict[str, Any] = {}
    for column in frame.columns:
        date = _date_only(column)
        if date and date not in result:
            result[date] = column
    return result


def _financials(sym: str, ticker: Any, fetched_at: int) -> dict[str, Any]:
    fast = _fast(ticker)
    try:
        info = _info(sym, ticker)
    except HttpFailure:
        info = {}
    currency = _fast_text(fast, "currency") or _text(info.get("currency"), 12)
    currency = currency.upper() if currency else None
    name = _text(info.get("longName"), 200) or _text(info.get("shortName"), 200)
    missing: list[str] = []

    annual_income = _frame(ticker, "income_stmt")
    annual_balance = _frame(ticker, "balance_sheet")
    annual_cash = _frame(ticker, "cashflow")
    quarter_income = _frame(ticker, "quarterly_income_stmt")
    quarter_balance = _frame(ticker, "quarterly_balance_sheet")
    quarter_cash = _frame(ticker, "quarterly_cashflow")

    groups = [
        ("annual", 5, annual_income, annual_balance, annual_cash),
        ("quarter", 8, quarter_income, quarter_balance, quarter_cash),
    ]
    periods: list[dict[str, Any]] = []
    for period_type, max_periods, income, balance, cashflow in groups:
        if income is None and balance is None and cashflow is None:
            continue
        dates: set[str] = set()
        for frame in (income, balance, cashflow):
            dates.update(_column_map(frame).keys())
        ordered = sorted(dates, reverse=True)[:max_periods]
        income_cols = _column_map(income)
        balance_cols = _column_map(balance)
        cash_cols = _column_map(cashflow)
        for date in ordered:
            income_col = income_cols.get(date)
            balance_col = balance_cols.get(date)
            cash_col = cash_cols.get(date)
            values: dict[str, float | None] = {}
            for key, labels in FINANCIAL_LABELS.items():
                if key in (
                    "totalAssets",
                    "totalLiabilities",
                    "totalEquity",
                    "totalDebt",
                    "cashAndCashEquivalents",
                ):
                    value = _frame_value(balance, balance_col, labels)
                elif key in ("operatingCashFlow", "capitalExpenditure", "freeCashFlow"):
                    value = _frame_value(cashflow, cash_col, labels)
                else:
                    value = _frame_value(income, income_col, labels)
                values[key] = value
            periods.append(
                {
                    "periodEnd": date,
                    "periodType": period_type,
                    "fiscalPeriod": None,
                    "reportedAt": None,
                    "currency": currency,
                    "unit": currency or "unknown",
                    "values": values,
                }
            )
    if annual_income is None and quarter_income is None:
        missing.append("financials:income_statement_unavailable")
    if annual_balance is None and quarter_balance is None:
        missing.append("financials:balance_sheet_unavailable")
    if annual_cash is None and quarter_cash is None:
        missing.append("financials:cash_flow_unavailable")
    if not periods:
        missing.append("financials:no_periods")
    periods.sort(key=lambda item: (item["periodEnd"], item["periodType"]), reverse=True)
    return {
        "name": name,
        "currency": currency,
        "source": "yfinance",
        "asOf": fetched_at,
        "periods": periods,
        "missing": missing,
        "gaps": missing,
    }


def _calendar_number(calendar: dict[str, Any], key: str) -> float | None:
    raw = calendar.get(key)
    if isinstance(raw, (list, tuple)):
        for entry in raw:
            value = _number(entry)
            if value is not None:
                return value
        return None
    return _number(raw)


def _calendar_date(calendar: dict[str, Any]) -> str | None:
    raw = calendar.get("Earnings Date")
    values = list(raw) if isinstance(raw, (list, tuple)) else [raw]
    for value in values:
        date = _date_only(value)
        if date:
            return date
    return None


def _earnings(sym: str, ticker: Any, fetched_at: int) -> dict[str, Any]:
    try:
        raw_calendar = ticker.calendar
    except Exception:
        raw_calendar = None
    calendar = raw_calendar if isinstance(raw_calendar, dict) else {}
    next_date = _calendar_date(calendar)
    eps_estimate = _calendar_number(calendar, "Earnings Average")
    eps_low = _calendar_number(calendar, "Earnings Low")
    eps_high = _calendar_number(calendar, "Earnings High")
    revenue_estimate = _calendar_number(calendar, "Revenue Average")
    revenue_low = _calendar_number(calendar, "Revenue Low")
    revenue_high = _calendar_number(calendar, "Revenue High")
    calendar_out = {
        "nextDate": next_date,
        "epsEstimate": eps_estimate,
        "epsLow": eps_low,
        "epsHigh": eps_high,
        "revenueEstimate": revenue_estimate,
        "revenueLow": revenue_low,
        "revenueHigh": revenue_high,
        "timeOfDay": "unknown",
    }
    events: dict[str, dict[str, Any]] = {}
    history = _frame(ticker, "earnings_dates")
    if history is not None:
        columns = set(str(column) for column in history.columns)
        for index, row in history.iterrows():
            date = _date_only(index)
            if not date:
                continue
            eps_est = _number(row.get("EPS Estimate")) if "EPS Estimate" in columns else None
            eps_act = _number(row.get("Reported EPS")) if "Reported EPS" in columns else None
            surprise = _number(row.get("Surprise(%)")) if "Surprise(%)" in columns else None
            status = "confirmed" if eps_act is not None else "estimated" if eps_est is not None else "unknown"
            events[date] = {
                "date": date,
                "time": None,
                "session": "unknown",
                "timeOfDay": "unknown",
                "status": status,
                "epsEstimate": eps_est,
                "epsActual": eps_act,
                "surprisePct": surprise,
                "revenueEstimate": None,
                "revenueActual": None,
                "fiscalPeriod": None,
                "source": "yfinance",
            }
    if next_date:
        existing = events.get(next_date)
        if existing is None:
            events[next_date] = {
                "date": next_date,
                "time": None,
                "session": "unknown",
                "timeOfDay": "unknown",
                "status": "estimated",
                "epsEstimate": eps_estimate,
                "epsActual": None,
                "surprisePct": None,
                "revenueEstimate": revenue_estimate,
                "revenueActual": None,
                "fiscalPeriod": None,
                "source": "yfinance",
            }
        else:
            if existing["epsEstimate"] is None:
                existing["epsEstimate"] = eps_estimate
            if existing["revenueEstimate"] is None:
                existing["revenueEstimate"] = revenue_estimate
    missing: list[str] = ["earnings:time_of_day_unknown"]
    if next_date is None:
        missing.append("earnings:next_date_missing")
    if history is None:
        missing.append("earnings:history_unavailable")
    ordered = sorted(events.values(), key=lambda item: item["date"])
    return {
        "source": "yfinance",
        "asOf": fetched_at,
        "calendar": calendar_out,
        "events": ordered[-20:],
        "missing": missing,
        "gaps": missing,
    }


def _option_rows(
    frame: Any, expiration: str, currency: str | None
) -> tuple[list[dict[str, Any]], bool, str | None]:
    if not isinstance(frame, pd.DataFrame):
        return [], False, "options:chain_side_unavailable"
    truncated = len(frame) > 300
    rows: list[dict[str, Any]] = []
    for record in frame.head(300).to_dict("records"):
        strike = _number(record.get("strike"))
        if strike is None or strike <= 0:
            continue
        rows.append(
            {
                "contractSymbol": _text(record.get("contractSymbol"), 60),
                "strike": strike,
                "expiration": expiration,
                "lastPrice": _number(record.get("lastPrice")),
                "last": _number(record.get("lastPrice")),
                "bid": _number(record.get("bid")),
                "ask": _number(record.get("ask")),
                "change": _number(record.get("change")),
                "percentChange": _number(record.get("percentChange")),
                "volume": _number(record.get("volume")),
                "openInterest": _number(record.get("openInterest")),
                "impliedVolatility": _number(record.get("impliedVolatility")),
                "inTheMoney": _bool(record.get("inTheMoney")),
                "currency": currency,
                "multiplier": _number(record.get("contractSize")),
            }
        )
    rows.sort(key=lambda item: item["strike"])
    gap = "options:invalid_contracts" if len(rows) < min(len(frame), 300) else None
    return rows, truncated, gap


def _options(sym: str, ticker: Any, expiration: str | None, fetched_at: int) -> dict[str, Any]:
    try:
        raw_expirations = ticker.options
    except Exception as exc:
        raise HttpFailure(502, "upstream") from exc
    expirations = sorted(
        {
            value
            for value in (_date_only(item) for item in (raw_expirations or []))
            if value is not None
        }
    )
    missing: list[str] = []
    chosen: str | None = None
    if expiration is not None:
        if expiration in expirations:
            chosen = expiration
        else:
            missing.append("options:expiration_not_available")
    elif expirations:
        chosen = expirations[0]
    else:
        missing.append("options:no_expirations")
    quote = _quote_fields(sym, ticker)
    currency = quote.get("currency")
    chain: dict[str, Any] | None = None
    if chosen is not None:
        try:
            raw_chain = ticker.option_chain(chosen)
            calls, calls_truncated, calls_gap = _option_rows(
                getattr(raw_chain, "calls", None), chosen, currency
            )
            puts, puts_truncated, puts_gap = _option_rows(
                getattr(raw_chain, "puts", None), chosen, currency
            )
            chain_gaps = dict.fromkeys(
                gap for gap in (calls_gap, puts_gap) if gap is not None
            )
            missing.extend(chain_gaps)
            if calls or puts or not chain_gaps:
                chain = {
                    "expiration": chosen,
                    "asOf": fetched_at,
                    "delayed": True,
                    "feed": "yfinance",
                    "source": "yfinance",
                    "calls": calls,
                    "puts": puts,
                    "truncated": calls_truncated or puts_truncated,
                }
        except Exception:
            missing.append("options:chain_unavailable")
    if quote.get("price") is None:
        missing.append("options:underlying_price_missing")
    return {
        "source": "yfinance",
        "asOf": fetched_at,
        "currency": currency,
        "delayed": True,
        "feed": "yfinance",
        "underlying": quote,
        "expirations": expirations,
        "expiration": chosen,
        "chain": chain,
        "missing": missing,
        "gaps": missing,
    }


def _news_item(raw: dict[str, Any], sym: str) -> dict[str, Any] | None:
    content = raw.get("content") if isinstance(raw.get("content"), dict) else None
    title = _text(content.get("title") if content else raw.get("title"), 300)
    if not title:
        return None
    link = None
    if content:
        canonical = content.get("canonicalUrl") if isinstance(content.get("canonicalUrl"), dict) else {}
        click = content.get("clickThroughUrl") if isinstance(content.get("clickThroughUrl"), dict) else {}
        link = _http_url(canonical.get("url")) or _http_url(click.get("url"))
    if link is None:
        link = _http_url(raw.get("link")) or _http_url(raw.get("url"))
    publisher = None
    if content and isinstance(content.get("provider"), dict):
        publisher = _text(content["provider"].get("displayName"), 120)
    publisher = publisher or _text(raw.get("publisher"), 120)
    summary = _text(content.get("summary") if content else raw.get("summary"), 1500)
    published_at = None
    if content:
        published_at = _ms_from(content.get("pubDate"))
    if published_at is None:
        published_at = _ms_from(raw.get("providerPublishTime"))
    related = raw.get("relatedTickers")
    if not isinstance(related, list) and content:
        related = content.get("relatedTickers")
    symbols = [
        item.strip().upper()
        for item in (related if isinstance(related, list) else [])
        if isinstance(item, str) and SYMBOL_RE.match(item.strip().upper())
    ]
    if not symbols:
        symbols = [sym]
    raw_id = _text(raw.get("id"), 120)
    identifier = raw_id or uuid.uuid5(uuid.NAMESPACE_URL, link or title.lower()).hex[:16]
    return {
        "id": identifier,
        "title": title,
        "publisher": publisher,
        "source": publisher,
        "publishedAt": published_at,
        "link": link,
        "url": link,
        "summary": summary,
        "symbols": symbols[:12],
    }


def _news(sym: str, ticker: Any, fetched_at: int) -> dict[str, Any]:
    try:
        raw_items = ticker.news
    except Exception as exc:
        raise HttpFailure(502, "upstream") from exc
    items: list[dict[str, Any]] = []
    missing: list[str] = []
    if isinstance(raw_items, list):
        for raw in raw_items:
            item = _news_item(raw, sym) if isinstance(raw, dict) else None
            if item is not None:
                items.append(item)
        if len(items) < len(raw_items):
            missing.append("news:invalid_items")
    else:
        missing.append("news:invalid_response")
    items.sort(key=lambda item: item["publishedAt"] or 0, reverse=True)
    limited = items[:30]
    if any(item["link"] is None for item in limited):
        missing.append("news:link_missing_partial")
    if any(item["publishedAt"] is None for item in limited):
        missing.append("news:published_at_missing_partial")
    return {
        "source": "yfinance",
        "asOf": fetched_at,
        "items": limited,
        "missing": missing,
        "gaps": missing,
    }


def fetch_research(symbol: str, kind: str, expiration: str | None) -> dict[str, Any]:
    sym = _symbol(symbol)
    ticker = _ticker(sym)
    fetched_at = _now_ms()
    if kind == "financials":
        data = _financials(sym, ticker, fetched_at)
    elif kind == "earnings":
        data = _earnings(sym, ticker, fetched_at)
    elif kind == "options":
        data = _options(sym, ticker, expiration, fetched_at)
    elif kind == "news":
        data = _news(sym, ticker, fetched_at)
    else:
        raise HttpFailure(422, "invalid_kind")
    missing = data.get("missing")
    missing_list = [item for item in missing if isinstance(item, str)] if isinstance(missing, list) else []
    # Direct payload (no {data: ...} envelope) so server-side modules such as
    # insights can normalize it unchanged; the Node.js backend wraps it into ResearchResponse.
    payload = dict(data)
    payload.update(
        {
            "symbol": sym,
            "kind": kind,
            "source": "yfinance",
            "fetchedAt": fetched_at,
            "asOf": fetched_at,
            "delayed": True,
            "missing": missing_list,
            "gaps": missing_list,
        }
    )
    return payload
