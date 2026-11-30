import * as fs from "fs";
import * as path from "path";

import { ManifestRegistry } from "../../modules/manifest-registry";
import { ModuleOrchestrator } from "../../modules/module-orchestrator";
import { RepositoryQueryService } from "../../modules/repository-query-service";
import { isRecord } from "../../project/project-config";

export interface McpModuleCatalogItem {
  readonly name: string;
  readonly source: "local" | "online";
  readonly version: string;
  readonly installed: boolean;
  readonly installedVersion: string | null;
  readonly updateAvailable: boolean;
  readonly isCurrentProject: boolean;
  readonly readmeUri: string;
  readonly hasReadme: boolean;
  readonly readme?: string;
}

export interface McpModulesCatalogPayload {
  readonly workspacePath: string | null;
  readonly hasProjectManifest: boolean;
  readonly total: number;
  readonly modules: readonly McpModuleCatalogItem[];
}

export interface McpModulesCatalogQueryOptions {
  readonly explicitWorkspacePath?: string;
  readonly defaultWorkspacePath?: string;
  readonly query?: string;
  readonly source?: "all" | "local" | "online";
  readonly onlyNotInstalled?: boolean;
  readonly includeReadme?: boolean;
  readonly refresh?: boolean;
}

export interface ResolvedModuleReadme {
  readonly name: string;
  readonly source: "local" | "online";
  readonly version: string;
  readonly readme: string;
}

interface WorkspaceProjectState {
  readonly hasProjectManifest: boolean;
  readonly dependencies: Readonly<Record<string, string>>;
  readonly currentModuleNames: ReadonlySet<string>;
}

/**
 * Resolves a workspace directory path from explicit tool input or server `--workspace`,
 * ignoring unexpanded VS Code placeholder strings such as `${workspaceFolder}`.
 */
export function resolveWorkspaceDir(
  explicitPath?: string,
  defaultPath?: string,
): string | undefined {
  const raw = (explicitPath ?? defaultPath)?.trim();
  if (!raw || raw.includes("${")) {
    return undefined;
  }
  const resolved = path.resolve(raw);
  try {
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      return resolved;
    }
  } catch {
    // Ignore invalid/inaccessible paths.
  }
  return undefined;
}

function readWorkspaceProjectState(workspaceDir: string | undefined): WorkspaceProjectState {
  if (!workspaceDir) {
    return {
      hasProjectManifest: false,
      dependencies: {},
      currentModuleNames: new Set<string>(),
    };
  }

  const manifestPath = path.join(workspaceDir, ManifestRegistry.FILENAME);
  if (!fs.existsSync(manifestPath)) {
    return {
      hasProjectManifest: false,
      dependencies: {},
      currentModuleNames: new Set<string>(),
    };
  }

  try {
    const manifest = ManifestRegistry.read(manifestPath);
    if (!manifest) {
      return {
        hasProjectManifest: false,
        dependencies: {},
        currentModuleNames: new Set<string>(),
      };
    }
    const currentNames = new Set<string>();
    if (manifest.nome.trim()) {
      currentNames.add(manifest.nome.trim().toLowerCase());
    }
    const moduleConfig = manifest.raw.module;
    if (isRecord(moduleConfig) && typeof moduleConfig.name === "string") {
      const canonical = moduleConfig.name.trim();
      if (canonical) {
        currentNames.add(canonical.toLowerCase());
      }
    }
    return {
      hasProjectManifest: true,
      dependencies: { ...manifest.dependencies },
      currentModuleNames: currentNames,
    };
  } catch {
    return {
      hasProjectManifest: false,
      dependencies: {},
      currentModuleNames: new Set<string>(),
    };
  }
}

function findInstalledVersion(
  dependencies: Readonly<Record<string, string>>,
  moduleName: string,
): string | undefined {
  const expected = moduleName.toLowerCase();
  for (const [depName, version] of Object.entries(dependencies)) {
    if (depName.toLowerCase() === expected) {
      return version;
    }
  }
  return undefined;
}

