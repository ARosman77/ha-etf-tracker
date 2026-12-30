"""Websocket API used by the panel and the card."""

from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant, callback

from .const import DOMAIN
from .coordinator import EtfCoordinator, TrackerError


def get_coordinator(hass: HomeAssistant) -> EtfCoordinator:
    for entry in hass.config_entries.async_entries(DOMAIN):
        if entry.state is ConfigEntryState.LOADED:
            return entry.runtime_data
    raise TrackerError("ETF Tracker is not set up")


def _command(name: str, schema: dict, admin: bool = False):
    """Register helper: resolves the coordinator and reports errors."""

    def wrap(func):
        async def handler(hass, connection, msg):
            try:
                result = await func(get_coordinator(hass), msg)
            except TrackerError as err:
                connection.send_error(msg["id"], "tracker_error", str(err))
                return
            connection.send_result(msg["id"], result)

        decorated = websocket_api.async_response(handler)
        if admin:
            decorated = websocket_api.require_admin(decorated)
        full = {vol.Required("type"): f"{DOMAIN}/{name}", **schema}
        return websocket_api.websocket_command(full)(decorated)

    return wrap


@_command("get", {})
async def ws_get(coordinator, msg):
    return coordinator.payload()


@_command("history", {vol.Required("range"): str, vol.Optional("ids"): [str]})
async def ws_history(coordinator, msg):
    return coordinator.history(msg["range"], msg.get("ids"))


@_command("search", {vol.Required("query"): vol.All(str, vol.Length(min=1, max=60))}, True)
async def ws_search(coordinator, msg):
    from .yahoo import YahooError

    try:
        return await coordinator.client.search(msg["query"])
    except YahooError as err:
        raise TrackerError(f"Search failed: {err}") from err


@_command("instrument/add", {vol.Required("symbol"): str, vol.Optional("name"): str}, True)
async def ws_add_instrument(coordinator, msg):
    return await coordinator.async_add_instrument(msg["symbol"], msg.get("name"))


@_command("instrument/update", {
    vol.Required("instrument_id"): str,
    vol.Optional("name"): str,
    vol.Optional("color"): vol.Any(None, str),
    vol.Optional("target_pct"): vol.Any(None, vol.All(vol.Coerce(float), vol.Range(0, 100))),
}, True)
async def ws_update_instrument(coordinator, msg):
    changes = {k: msg[k] for k in ("name", "color", "target_pct") if k in msg}
    await coordinator.async_update_instrument(msg["instrument_id"], changes)


@_command("instrument/remove", {vol.Required("instrument_id"): str}, True)
async def ws_remove_instrument(coordinator, msg):
    await coordinator.async_remove_instrument(msg["instrument_id"])


@_command("transaction/save", {vol.Required("transaction"): dict}, True)
async def ws_save_transaction(coordinator, msg):
    await coordinator.async_save_transaction(msg["transaction"])


@_command("transaction/delete", {vol.Required("transaction_id"): str}, True)
async def ws_delete_transaction(coordinator, msg):
    await coordinator.async_delete_transaction(msg["transaction_id"])


@_command("import", {vol.Required("rows"): vol.All([dict], vol.Length(min=1, max=5000))}, True)
async def ws_import(coordinator, msg):
    return {"imported": await coordinator.async_import(msg["rows"])}


@_command("refresh", {}, True)
async def ws_refresh(coordinator, msg):
    await coordinator.async_force_refresh()


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/subscribe"})
@callback
def ws_subscribe(hass: HomeAssistant, connection, msg: dict[str, Any]) -> None:
    """Notify the client whenever the data changes."""
    try:
        coordinator = get_coordinator(hass)
    except TrackerError as err:
        connection.send_error(msg["id"], "tracker_error", str(err))
        return

    @callback
    def changed() -> None:
        connection.send_message(websocket_api.event_message(msg["id"], {}))

    connection.subscriptions[msg["id"]] = coordinator.async_add_listener(changed)
    connection.send_result(msg["id"])


@callback
def async_register(hass: HomeAssistant) -> None:
    for command in (ws_get, ws_history, ws_search, ws_add_instrument, ws_update_instrument,
                    ws_remove_instrument, ws_save_transaction, ws_delete_transaction,
                    ws_import, ws_refresh, ws_subscribe):
        websocket_api.async_register_command(hass, command)
