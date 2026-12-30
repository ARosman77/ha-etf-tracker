"""Config and options flow."""

from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.config_entries import (ConfigEntry, ConfigFlow, ConfigFlowResult,
                                          OptionsFlowWithReload)
from homeassistant.core import callback

from .const import (CONF_BASE_CURRENCY, CONF_UPDATE_MINUTES, CURRENCIES,
                    DEFAULT_UPDATE_MINUTES, DOMAIN)


class EtfTrackerConfigFlow(ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            return self.async_create_entry(title="ETF Tracker", data=user_input)
        default = self.hass.config.currency
        if default not in CURRENCIES:
            default = "EUR"
        return self.async_show_form(
            step_id="user",
            data_schema=vol.Schema(
                {vol.Required(CONF_BASE_CURRENCY, default=default): vol.In(CURRENCIES)}
            ),
        )

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> EtfTrackerOptionsFlow:
        return EtfTrackerOptionsFlow()


class EtfTrackerOptionsFlow(OptionsFlowWithReload):
    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            return self.async_create_entry(data=user_input)
        current = self.config_entry.options.get(CONF_UPDATE_MINUTES, DEFAULT_UPDATE_MINUTES)
        return self.async_show_form(
            step_id="init",
            data_schema=vol.Schema({
                vol.Required(CONF_UPDATE_MINUTES, default=current):
                    vol.All(vol.Coerce(int), vol.Range(min=5, max=1440))
            }),
        )
