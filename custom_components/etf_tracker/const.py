"""Constants for ETF Tracker."""

DOMAIN = "etf_tracker"
VERSION = "1.0.0"

CONF_BASE_CURRENCY = "base_currency"
CONF_UPDATE_MINUTES = "update_minutes"
DEFAULT_UPDATE_MINUTES = 15

PANEL_URL = "etf-tracker"
STATIC_URL = "/etf_tracker_static"

TX_TYPES = ("buy", "sell", "dividend")
CURRENCIES = [
    "EUR", "USD", "GBP", "CHF", "SEK", "NOK", "DKK", "PLN", "CZK", "HUF",
    "RON", "CAD", "AUD", "NZD", "JPY", "HKD", "SGD", "INR", "ZAR", "BRL",
]
