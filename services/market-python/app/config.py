"""Server-side configuration for the yfinance companion.

The service only talks to Yahoo Finance through yfinance. It never accepts orders,
holds no broker credentials and requires the shared MARKET_COMPANION_TOKEN from
the Node.js backend.
"""

from __future__ import annotations

import os
from dataclasses import dataclass


class ConfigError(RuntimeError):
    """Raised when a required security setting is missing."""


@dataclass(frozen=True)
class Settings:
    token: str
    request_timeout: float
    search_currency_lookup: int


def _float_env(name: str, default: float, minimum: float, maximum: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError:
        return default
    if value < minimum or value > maximum:
        return default
    return value


def _int_env(name: str, default: int, minimum: int, maximum: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    if value < minimum or value > maximum:
        return default
    return value


def load_settings() -> Settings:
    token = os.environ.get("MARKET_COMPANION_TOKEN", "").strip()
    if len(token) < 16:
        raise ConfigError(
            "MARKET_COMPANION_TOKEN must be set to a secret of at least 16 characters."
        )
    return Settings(
        token=token,
        request_timeout=_float_env("MARKET_COMPANION_TIMEOUT", 20.0, 2.0, 45.0),
        search_currency_lookup=_int_env("MARKET_SEARCH_CURRENCY_LOOKUP", 8, 0, 20),
    )
