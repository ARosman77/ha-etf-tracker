"""Data handling: storage, market data and all portfolio changes."""

from __future__ import annotations

import asyncio
import copy
import logging
import re
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.storage import Store
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator
from homeassistant.util import dt as dt_util

from . import portfolio
from .const import (CONF_BASE_CURRENCY, CONF_UPDATE_MINUTES,
                    DEFAULT_UPDATE_MINUTES, DOMAIN, TX_TYPES)
from .yahoo import YahooClient, YahooError

_LOGGER = logging.getLogger(__name__)
RANGES = {"1M": 31, "3M": 92, "6M": 183, "1Y": 366, "3Y": 1096, "5Y": 1827}
DEFAULT_HISTORY_DAYS = 1827
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")


class TrackerError(HomeAssistantError):
    """A request that cannot be fulfilled; the message is shown to the user."""


class EtfCoordinator(DataUpdateCoordinator[dict[str, Any]]):
    def __init__(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        minutes = entry.options.get(CONF_UPDATE_MINUTES, DEFAULT_UPDATE_MINUTES)
        super().__init__(
            hass, _LOGGER, config_entry=entry, name=DOMAIN,
            update_interval=timedelta(minutes=minutes),
        )
        self.base: str = entry.data[CONF_BASE_CURRENCY]
        self.client = YahooClient(async_get_clientsession(hass))
        self._store: Store = Store(hass, 1, f"{DOMAIN}.portfolio", atomic_writes=True)
        self._cache_store: Store = Store(hass, 1, f"{DOMAIN}.market", atomic_writes=True)
        self.instruments: list[dict[str, Any]] = []
        self.transactions: list[dict[str, Any]] = []
        self.market: dict[str, dict[str, Any]] = {}
        self.errors: dict[str, str] = {}
        self._lock = asyncio.Lock()

    async def async_load(self) -> None:
        data = await self._store.async_load() or {}
        self.instruments = data.get("instruments", [])
        self.transactions = data.get("transactions", [])
        if data.get("base_currency", self.base) != self.base:
            _LOGGER.warning("Base currency changed: stored exchange rates were cleared")
            for tx in self.transactions:
                tx["fx_rate"] = None
            await self._save()
        self.market = await self._cache_store.async_load() or {}

    async def _save(self) -> None:
        await self._store.async_save(
            {"base_currency": self.base, "instruments": self.instruments,
             "transactions": self.transactions}
        )

    # ---------------------------------------------------------------- market data

    def _today(self) -> str:
        return dt_util.now().date().isoformat()

    def _start_date(self) -> date:
        start = dt_util.now().date() - timedelta(days=DEFAULT_HISTORY_DAYS)
        if self.transactions:
            first = date.fromisoformat(min(t["date"] for t in self.transactions))
            start = min(start, first - timedelta(days=10))
        return start

    def _fx_symbol(self, currency: str) -> str:
        return f"{currency}{self.base}=X"

    async def _fetch(self, symbol: str, force: bool) -> None:
        cached = self.market.get(symbol)
        start, today = self._start_date(), self._today()
        full = (force or not cached or cached.get("full_on") != today
                or cached.get("start", "9999") > start.isoformat())
        since = start if full else dt_util.now().date() - timedelta(days=10)
        try:
            result = await self.client.chart(
                symbol, datetime(since.year, since.month, since.day, tzinfo=timezone.utc)
            )
            # A new split re-adjusts the whole history.
            if not full and set(result["splits"]) - set(cached["splits"]):
                await self._fetch(symbol, True)
                return
        except YahooError as err:
            self.errors[symbol] = str(err)
            _LOGGER.warning("Could not update %s: %s", symbol, err)
            return
        self.errors.pop(symbol, None)
        if full:
            self.market[symbol] = {**result, "full_on": today, "start": start.isoformat()}
        else:
            cached["closes"].update(result["closes"])

    async def _refresh_market(self, force: bool = False) -> None:
        symbols = {i["symbol"] for i in self.instruments}
        symbols |= {self._fx_symbol(i["currency"]) for i in self.instruments
                    if i["currency"] != self.base}
        await asyncio.gather(*(self._fetch(s, force) for s in symbols))
        for stale in set(self.market) - symbols:
            del self.market[stale]
        for stale in set(self.errors) - symbols:
            del self.errors[stale]
        self._cache_store.async_delay_save(lambda: self.market, 30)

    async def _async_update_data(self) -> dict[str, Any]:
        async with self._lock:
            await self._refresh_market()
            return self._compute()

    async def async_force_refresh(self) -> None:
        async with self._lock:
            await self._refresh_market(force=True)
            self.async_set_updated_data(self._compute())

    # ---------------------------------------------------------------- calculation

    def _build(self, instruments: list[dict], transactions: list[dict]) -> list[portfolio.Instrument]:
        result = []
        for meta in instruments:
            data = self.market.get(meta["symbol"], {})
            fx = None
            if meta["currency"] != self.base:
                rates = self.market.get(self._fx_symbol(meta["currency"]), {})
                fx = portfolio.Series(rates.get("closes", {}))
            result.append(portfolio.Instrument(
                meta, [t for t in transactions if t["instrument_id"] == meta["id"]],
                data.get("closes", {}), data.get("splits", {}), fx,
            ))
        return result

    def _compute(self) -> dict[str, Any]:
        data = portfolio.snapshot(
            self._build(self.instruments, self.transactions), self._today()
        )
        data["base_currency"] = self.base
        data["errors"] = dict(self.errors)
        data["updated"] = dt_util.now().isoformat()
        return data

    def payload(self) -> dict[str, Any]:
        return {**(self.data or self._compute()), "transactions": self.transactions}

    def history(self, range_key: str, ids: list[str] | None = None) -> dict[str, Any]:
        today = dt_util.now().date()
        if range_key in RANGES:
            start = today - timedelta(days=RANGES[range_key])
        elif range_key == "YTD":
            start = date(today.year - 1, 12, 31)
        elif self.transactions:
            start = date.fromisoformat(min(t["date"] for t in self.transactions))
        else:
            start = self._start_date()
        selected = [i for i in self.instruments if not ids or i["id"] in ids]
        return portfolio.history(
            self._build(selected, self.transactions), start.isoformat(), today.isoformat()
        )

    # ---------------------------------------------------------------- changes

    def find_instrument(self, key: str) -> dict[str, Any]:
        for item in self.instruments:
            if key == item["id"] or key.upper() == item["symbol"]:
                return item
        raise TrackerError(f"Unknown ETF: {key}")

    async def _new_instrument(self, symbol: str, name: str | None, taken: list[dict]) -> dict:
        symbol = symbol.strip().upper()
        if not symbol:
            raise TrackerError("Symbol is missing")
        if any(i["symbol"] == symbol for i in taken):
            raise TrackerError(f"{symbol} is already in your list")
        try:
            result = await self.client.chart(
                symbol, datetime.now(timezone.utc) - timedelta(days=10)
            )
        except YahooError as err:
            raise TrackerError(f"Could not load {symbol}: {err}") from err
        used = {i["slot"] for i in taken}
        slot = next((n for n in range(len(taken) + 1) if n not in used), len(taken))
        return {
            "id": uuid.uuid4().hex[:10], "symbol": symbol,
            "name": (name or "").strip() or result["name"] or symbol,
            "currency": result["currency"], "slot": slot, "color": None,
            "target_pct": None,
        }

    async def _commit(self) -> None:
        await self._save()
        await self._refresh_market()
        self.async_set_updated_data(self._compute())

    async def async_add_instrument(self, symbol: str, name: str | None = None) -> dict:
        async with self._lock:
            item = await self._new_instrument(symbol, name, self.instruments)
            self.instruments.append(item)
            await self._commit()
            return item

    async def async_update_instrument(self, key: str, changes: dict[str, Any]) -> None:
        async with self._lock:
            item = self.find_instrument(key)
            if (color := changes.get("color")) and not COLOR_RE.match(color):
                raise TrackerError("Color must look like #1a2b3c")
            if "name" in changes and changes["name"].strip():
                item["name"] = changes["name"].strip()
            if "color" in changes:
                item["color"] = changes["color"] or None
            if "target_pct" in changes:
                item["target_pct"] = changes["target_pct"]
            await self._commit()

    async def async_remove_instrument(self, key: str) -> None:
        async with self._lock:
            item = self.find_instrument(key)
            self.instruments.remove(item)
            self.transactions = [t for t in self.transactions if t["instrument_id"] != item["id"]]
            await self._commit()

    def _clean(self, raw: dict[str, Any], instrument_id: str) -> dict[str, Any]:
        kind = str(raw.get("type", "")).strip().lower()
        if kind not in TX_TYPES:
            raise TrackerError(f"Type must be one of: {', '.join(TX_TYPES)}")
        try:
            day = date.fromisoformat(str(raw.get("date", "")).strip())
        except ValueError as err:
            raise TrackerError("Date must be YYYY-MM-DD") from err
        if day > dt_util.now().date():
            raise TrackerError("Date cannot be in the future")
        if day.year < 1970:
            raise TrackerError("Date must be 1970 or later")

        def number(key: str) -> float:
            value = raw.get(key)
            if value in (None, ""):
                return 0.0
            try:
                result = float(value)
            except (TypeError, ValueError) as err:
                raise TrackerError(f"{key} is not a number: {value}") from err
            if not 0 <= result < 1e12:  # also rejects nan and inf
                raise TrackerError(f"{key} is out of range")
            return result

        tx = {
            "id": raw.get("id") or uuid.uuid4().hex[:12],
            "instrument_id": instrument_id, "type": kind, "date": day.isoformat(),
            "quantity": number("quantity"), "price": number("price"),
            "fees": number("fees"), "amount": number("amount"),
            "fx_rate": number("fx_rate") or None,
            "note": str(raw.get("note") or "")[:200],
        }
        if kind == "dividend" and tx["amount"] <= 0:
            raise TrackerError("A dividend needs an amount above zero")
        if kind != "dividend" and (tx["quantity"] <= 0 or tx["price"] <= 0):
            raise TrackerError("Quantity and price must be above zero")
        return tx

    def _check(self, instruments: list[dict], transactions: list[dict]) -> None:
        for item in self._build(instruments, transactions):
            try:
                portfolio.validate(item)
            except ValueError as err:
                raise TrackerError(f"{item.meta['symbol']}: {err}") from err

    async def async_save_transaction(self, raw: dict[str, Any]) -> None:
        """Add a transaction, or replace the one with the same id."""
        async with self._lock:
            item = self.find_instrument(str(raw.get("instrument_id") or raw.get("symbol", "")))
            tx = self._clean(raw, item["id"])
            others = [t for t in self.transactions if t["id"] != tx["id"]]
            if raw.get("id") and len(others) == len(self.transactions):
                raise TrackerError("That transaction no longer exists")
            updated = [*others, tx]
            self._check(self.instruments, updated)
            self.transactions = updated
            await self._commit()

    async def async_delete_transaction(self, tx_id: str) -> None:
        async with self._lock:
            updated = [t for t in self.transactions if t["id"] != tx_id]
            self._check(self.instruments, updated)
            self.transactions = updated
            await self._commit()

    async def async_import(self, rows: list[dict[str, Any]]) -> int:
        """Import transactions. Either every row is accepted or none."""
        async with self._lock:
            instruments = copy.copy(self.instruments)
            transactions = copy.copy(self.transactions)
            for number, row in enumerate(rows, start=2):
                symbol = str(row.get("symbol", "")).strip().upper()
                try:
                    item = next((i for i in instruments if i["symbol"] == symbol), None)
                    if item is None:
                        item = await self._new_instrument(symbol, None, instruments)
                        instruments.append(item)
                    transactions.append(self._clean({**row, "id": None}, item["id"]))
                except TrackerError as err:
                    raise TrackerError(f"Line {number}: {err}") from err
            previous = self.instruments
            self.instruments = instruments
            try:
                # Splits and exchange rates are needed before validating.
                await self._refresh_market()
                self._check(instruments, transactions)
            except TrackerError:
                self.instruments = previous
                raise
            self.transactions = transactions
            await self._commit()
            return len(rows)
