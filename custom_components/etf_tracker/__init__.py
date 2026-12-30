"""ETF Tracker: follow your ETF wealth in Home Assistant."""

from __future__ import annotations

from pathlib import Path

import voluptuous as vol

from homeassistant.components import frontend, panel_custom
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, ServiceCall
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.typing import ConfigType

from . import websocket
from .const import DOMAIN, PANEL_URL, STATIC_URL, VERSION
from .coordinator import EtfCoordinator

PLATFORMS = [Platform.SENSOR]
CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)
MODULE_URL = f"{STATIC_URL}/etf-tracker.js?v={VERSION}"

ADD_SCHEMA = vol.Schema({
    vol.Required("symbol"): cv.string,
    vol.Required("type"): vol.In(["buy", "sell", "dividend"]),
    vol.Optional("date"): cv.date,
    vol.Optional("quantity"): vol.Coerce(float),
    vol.Optional("price"): vol.Coerce(float),
    vol.Optional("fees"): vol.Coerce(float),
    vol.Optional("amount"): vol.Coerce(float),
    vol.Optional("fx_rate"): vol.Coerce(float),
    vol.Optional("note"): cv.string,
})


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    websocket.async_register(hass)
    await hass.http.async_register_static_paths(
        [StaticPathConfig(STATIC_URL, str(Path(__file__).parent / "frontend"), False)]
    )
    async def add_transaction(call: ServiceCall) -> None:
        data = dict(call.data)
        data["date"] = str(data.get("date") or websocket.get_coordinator(hass)._today())
        await websocket.get_coordinator(hass).async_save_transaction(data)

    async def refresh(call: ServiceCall) -> None:
        await websocket.get_coordinator(hass).async_force_refresh()

    hass.services.async_register(DOMAIN, "add_transaction", add_transaction, ADD_SCHEMA)
    hass.services.async_register(DOMAIN, "refresh", refresh)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    coordinator = EtfCoordinator(hass, entry)
    await coordinator.async_load()
    await coordinator.async_config_entry_first_refresh()
    entry.runtime_data = coordinator
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    # Makes the Lovelace card available on all dashboards.
    frontend.add_extra_js_url(hass, MODULE_URL)
    await panel_custom.async_register_panel(
        hass,
        frontend_url_path=PANEL_URL,
        webcomponent_name="etf-tracker-panel",
        module_url=MODULE_URL,
        sidebar_title="ETF Tracker",
        sidebar_icon="mdi:chart-areaspline",
        require_admin=False,
    )
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    if not await hass.config_entries.async_unload_platforms(entry, PLATFORMS):
        return False
    frontend.async_remove_panel(hass, PANEL_URL)
    frontend.remove_extra_js_url(hass, MODULE_URL)
    return True
