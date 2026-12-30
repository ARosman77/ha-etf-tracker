"""Portfolio math. Pure Python on purpose, so it can be tested without Home Assistant.

Conventions
* Transaction price, fees and dividend amount are in the ETF's quote currency.
* fx_rate (optional) is "1 unit of quote currency = fx_rate units of base".
* Cost basis uses the average cost method.
* Historic closes from the data source are split adjusted, so quantities of
  older transactions are multiplied by all later split ratios.
"""

from __future__ import annotations

from bisect import bisect_right
from datetime import date, timedelta
from typing import Any

EPS = 1e-9


class Series:
    """Date keyed values with "last known value on or before" lookup."""

    def __init__(self, data: dict[str, float] | None = None) -> None:
        self.data = data or {}
        self.dates = sorted(self.data)

    def at(self, day: str, fallback: float | None = None) -> float | None:
        index = bisect_right(self.dates, day)
        if index:
            return self.data[self.dates[index - 1]]
        return fallback

    def before(self, day: str) -> float | None:
        previous = (date.fromisoformat(day) - timedelta(days=1)).isoformat()
        return self.at(previous)


def split_factor(splits: dict[str, float], day: str) -> float:
    factor = 1.0
    for split_day, ratio in splits.items():
        if split_day > day and ratio > 0:
            factor *= ratio
    return factor


class Instrument:
    """One ETF with its market data and transactions."""

    def __init__(
        self,
        meta: dict[str, Any],
        transactions: list[dict[str, Any]],
        prices: dict[str, float],
        splits: dict[str, float],
        fx: Series | None,
    ) -> None:
        self.meta = meta
        self.id = meta["id"]
        self.prices = Series(prices)
        self.fx = fx  # None when quote currency == base currency
        # Same day: buys first so that a same day sell is possible.
        order = {"buy": 0, "dividend": 1, "sell": 2}
        self.transactions = []
        for tx in sorted(transactions, key=lambda t: (t["date"], order[t["type"]])):
            factor = split_factor(splits, tx["date"])
            rate = tx.get("fx_rate") or self.rate(tx["date"])
            self.transactions.append(
                {**tx, "adj_quantity": (tx.get("quantity") or 0) * factor,
                 "adj_price": (tx.get("price") or 0) / factor, "rate": rate}
            )

    @property
    def has_fx(self) -> bool:
        return self.fx is None or bool(self.fx.dates)

    def rate(self, day: str) -> float:
        if self.fx is None:
            return 1.0
        if not self.fx.dates:
            return 1.0  # flagged through has_fx
        return self.fx.at(day, self.fx.data[self.fx.dates[0]])

    def price(self, day: str) -> float:
        value = self.prices.at(day)
        if value is not None:
            return value
        # No market data yet: fall back to the last traded price.
        for tx in reversed(self.transactions):
            if tx["date"] <= day and tx["type"] != "dividend":
                return tx["adj_price"]
        return 0.0


class Position:
    """Running state of one instrument, amounts in base currency."""

    def __init__(self) -> None:
        self.quantity = 0.0
        self.cost = 0.0
        self.realized = 0.0
        self.dividends = 0.0
        self.fees = 0.0
        self.bought = 0.0  # all money ever put in

    def apply(self, tx: dict[str, Any]) -> tuple[float, float]:
        """Apply a transaction, return (money in, money out)."""
        rate = tx["rate"]
        fees = (tx.get("fees") or 0) * rate
        self.fees += fees
        if tx["type"] == "dividend":
            amount = (tx.get("amount") or 0) * rate - fees
            self.dividends += amount
            return 0.0, amount
        quantity = tx["adj_quantity"]
        gross = quantity * tx["adj_price"] * rate
        if tx["type"] == "buy":
            self.quantity += quantity
            self.cost += gross + fees
            self.bought += gross + fees
            return gross + fees, 0.0
        if quantity > self.quantity + 1e-6:
            raise ValueError(
                f"Sell of {tx['quantity']} on {tx['date']} exceeds the shares held"
            )
        average = self.cost / self.quantity if self.quantity else 0.0
        proceeds = gross - fees
        self.realized += proceeds - average * quantity
        self.cost -= average * quantity
        self.quantity -= quantity
        if self.quantity < 1e-6:
            self.quantity = self.cost = 0.0
        return 0.0, proceeds