/**
 * Builds the combined local + online module catalog payload for MCP Resources and Tools.
 */
export async function buildMcpModulesCatalog(
  options: McpModulesCatalogQueryOptions = {},
): Promise<McpModulesCatalogPayload> {
  const workspaceDir = resolveWorkspaceDir(
    options.explicitWorkspacePath,
    options.defaultWorkspacePath,
  );
  const projectState = readWorkspaceProjectState(workspaceDir);

  const includeReadme = options.includeReadme !== false;
  const searchNeedle = options.query?.trim().toLowerCase();
  // Always load README when filtering by keyword so capability terms inside README match.
  const entries = await RepositoryQueryService.listAvailableModulesWithReadme({
    forceRefresh: Boolean(options.refresh),
    source: options.source ?? "all",
    includeReadme: includeReadme || Boolean(searchNeedle),
  });

  const modules: McpModuleCatalogItem[] = [];
  for (const entry of entries) {
    const installedVersion = findInstalledVersion(projectState.dependencies, entry.name);
    const isCurrentProject = projectState.currentModuleNames.has(entry.name.toLowerCase());
    const installed = installedVersion !== undefined || isCurrentProject;

    if (options.onlyNotInstalled && installed) {
      continue;
    }

    if (searchNeedle) {
      const nameMatch = entry.name.toLowerCase().includes(searchNeedle);
      const readmeMatch = entry.readme?.toLowerCase().includes(searchNeedle) ?? false;
      if (!nameMatch && !readmeMatch) {
        continue;
      }
    }

    const updateAvailable =
      !isCurrentProject &&
      installedVersion !== undefined &&
      ModuleOrchestrator.isNewerVersion(entry.version, installedVersion);

    modules.push({
      name: entry.name,
      source: entry.source,
      version: entry.version,
      installed,
      installedVersion: installedVersion ?? null,
      updateAvailable,
      isCurrentProject,
      readmeUri: `data7://modules/${encodeURIComponent(entry.name)}/readme`,
      hasReadme: entry.hasReadme,
      ...(includeReadme && entry.readme !== undefined ? { readme: entry.readme } : {}),
    });
  }

  return {
    workspacePath: workspaceDir ?? null,
    hasProjectManifest: projectState.hasProjectManifest,
    total: modules.length,
    modules,
  };
}

/**
 * Reads the root `README.md` of a single module by name (local private repository first,
 * falling back to online GitHub release).
 */
export async function readSingleModuleReadme(
  moduleName: string,
): Promise<ResolvedModuleReadme | undefined> {
  const cleanName = moduleName.trim();
  if (!cleanName) {
    return undefined;
  }

  const local = RepositoryQueryService.findLocalPrivateModule(cleanName);
  if (local) {
    const readme = RepositoryQueryService.readLocalModuleReadme(local.dirPath);
    if (readme !== undefined) {
      return {
        name:
          typeof local.manifest.nome === "string" && local.manifest.nome
            ? local.manifest.nome
            : cleanName,
        source: "local",
        version: typeof local.manifest.version === "string" ? local.manifest.version : "latest",
        readme,
      };
    }
  }

  const onlineEntries = await RepositoryQueryService.listOnlineModuleEntries();
  let onlineEntry = onlineEntries.find((e) => e.name.toLowerCase() === cleanName.toLowerCase());
  if (!onlineEntry) {
    const refreshed = await RepositoryQueryService.listOnlineModuleEntries(true);
    onlineEntry = refreshed.find((e) => e.name.toLowerCase() === cleanName.toLowerCase());
  }
  if (!onlineEntry) {
    return undefined;
  }

  const onlineReadme = await RepositoryQueryService.fetchOnlineModuleReadme(
    onlineEntry.name,
    onlineEntry,
  );
  if (onlineReadme === undefined) {
    return undefined;
  }

  return {
    name: onlineEntry.name,
    source: "online",
    version: onlineEntry.version,
    readme: onlineReadme,
  };
}
