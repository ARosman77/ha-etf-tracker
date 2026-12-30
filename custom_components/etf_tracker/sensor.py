"""Sensors for the portfolio and each ETF."""

from __future__ import annotations

from typing import Any

from homeassistant.components.sensor import (SensorDeviceClass, SensorEntity,
                                             SensorStateClass)
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import PERCENTAGE
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import DOMAIN
from .coordinator import EtfCoordinator

# key: (name, kind)
PORTFOLIO = {
    "value": ("Value", "money"),
    "cost": ("Invested", "money"),
    "unrealized": ("Unrealized gain", "money"),
    "unrealized_pct": ("Unrealized gain percent", "percent"),
    "total_return": ("Total return", "money"),
    "total_return_pct": ("Total return percent", "percent"),
    "day_change": ("Day change", "money"),
    "day_change_pct": ("Day change percent", "percent"),
    "dividends": ("Dividends", "money"),
    "xirr_pct": ("Annual return (XIRR)", "percent"),
}
PER_ETF = {
    "price": ("Price", "price"),
    "value": ("Value", "money"),
    "quantity": ("Shares", "quantity"),
    "unrealized": ("Unrealized gain", "money"),
    "unrealized_pct": ("Unrealized gain percent", "percent"),
    "day_change_pct": ("Day change percent", "percent"),
    "weight_pct": ("Portfolio weight", "percent"),
}


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddConfigEntryEntitiesCallback
) -> None:
    coordinator: EtfCoordinator = entry.runtime_data
    async_add_entities(EtfSensor(coordinator, None, key) for key in PORTFOLIO)
    known: set[str] = set()

    @callback
    def sync() -> None:
        current = {i["id"] for i in coordinator.instruments}
        registry = dr.async_get(hass)
        # Remove devices of deleted ETFs (also ones deleted while unloaded).
        for device in dr.async_entries_for_config_entry(registry, entry.entry_id):
            ids = {value for domain, value in device.identifiers if domain == DOMAIN}
            if ids and not ids & (current | {entry.entry_id}):
                registry.async_remove_device(device.id)
        new = current - known
        known.clear()
        known.update(current)
        async_add_entities(EtfSensor(coordinator, i, key) for i in new for key in PER_ETF)

    sync()
    entry.async_on_unload(coordinator.async_add_listener(sync))


class EtfSensor(CoordinatorEntity[EtfCoordinator], SensorEntity):
    _attr_has_entity_name = True

    def __init__(self, coordinator: EtfCoordinator, instrument_id: str | None, key: str) -> None:
        super().__init__(coordinator)
        self._instrument_id = instrument_id
        self._key = key
        name, kind = (PER_ETF if instrument_id else PORTFOLIO)[key]
        self._kind = kind
        self._attr_name = name
        owner = instrument_id or coordinator.config_entry.entry_id
        self._attr_unique_id = f"{owner}_{key}"
        if instrument_id:
            meta = coordinator.find_instrument(instrument_id)
            device_name = f"ETF {meta['symbol']}"
        else:
            device_name = "ETF Portfolio"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, owner)}, name=device_name,
            entry_type=DeviceEntryType.SERVICE,
        )
        if kind == "money":
            self._attr_device_class = SensorDeviceClass.MONETARY
            self._attr_state_class = SensorStateClass.TOTAL
            self._attr_suggested_display_precision = 2
        else:
            self._attr_state_class = SensorStateClass.MEASUREMENT
            self._attr_suggested_display_precision = 4 if kind == "quantity" else 2
        if kind == "percent":
            self._attr_native_unit_of_measurement = PERCENTAGE

    def _row(self) -> dict[str, Any] | None:
        data = self.coordinator.data
        if self._instrument_id is None:
            return data["totals"]
        return next((h for h in data["holdings"] if h["id"] == self._instrument_id), None)

    @property
    def native_unit_of_measurement(self) -> str | None:
        if self._kind == "money":
            return self.coordinator.base
        if self._kind == "price":
            row = self._row()
            return row["currency"] if row else None
        return PERCENTAGE if self._kind == "percent" else None

    @property
    def native_value(self) -> float | None:
        row = self._row()
        value = row.get(self._key) if row else None
        return None if value is None else round(value, 6)

    @property
    def available(self) -> bool:
        row = self._row()
        if self._instrument_id is None:
            # Totals would be wrong while an exchange rate is missing.
            if any(h["fx_missing"] for h in self.coordinator.data["holdings"]):
                return False
        return super().available and row is not None and not row.get("fx_missing")

    @property
    def extra_state_attributes(self) -> dict[str, Any] | None:
        row = self._row()
        if not row or self._key != "price":
            return None
        return {"symbol": row["symbol"], "etf_name": row["name"], "price_date": row["price_date"]}
