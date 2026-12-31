"""FastAPI companion for supplementary yfinance market data.

Routes are exposed under /v1/* and as root aliases (/bars, /quote, /meta, /search,
/research, /health) so the Node.js backend and insights can share one fixed base URL
(http://market:8080 inside the Compose network). Every data route requires
`Authorization: Bearer <MARKET_COMPANION_TOKEN>`.
"""

from __future__ import annotations

import asyncio
import hmac
import logging
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from typing import Any, Callable

import yfinance as yf
from fastapi import APIRouter, Depends, FastAPI, Header, Query, Request
from fastapi.responses import JSONResponse

from . import yfdata
from .config import load_settings

settings = load_settings()

app = FastAPI(
    title="TAPEBELL Market Companion",
    version="0.9.14",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)


@app.middleware("http")
async def security_headers(request: Request, call_next: Callable[..., Any]) -> Any:
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    return response


def require_token(authorization: str | None = Header(default=None)) -> None:
    expected = settings.token.encode("utf-8")
    supplied = ""
    if authorization:
        scheme, _, value = authorization.partition(" ")
        if scheme.lower() == "bearer":
            supplied = value.strip()
    if not supplied or not hmac.compare_digest(supplied.encode("utf-8"), expected):
        raise yfdata.HttpFailure(401, "unauthorized")


# A Dashboard request fans out into several quote/bar/research calls at once.
# asyncio.to_thread uses the small default executor (CPU+4, often 5-6 workers),
# so requests queue up and hit the Node.js timeouts even though each single GET
# works. A slightly larger bounded executor keeps those calls independent.
_EXECUTOR = ThreadPoolExecutor(max_workers=16, thread_name_prefix="yf-companion")
_logger = logging.getLogger("uvicorn.error")


async def run_blocking(func: Callable[..., Any], *args: Any) -> Any:
    loop = asyncio.get_running_loop()
    try:
        return await asyncio.wait_for(
            loop.run_in_executor(_EXECUTOR, partial(func, *args)),
            timeout=settings.request_timeout,
        )
    except asyncio.TimeoutError as exc:
        raise yfdata.HttpFailure(504, "timeout") from exc


api = APIRouter(dependencies=[Depends(require_token)])

SymbolQuery = Query(
    ...,
    min_length=1,
    max_length=31,
    pattern=r"^(?:[A-Za-z0-9][A-Za-z0-9.:^/\-]{0,30}|\^[A-Za-z0-9][A-Za-z0-9.:^/\-]{0,29})$",
)
IntervalQuery = Query(default="D", pattern=r"^(?:[1-9][0-9]{0,3}|D|W|M|1D|1W|1M)$")


@api.get("/health")
async def health() -> dict[str, Any]:
    return {"status": "ok", "yfinanceVersion": getattr(yf, "__version__", None)}


@api.get("/bars")
async def bars(
    symbol: str = SymbolQuery,
    interval: str = IntervalQuery,
    limit: int = Query(default=500, ge=1, le=5000),
    from_ms: int | None = Query(default=None, alias="from", ge=1, le=4102444800000),
    to_ms: int | None = Query(default=None, alias="to", ge=1, le=4102444800000),
) -> dict[str, Any]:
    if from_ms is not None and to_ms is not None and from_ms > to_ms:
        raise yfdata.HttpFailure(422, "invalid_range")
    return await run_blocking(
        yfdata.fetch_bars, symbol, interval, limit, from_ms, to_ms
    )


@api.get("/quote")
async def quote(symbol: str = SymbolQuery) -> dict[str, Any]:
    return await run_blocking(yfdata.fetch_quote, symbol)


@api.get("/meta")
async def meta(symbol: str = SymbolQuery) -> dict[str, Any]:
    return await run_blocking(yfdata.fetch_meta, symbol)


@api.get("/search")
async def search(
    q: str = Query(..., min_length=1, max_length=64),
    limit: int = Query(default=10, ge=1, le=20),
) -> dict[str, Any]:
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in q):
        raise yfdata.HttpFailure(422, "invalid_query")
    return await run_blocking(
        yfdata.fetch_search, q.strip(), limit, settings.search_currency_lookup
    )


@api.get("/research")
async def research(
    symbol: str = SymbolQuery,
    kind: str = Query(..., pattern=r"^(financials|earnings|options|news)$"),
    expiration: str | None = Query(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
) -> dict[str, Any]:
    return await run_blocking(yfdata.fetch_research, symbol, kind, expiration)


app.include_router(api, prefix="/v1")
app.include_router(api)


@app.get("/healthz")
async def healthz() -> dict[str, str]:
    """Minimal liveness probe for the container; exposes no data or versions."""
    return {"status": "ok"}


@app.exception_handler(yfdata.HttpFailure)
async def handle_failure(_request: Request, exc: yfdata.HttpFailure) -> JSONResponse:
    headers = {"WWW-Authenticate": "Bearer"} if exc.status == 401 else None
    return JSONResponse({"error": exc.code}, status_code=exc.status, headers=headers)


@app.exception_handler(Exception)
async def handle_unexpected(_request: Request, exc: Exception) -> JSONResponse:
    # Never return upstream details or tokens to the caller; log only the type.
    _logger.warning("companion request failed: %s", type(exc).__name__)
    return JSONResponse({"error": "upstream"}, status_code=502)
