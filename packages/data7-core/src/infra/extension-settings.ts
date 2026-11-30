import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Data7Configuration, DiagnosticSeverityOverride } from "./configuration-types";

export const EXTENSION_SETTINGS_FILENAME = "extension-settings.json" as const;
export const EXTENSION_SETTINGS_SCHEMA_VERSION = 1 as const;
export const EXTENSION_GLOBAL_STORAGE_ID = "matheusdevelope.vscode-extension-data7" as const;
export const SETTINGS_PATH_ENV_VAR = "DATA7_SETTINGS_PATH" as const;

export interface ExtensionSettingsFile {
  readonly schemaVersion: number;
  readonly settings: Data7Configuration;
}

export const DEFAULT_EXTENSION_SETTINGS: Data7Configuration = {
  executorPath: "C:\\Data7\\bin\\Executor.exe",
  sharedModulesPath: "",
  userName: "Administrador",
  companyCode: 1,
  branchCode: 1,
  databaseConnectionId: "",
  exclude: ["**/node_modules/**", "**/.git/**", "**/out/**"],
  diagnosticSeverity: {},
  features: {
    language: { generics: true, sugars: true, stackTrace: true, interceptPrint: true },
    diagnostics: { enabled: true, lintWorkspaceOnStartup: false, useLanguageServer: false },
    workspace: { detectProjectFiles: true, installMcpServerOnStartup: true },
    save: { autoFixOnSave: true, autoFormatOnSave: true },
    build: { autoFixBeforeBuild: false },
    preview: { enabled: true },
  },
  sugars: {
    enabled: true,
    enabledIds: [],
    disabledIds: [],
  },
};

export function createExtensionSettingsFile(
  settings: Data7Configuration = DEFAULT_EXTENSION_SETTINGS,
): ExtensionSettingsFile {
  return {
    schemaVersion: EXTENSION_SETTINGS_SCHEMA_VERSION,
    settings: normalizeExtensionSettings(settings),
  };
}

export function parseExtensionSettingsFile(raw: unknown): ExtensionSettingsFile {
  if (!isRecord(raw)) {
    return createExtensionSettingsFile();
  }

  const schemaVersion =
    typeof raw.schemaVersion === "number" ? raw.schemaVersion : EXTENSION_SETTINGS_SCHEMA_VERSION;
  const settings = normalizeExtensionSettings(
    isRecord(raw.settings) ? (raw.settings as Partial<Data7Configuration>) : raw,
  );
  return { schemaVersion, settings };
}

export function normalizeExtensionSettings(
  partial: Partial<Data7Configuration> | undefined,
): Data7Configuration {
  const base = DEFAULT_EXTENSION_SETTINGS;
  const features = partial?.features;
  const sugars = partial?.sugars;

  return {
    executorPath: asString(partial?.executorPath, base.executorPath),
    sharedModulesPath: asString(partial?.sharedModulesPath, base.sharedModulesPath),
    userName: asString(partial?.userName, base.userName),
    companyCode: asNumber(partial?.companyCode, base.companyCode),
    branchCode: asNumber(partial?.branchCode, base.branchCode),
    databaseConnectionId: asString(partial?.databaseConnectionId, base.databaseConnectionId),
    exclude: asStringArray(partial?.exclude, base.exclude),
    diagnosticSeverity: asDiagnosticSeverityMap(
      partial?.diagnosticSeverity,
      base.diagnosticSeverity,
    ),
    features: {
      language: {
        generics: asBoolean(features?.language?.generics, base.features.language.generics),
        sugars: asBoolean(features?.language?.sugars, base.features.language.sugars),
        stackTrace: asBoolean(features?.language?.stackTrace, base.features.language.stackTrace),
        interceptPrint: asBoolean(
          features?.language?.interceptPrint,
          base.features.language.interceptPrint,
        ),
      },
      diagnostics: {
        enabled: asBoolean(features?.diagnostics?.enabled, base.features.diagnostics.enabled),
        lintWorkspaceOnStartup: asBoolean(
          features?.diagnostics?.lintWorkspaceOnStartup,
          base.features.diagnostics.lintWorkspaceOnStartup,
        ),
        useLanguageServer: asBoolean(
          features?.diagnostics?.useLanguageServer,
          base.features.diagnostics.useLanguageServer,
        ),
      },
      workspace: {
        detectProjectFiles: asBoolean(
          features?.workspace?.detectProjectFiles,
          base.features.workspace.detectProjectFiles,
        ),
        installMcpServerOnStartup: asBoolean(
          features?.workspace?.installMcpServerOnStartup,
          base.features.workspace.installMcpServerOnStartup,
        ),
      },
      save: {
        autoFixOnSave: asBoolean(features?.save?.autoFixOnSave, base.features.save.autoFixOnSave),
        autoFormatOnSave: asBoolean(
          features?.save?.autoFormatOnSave,
          base.features.save.autoFormatOnSave,
        ),
      },
      build: {
        autoFixBeforeBuild: asBoolean(
          features?.build?.autoFixBeforeBuild,
          base.features.build.autoFixBeforeBuild,
        ),
      },
      preview: {
        enabled: asBoolean(features?.preview?.enabled, base.features.preview.enabled),
      },
    },
    sugars: {
      enabled: asBoolean(sugars?.enabled, base.sugars.enabled),
      enabledIds: asStringArray(sugars?.enabledIds, base.sugars.enabledIds),
      disabledIds: asStringArray(sugars?.disabledIds, base.sugars.disabledIds),
    },
  };
}

