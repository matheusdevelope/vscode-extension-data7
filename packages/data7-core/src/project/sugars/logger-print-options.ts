import type { Data7Configuration } from "../../infra/configuration-types";
import { SugarEngine } from "./engine";
import type { SugarEngineOptions } from "./types";

export const LOGGER_PRINT_SUGAR_ID = "logger-print";

/**
 * Forces global `Print(...)` -> `mod_logger` rewriting off when `enabled` is false
 * by ensuring `"logger-print"` is included in `disabledSugarIds`.
 */
export function sugarOptionsWithPrintInterception(
  options: SugarEngineOptions | undefined,
  enabled: boolean,
): SugarEngineOptions {
  const base: SugarEngineOptions = options ?? { enabled: true };
  if (enabled) {
    return base;
  }

  const disabled = new Set((base.disabledSugarIds ?? []).map((id) => id.toLowerCase()));
  disabled.add(LOGGER_PRINT_SUGAR_ID);
  return {
    ...base,
    disabledSugarIds: [...disabled],
  };
}

/**
 * Resolves `SugarEngineOptions` from extension configuration, translating
 * `features.language.interceptPrint: false` into disabling `logger-print`.
 */
export function resolveSugarOptionsFromConfiguration(
  config: Pick<Data7Configuration, "features" | "sugars">,
): SugarEngineOptions {
  return sugarOptionsWithPrintInterception(
    {
      enabled: config.features.language.sugars && config.sugars.enabled,
      enabledSugarIds: [...config.sugars.enabledIds],
      disabledSugarIds: [...config.sugars.disabledIds],
    },
    config.features.language.interceptPrint,
  );
}

/**
 * Returns true only when global `Print(...)` -> `mod_logger` interception
 * is active after combining `features.language.*` and `sugars.*` policies.
 */
export function isPrintInterceptionEnabled(
  config: Pick<Data7Configuration, "features" | "sugars">,
): boolean {
  if (!config.features.language.interceptPrint) {
    return false;
  }
  return new SugarEngine(resolveSugarOptionsFromConfiguration(config)).isEnabled(
    LOGGER_PRINT_SUGAR_ID,
  );
}
