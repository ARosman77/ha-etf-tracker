# ETF Tracker for Home Assistant

Track your ETF portfolio: prices from Yahoo Finance, buys / sells / dividends, a sidebar app with charts, a dashboard card and sensors. Tested with Home Assistant 2026.12.4.
Not financial advice.

![Overview with demo data](docs/overview.png)
*Screenshot with simulated demo data.*

## Install

Requires Home Assistant 2026.12 or newer.

### Marketplace (recommended)
[![Open this repository in Home Assistant.](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=ARosman77&repository=ha-etf-tracker&category=integration)

Or by hand:
1. Open **Settings > Marketplace** and connect your GitHub account if asked.
2. Add `https://github.com/ARosman77/ha-etf-tracker` as a custom repository (type: integration).
3. Download **ETF Tracker** and restart Home Assistant.

Then add the integration:

[![Add the ETF Tracker integration.](https://my.home-assistant.io/badges/config_flow_start.svg)](https://my.home-assistant.io/redirect/config_flow_start/?domain=etf_tracker)

(or **Settings > Devices & services > Add integration > ETF Tracker**), choose your base currency
and open **ETF Tracker** in the sidebar. Hard-refresh the browser once if the card is not listed.

### Manual
Copy `custom_components/etf_tracker` into `<config>/custom_components/` and restart.

## Use
* **My ETFs > Add ETF**: search by name, ticker or ISIN. Choose the listing on your exchange
  (e.g. `VWCE.DE` = Xetra, `.L` = London, `.AS` = Amsterdam, `.MI` = Milan).
* **Buy / sell**: enter shares, price and fees as on your broker statement, in the ETF's currency.
  The exchange rate is filled in from history; enter your broker's rate for exact numbers
  (meaning: 1 unit of ETF currency = x units of your base currency).
* **Charts**: value vs. invested, allocation (with target weights), time-weighted performance,
  profit/loss, monthly returns, value by ETF, ETF comparison, price with your trades, drawdown.
* **Customize**: pick and order overview charts, choose ETFs, chart height, area fill.
  ETF colors are under *Edit*.

### CSV import
```csv
date,type,symbol,quantity,price,fees,amount,fx_rate,note
2025-03-03,buy,VWCE.DE,10,128.40,1,,,savings plan
2025-09-15,dividend,VUSA.L,,,,12.30,,
```

### Dashboard card
Add card > "ETF Tracker chart", or YAML:
```yaml
type: custom:etf-tracker-card
chart: value        # value, allocation, performance, gain, monthly, stacked, compare, price, drawdown
range: 1Y           # 1M 3M 6M YTD 1Y 3Y 5Y ALL
symbols: VWCE.DE, SXR8.DE   # optional
height: 240
hide_values: false
```

### Sensors, automations
Portfolio and per-ETF sensors (value, invested, gains, day change, XIRR, price, weight ...).
Actions: `etf_tracker.add_transaction` and `etf_tracker.refresh`.

## Good to know
* Yahoo Finance is an unofficial, free source. It can be delayed, rate limited or change without notice.
  If it fails, the last known prices stay and a warning is shown. It is isolated in `yahoo.py`.
* Every Home Assistant user can see the panel and sensors; only administrators can edit in the panel.
  "Hide amounts" is only a screen privacy toggle, not access control.
* Cost basis uses the **average cost** method. This is not a tax report (no FIFO, no tax rules).
* Splits are applied automatically. Dividends are only counted when you enter them.
* Data lives in `.storage/etf_tracker.portfolio` and is part of Home Assistant backups.

## Tests
`pip install pytest aiohttp && python -m pytest tests`

## Releasing a new version
Raise `version` in `manifest.json` (and `VERSION` in `const.py`) and push to `main`.
The release workflow creates the matching GitHub release, which Home Assistant then offers as an update.

## License
MIT