/** Maps legacy VS Code `data7.*` workspace configuration into the extension settings file. */
export function migrateLegacyVscodeConfiguration(
  legacy: Partial<Data7Configuration> & { autoFormatOnSave?: boolean },
): Data7Configuration {
  const normalized = normalizeExtensionSettings(legacy);
  if (legacy.autoFormatOnSave === true && normalized.features.save.autoFormatOnSave === false) {
    return {
      ...normalized,
      features: {
        ...normalized.features,
        save: {
          ...normalized.features.save,
          autoFormatOnSave: true,
        },
      },
    };
  }
  return normalized;
}

function asString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function asStringArray(value: unknown, fallback: readonly string[]): string[] {
  if (!Array.isArray(value)) return [...fallback];
  return value.filter((item): item is string => typeof item === "string");
}

function asDiagnosticSeverityMap(
  value: unknown,
  fallback: Readonly<Record<string, DiagnosticSeverityOverride>>,
): Record<string, DiagnosticSeverityOverride> {
  if (!isRecord(value)) return { ...fallback };
  const result: Record<string, DiagnosticSeverityOverride> = {};
  for (const [key, severity] of Object.entries(value)) {
    if (
      severity === "error" ||
      severity === "warning" ||
      severity === "info" ||
      severity === "hint" ||
      severity === "off"
    ) {
      result[key] = severity;
    }
  }
  return result;
}

export interface ResolveExtensionSettingsOptions {
  readonly explicitPath?: string;
  readonly scriptPath?: string;
  readonly discoverIdeFallback?: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly appDataDir?: string;
  readonly homeDir?: string;
}

const IDE_PRODUCT_DIR_NAMES = ["Antigravity", "Cursor", "Code", "Code - Insiders", "Windsurf"];

/**
 * Resolves the active `extension-settings.json` path for headless callers (MCP / CLI):
 *  1. explicit `--settings` argument
 *  2. `DATA7_SETTINGS_PATH` environment variable
 *  3. sibling of the bundled MCP binary (`<globalStorage>/mcp/server.bundled.js` → `../extension-settings.json`)
 *  4. optional IDE `globalStorage` auto-discovery (newest file across VS Code / Cursor / Antigravity)
 */