def validate(instrument: Instrument) -> None:
    position = Position()
    for tx in instrument.transactions:
        position.apply(tx)


def xirr(flows: list[tuple[str, float]]) -> float | None:
    """Annualised money weighted return. Negative flows are money put in."""
    if len(flows) < 2:
        return None
    start = date.fromisoformat(min(day for day, _ in flows))
    end = date.fromisoformat(max(day for day, _ in flows))
    if (end - start).days < 30:  # annualising a few days is meaningless
        return None
    points = [((date.fromisoformat(d) - start).days / 365.0, v) for d, v in flows]

    def npv(rate: float) -> float:
        return sum(value / (1 + rate) ** years for years, value in points)

    low, high = -0.99, 10.0
    if npv(low) * npv(high) > 0:
        return None
    for _ in range(100):
        mid = (low + high) / 2
        if npv(low) * npv(mid) <= 0:
            high = mid
        else:
            low = mid
    return (low + high) / 2


def pct(part: float, whole: float) -> float | None:
    return part / whole * 100 if abs(whole) > EPS else None


def snapshot(instruments: list[Instrument], today: str) -> dict[str, Any]:
    """Current holdings and totals."""
    holdings = []
    flows: list[tuple[str, float]] = []
    for item in instruments:
        position = Position()
        previous_quantity = 0.0
        today_in = today_out = 0.0
        own_flows: list[tuple[str, float]] = []
        price_day = item.prices.dates[-1] if item.prices.dates else today
        for tx in item.transactions:
            if tx["date"] > today:
                continue
            money_in, money_out = position.apply(tx)
            own_flows.append((tx["date"], money_out - money_in))
            # Flows since the latest trading day belong to "today's change".
            if tx["date"] >= price_day:
                today_in += money_in
                today_out += money_out
            else:
                previous_quantity = position.quantity

        price = item.price(today)
        previous = item.prices.before(price_day) or price
        rate = item.rate(today)
        previous_rate = item.fx.before(price_day) if item.fx else 1.0
        previous_rate = previous_rate or rate
        value = position.quantity * price * rate
        previous_value = previous_quantity * previous * previous_rate
        day_change = value + today_out - previous_value - today_in
        unrealized = value - position.cost
        total_return = unrealized + position.realized + position.dividends
        if value > EPS:
            own_flows.append((today, value))
        flows.extend(own_flows)
        irr = xirr(own_flows)
        holdings.append(
            {
                **item.meta,
                "quantity": position.quantity,
                "price": price if item.prices.dates else None,
                "price_date": item.prices.dates[-1] if item.prices.dates else None,
                "price_change_pct": pct(price - previous, previous),
                "avg_price": position.cost / position.quantity if position.quantity else None,
                "value": value,
                "cost": position.cost,
                "unrealized": unrealized,
                "unrealized_pct": pct(unrealized, position.cost),
                "realized": position.realized,
                "dividends": position.dividends,
                "fees": position.fees,
                "bought": position.bought,
                "total_return": total_return,
                "total_return_pct": pct(total_return, position.bought),
                "day_change": day_change,
                "day_change_pct": pct(day_change, previous_value + today_in),
                "xirr_pct": irr * 100 if irr is not None else None,
                "fx_missing": not item.has_fx,
                "previous_value": previous_value + today_in,
            }
        )

    keys = ("value", "cost", "unrealized", "realized", "dividends", "fees",
            "bought", "total_return", "day_change", "previous_value")
    totals: dict[str, Any] = {key: sum(h[key] for h in holdings) for key in keys}
    for holding in holdings:
        holding["weight_pct"] = pct(holding["value"], totals["value"]) or 0.0
        del holding["previous_value"]
    totals["unrealized_pct"] = pct(totals["unrealized"], totals["cost"])
    totals["total_return_pct"] = pct(totals["total_return"], totals["bought"])
    totals["day_change_pct"] = pct(totals["day_change"], totals.pop("previous_value"))
    irr = xirr(flows)
    totals["xirr_pct"] = irr * 100 if irr is not None else None
    return {"totals": totals, "holdings": holdings}


