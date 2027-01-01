"""Generate real companion payloads from simulated yfinance ticker data."""

import json
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "services/market-python"))
from app.yfdata import fetch_research


FIRST_EXPIRATION = "2030-01-18"
LATER_EXPIRATION = "2030-02-15"
ARTICLE = {
    "content": {
        "title": "Synthetic headline",
        "canonicalUrl": {"url": "https://example.com/headline"},
        "pubDate": "2026-12-29T10:00:00Z",
    }
}
CONTRACT = {"strike": 100, "bid": 2, "ask": 3, "volume": 4}
EMPTY_TABLE = pd.DataFrame(columns=["strike"])


class FixtureTicker:
    options = (FIRST_EXPIRATION, LATER_EXPIRATION)
    info = {"currentPrice": 100, "currency": "USD", "regularMarketTime": 1798538400}

    def __init__(self, symbol):
        self.symbol = symbol

    @property
    def news(self):
        return {
            "EMPTY": [],
            "INVALID": [{}],
            "MISSING": None,
            "MIXED": [None, ARTICLE, {}],
            "METADATA": [{"title": "Without link or timestamp"}],
        }[self.symbol]

    def option_chain(self, expiration):
        if expiration == LATER_EXPIRATION:
            return SimpleNamespace(calls=pd.DataFrame([CONTRACT]), puts=EMPTY_TABLE)
        calls, puts = {
            "EMPTY": (EMPTY_TABLE, pd.DataFrame()),
            "INVALID": (pd.DataFrame([{"strike": 0}, {"strike": "bad"}]), EMPTY_TABLE),
            "MISSING": (None, None),
            "ONEEMPTY": (None, EMPTY_TABLE),
            "NOFIELDS": (pd.DataFrame(index=[0]), EMPTY_TABLE),
            "MIXED": (pd.DataFrame([CONTRACT, {"strike": -1}]), None),
        }[self.symbol]
        return SimpleNamespace(calls=calls, puts=puts)


with patch("app.yfdata.yf.Ticker", side_effect=FixtureTicker):
    print(json.dumps({
        "news": {
            symbol: fetch_research(symbol, "news", None)
            for symbol in ("EMPTY", "INVALID", "MISSING", "MIXED", "METADATA")
        },
        "options": {
            symbol: fetch_research(symbol, "options", None)
            for symbol in ("EMPTY", "INVALID", "MISSING", "ONEEMPTY", "NOFIELDS", "MIXED")
        },
        "laterChain": fetch_research("EMPTY", "options", LATER_EXPIRATION),
    }, allow_nan=False))