export function resolveExtensionSettingsFilePath(
  options: ResolveExtensionSettingsOptions = {},
): string | undefined {
  const explicit = normalizeCandidatePath(options.explicitPath);
  if (explicit && fs.existsSync(explicit)) {
    return explicit;
  }

  const env = options.env ?? process.env;
  const fromEnv = normalizeCandidatePath(env[SETTINGS_PATH_ENV_VAR]);
  if (fromEnv && fs.existsSync(fromEnv)) {
    return fromEnv;
  }

  const scriptPath = normalizeCandidatePath(options.scriptPath);
  if (scriptPath) {
    const scriptDir = path.dirname(scriptPath);
    if (path.basename(scriptDir).toLowerCase() === "mcp") {
      const siblingSettings = path.resolve(scriptDir, "..", EXTENSION_SETTINGS_FILENAME);
      if (fs.existsSync(siblingSettings)) {
        return siblingSettings;
      }
    }
  }

  if (!options.discoverIdeFallback) {
    return explicit ?? fromEnv;
  }

  return findNewestIdeExtensionSettingsFile({
    appDataDir: options.appDataDir ?? env.APPDATA,
    homeDir: options.homeDir ?? os.homedir(),
    xdgConfigHome: env.XDG_CONFIG_HOME,
  });
}

/** Reads `extension-settings.json` or returns normalized defaults if unreadable/missing. */
export function readExtensionSettingsFromFile(filePath: string): Data7Configuration {
  if (!fs.existsSync(filePath)) {
    return normalizeExtensionSettings(undefined);
  }
  const raw = JSON.parse(fs.readFileSync(filePath, "utf-8")) as unknown;
  return parseExtensionSettingsFile(raw).settings;
}

/**
 * Returns a cached reader keyed by file `mtimeMs` + `size` so headless MCP/CLI
 * sessions observe settings edits made in the VS Code UI immediately without restart.
 */
export function createDiskExtensionSettingsReader(filePath: string | undefined): {
  readonly resolvedPath: string | undefined;
  readonly read: () => Data7Configuration;
} {
  let cachedStamp = "";
  let cachedSettings: Data7Configuration | undefined;

  return {
    resolvedPath: filePath,
    read: () => {
      if (!filePath || !fs.existsSync(filePath)) {
        return normalizeExtensionSettings(undefined);
      }
      try {
        const stat = fs.statSync(filePath);
        const stamp = `${stat.mtimeMs}:${stat.size}`;
        if (cachedSettings && cachedStamp === stamp) {
          return cachedSettings;
        }
        const parsed = readExtensionSettingsFromFile(filePath);
        cachedStamp = stamp;
        cachedSettings = parsed;
        return parsed;
      } catch {
        return cachedSettings ?? normalizeExtensionSettings(undefined);
      }
    },
  };
}

function normalizeCandidatePath(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.includes("${")) return undefined;
  return path.resolve(trimmed);
}

function findNewestIdeExtensionSettingsFile(dirs: {
  readonly appDataDir?: string;
  readonly homeDir: string;
  readonly xdgConfigHome?: string;
}): string | undefined {
  const roots: string[] = [];
  if (dirs.appDataDir) {
    roots.push(dirs.appDataDir);
  }
  if (dirs.xdgConfigHome) {
    roots.push(dirs.xdgConfigHome);
  }
  roots.push(
    path.join(dirs.homeDir, "AppData", "Roaming"),
    path.join(dirs.homeDir, ".config"),
    path.join(dirs.homeDir, "Library", "Application Support"),
  );

  let newestPath: string | undefined;
  let newestMtime = -1;
  const seen = new Set<string>();

  for (const root of roots) {
    if (!root) continue;
    for (const product of IDE_PRODUCT_DIR_NAMES) {
      const candidate = path.resolve(
        root,
        product,
        "User",
        "globalStorage",
        EXTENSION_GLOBAL_STORAGE_ID,
        EXTENSION_SETTINGS_FILENAME,
      );
      const key = candidate.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (!fs.existsSync(candidate)) continue;
      try {
        const stat = fs.statSync(candidate);
        if (stat.isFile() && stat.mtimeMs > newestMtime) {
          newestMtime = stat.mtimeMs;
          newestPath = candidate;
        }
      } catch {
        continue;
      }
    }
  }

  return newestPath;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