def history(
    instruments: list[Instrument], start: str, today: str, max_points: int = 750
) -> dict[str, Any]:
    """Daily history from start to today.

    "twr" is the time weighted return in percent since start: deposits and
    withdrawals do not count as performance.
    """
    days = {today}
    for item in instruments:
        days.update(d for d in item.prices.dates if start <= d <= today)
        days.update(t["date"] for t in item.transactions if start <= t["date"] <= today)
    ordered = sorted(days)

    positions = [Position() for _ in instruments]
    cursors = [0] * len(instruments)
    # Replay everything before the window.
    previous_value = 0.0
    day_before = (date.fromisoformat(start) - timedelta(days=1)).isoformat()
    for i, item in enumerate(instruments):
        while cursors[i] < len(item.transactions) and item.transactions[cursors[i]]["date"] < start:
            positions[i].apply(item.transactions[cursors[i]])
            cursors[i] += 1
        previous_value += positions[i].quantity * item.price(day_before) * item.rate(day_before)

    total = {"value": [], "invested": [], "gain": [], "twr": []}
    per = {item.id: {"value": [], "price": [], "gain": []} for item in instruments}
    index = 1.0
    for day in ordered:
        money_in = money_out = value_sum = cost_sum = gain_sum = held_before = 0.0
        for i, item in enumerate(instruments):
            position = positions[i]
            # Yesterday's shares at today's price: the pure market movement.
            held_before += position.quantity * item.price(day) * item.rate(day)
            while cursors[i] < len(item.transactions) and item.transactions[cursors[i]]["date"] <= day:
                added, removed = position.apply(item.transactions[cursors[i]])
                money_in += added
                money_out += removed
                cursors[i] += 1
            price = item.price(day)
            value = position.quantity * price * item.rate(day)
            gain = value - position.cost + position.realized + position.dividends
            value_sum += value
            cost_sum += position.cost
            gain_sum += gain
            row = per[item.id]
            row["value"].append(round(value, 2))
            row["gain"].append(round(gain, 2))
            row["price"].append(item.prices.at(day))
        # 1) market movement of what was held, 2) effect of today's trades
        # (execution price, fees, dividends). Deposits are not performance.
        if previous_value > EPS:
            index *= held_before / previous_value
        if held_before + money_in > EPS:
            index *= (value_sum + money_out) / (held_before + money_in)
        previous_value = value_sum
        total["value"].append(round(value_sum, 2))
        total["invested"].append(round(cost_sum, 2))
        total["gain"].append(round(gain_sum, 2))
        total["twr"].append(round((index - 1) * 100, 4))

    return _thin({"dates": ordered, "total": total, "instruments": per}, max_points)


def _thin(result: dict[str, Any], max_points: int) -> dict[str, Any]:
    size = len(result["dates"])
    if size <= max_points:
        return result
    step = -(-size // max_points)
    keep = sorted(set(range(0, size, step)) | {size - 1})
    # Month ends are kept so that monthly returns stay exact.
    dates = result["dates"]
    keep = sorted(set(keep) | {i for i in range(size - 1) if dates[i][:7] != dates[i + 1][:7]})

    def pick(values: list) -> list:
        return [values[i] for i in keep]

    return {
        "dates": pick(dates),
        "total": {k: pick(v) for k, v in result["total"].items()},
        "instruments": {
            key: {k: pick(v) for k, v in row.items()}
            for key, row in result["instruments"].items()
        },
    }
