"""Minimal client for the (unofficial) Yahoo Finance endpoints."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote

from aiohttp import ClientError, ClientSession, ClientTimeout

HOSTS = ("https://query1.finance.yahoo.com", "https://query2.finance.yahoo.com")
HEADERS = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) HomeAssistant-ETFTracker"}
# Currencies quoted in a 1/100 unit
MINOR_UNITS = {"GBp": "GBP", "GBX": "GBP", "ZAc": "ZAR", "ZAC": "ZAR", "ILA": "ILS"}


class YahooError(Exception):
    """Data could not be fetched."""


def parse_chart(payload: dict[str, Any]) -> dict[str, Any]:
    """Turn a chart response into {currency, name, closes, splits}."""
    try:
        result = payload["chart"]["result"][0]
        meta = result["meta"]
        currency = meta["currency"]
    except (KeyError, IndexError, TypeError) as err:
        raise YahooError("Unexpected response or unknown symbol") from err

    divisor = 100.0 if currency in MINOR_UNITS else 1.0
    currency = MINOR_UNITS.get(currency, currency.upper())
    offset = meta.get("gmtoffset", 0)

    def day(stamp: int) -> str:
        return datetime.fromtimestamp(stamp + offset, timezone.utc).date().isoformat()

    quotes = (result.get("indicators", {}).get("quote") or [{}])[0]
    closes: dict[str, float] = {}
    for stamp, close in zip(result.get("timestamp") or [], quotes.get("close") or []):
        if close is not None and close > 0:
            closes[day(stamp)] = round(close / divisor, 6)
    # The live price wins over the (possibly incomplete) daily bar.
    price, stamp = meta.get("regularMarketPrice"), meta.get("regularMarketTime")
    if price and stamp:
        closes[day(stamp)] = round(price / divisor, 6)

    splits: dict[str, float] = {}
    for event in (result.get("events") or {}).get("splits", {}).values():
        if event.get("denominator"):
            splits[day(event["date"])] = event["numerator"] / event["denominator"]

    return {
        "currency": currency,
        "name": meta.get("longName") or meta.get("shortName") or meta.get("symbol"),
        "closes": closes,
        "splits": splits,
    }


class YahooClient:
    def __init__(self, session: ClientSession) -> None:
        self._session = session
        self._limit = asyncio.Semaphore(3)

    async def _get(self, path: str, params: dict[str, Any]) -> dict[str, Any]:
        error = "no response"
        async with self._limit:
            for host in HOSTS:
                try:
                    async with self._session.get(
                        host + path, params=params, headers=HEADERS,
                        timeout=ClientTimeout(total=20),
                    ) as response:
                        if response.status == 200:
                            return await response.json(content_type=None)
                        error = f"HTTP {response.status}"
                        if response.status == 404:
                            break
                except (ClientError, TimeoutError, ValueError) as err:
                    error = str(err) or type(err).__name__
        raise YahooError(error)

    async def chart(self, symbol: str, start: datetime) -> dict[str, Any]:
        payload = await self._get(
            f"/v8/finance/chart/{quote(symbol, safe='')}",
            {
                "period1": int(start.timestamp()),
                "period2": int(datetime.now(timezone.utc).timestamp()) + 86400,
                "interval": "1d",
                "events": "split",
            },
        )
        return parse_chart(payload)

    async def search(self, text: str) -> list[dict[str, str]]:
        payload = await self._get(
            "/v1/finance/search", {"q": text, "quotesCount": 20, "newsCount": 0}
        )
        return [
            {
                "symbol": item["symbol"],
                "name": item.get("longname") or item.get("shortname") or item["symbol"],
                "exchange": item.get("exchDisp") or item.get("exchange") or "",
                "type": item.get("quoteType", ""),
            }
            for item in payload.get("quotes", [])
            if item.get("symbol") and item.get("quoteType") in ("ETF", "MUTUALFUND", "EQUITY")
        ]
