"""Run with: python -m pytest tests  (no Home Assistant needed)."""

import importlib.util
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location(
    "portfolio", Path(__file__).parent.parent / "custom_components/etf_tracker/portfolio.py"
)
pf = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pf)


def tx(kind, day, quantity=0, price=0, **extra):
    return {"id": f"{kind}{day}", "type": kind, "date": day,
            "quantity": quantity, "price": price, **extra}


def etf(transactions, prices, splits=None, fx=None):
    return pf.Instrument({"id": "a", "symbol": "A"}, transactions, prices,
                         splits or {}, pf.Series(fx) if fx else None)


def test_average_cost_sell_and_dividend():
    item = etf(
        [tx("buy", "2026-01-02", 10, 100, fees=5), tx("buy", "2026-02-02", 10, 200, fees=5),
         tx("sell", "2026-03-02", 5, 300, fees=5), tx("dividend", "2026-03-03", amount=20)],
        {"2026-01-02": 100, "2026-03-03": 300, "2026-03-04": 310},
    )
    h = pf.snapshot([item], "2026-03-04")["holdings"][0]
    assert h["quantity"] == 15
    assert h["cost"] == pytest.approx(3010 * 0.75)
    assert h["realized"] == pytest.approx(1495 - 3010 * 0.25)
    assert h["dividends"] == 20
    assert h["value"] == 15 * 310
    assert h["day_change"] == pytest.approx(150)
    assert h["total_return"] == pytest.approx(h["value"] - h["cost"] + h["realized"] + 20)


def test_split_adjusts_earlier_transactions():
    item = etf([tx("buy", "2026-01-02", 1, 400)], {"2026-01-02": 100, "2026-02-02": 100},
               splits={"2026-02-01": 4.0})
    h = pf.snapshot([item], "2026-02-02")["holdings"][0]
    assert (h["quantity"], h["value"], h["unrealized"]) == (4, 400, 0)


def test_oversell_rejected():
    with pytest.raises(ValueError):
        pf.validate(etf([tx("buy", "2026-01-02", 1, 10), tx("sell", "2026-01-03", 2, 10)], {}))


def test_fx_historic_and_override():
    fx = {"2026-01-02": 0.5, "2026-02-02": 1.0}
    prices = {"2026-01-02": 100, "2026-02-02": 100}
    auto = pf.snapshot([etf([tx("buy", "2026-01-02", 1, 100)], prices, fx=fx)], "2026-02-02")
    assert auto["totals"]["cost"] == 50 and auto["totals"]["value"] == 100
    own = pf.snapshot([etf([tx("buy", "2026-01-02", 1, 100, fx_rate=0.8)], prices, fx=fx)], "2026-02-02")
    assert own["totals"]["cost"] == 80


def test_time_weighted_return_ignores_deposits():
    item = etf([tx("buy", "2026-01-01", 1, 100), tx("buy", "2026-01-02", 100, 110)],
               {"2026-01-01": 100, "2026-01-02": 110, "2026-01-03": 121})
    result = pf.history([item], "2026-01-01", "2026-01-03")
    assert result["total"]["twr"] == pytest.approx([0, 10, 21])
    # A window starting later is rebased to that window.
    later = pf.history([item], "2026-01-03", "2026-01-03")
    assert later["total"]["twr"] == pytest.approx([10])


def test_xirr():
    assert pf.xirr([("2025-01-01", -100), ("2026-01-01", 110)]) == pytest.approx(0.10, abs=1e-6)


def test_thinning_keeps_month_ends_and_last_day():
    from datetime import date, timedelta
    prices = {(date(2023, 1, 1) + timedelta(days=i)).isoformat(): 1.0 for i in range(1200)}
    result = pf.history([etf([], prices)], "2023-01-01", max(prices), max_points=200)
    assert len(result["dates"]) < 260
    assert "2023-01-31" in result["dates"] and result["dates"][-1] == max(prices)


def test_fees_and_full_sale_in_return():
    item = etf([tx("buy", "2026-01-01", 1, 100, fees=1), tx("sell", "2026-01-02", 1, 110)],
               {"2026-01-01": 100, "2026-01-02": 110})
    twr = pf.history([item], "2026-01-01", "2026-01-03")["total"]["twr"]
    assert twr[1] == pytest.approx((100 / 101 * 1.1 - 1) * 100, abs=1e-3)
    assert twr[-1] == twr[1]


def test_yahoo_parsing_of_pence_and_splits():
    path = Path(__file__).parent.parent / "custom_components/etf_tracker/yahoo.py"
    yspec = importlib.util.spec_from_file_location("yahoo", path)
    yahoo = importlib.util.module_from_spec(yspec)
    pytest.importorskip("aiohttp")
    yspec.loader.exec_module(yahoo)
    day = 1767355200  # 2026-01-02 12:00 UTC
    result = yahoo.parse_chart({"chart": {"result": [{
        "meta": {"currency": "GBp", "symbol": "X.L"},
        "timestamp": [day, day + 86400],
        "indicators": {"quote": [{"close": [6500, None]}]},
        "events": {"splits": {"a": {"date": day, "numerator": 4, "denominator": 1}}},
    }]}})
    assert result["currency"] == "GBP"
    assert result["closes"] == {"2026-01-02": 65.0}
    assert result["splits"] == {"2026-01-02": 4.0}
