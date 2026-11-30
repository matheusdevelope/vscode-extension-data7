import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

import { isExcluded, isReadOnlyModuleFile, readConfiguration } from "../infra/configuration";
import { PROJECT_CONFIG_FILENAME, isBasicSourcePath } from "../infra/constants";
import { readProjectConfig } from "../project/project-config";

export interface ProjectPaths {
  readonly workspaceDir: string;
  readonly projectFilePath: string;
}

export interface WorkspaceBasFiles {
  readonly sourceFiles: readonly string[];
  readonly moduleFiles: readonly string[];
}

const SKIPPED_SCAN_DIRS = new Set([".data7", ".git", "node_modules", "out", "dist"]);

/**
 * Resolves the workspace directory and canonical `.7Proj` path when
 * `workspaceDir` contains a `data7.json` project descriptor.
 */
export function resolveProjectPathsFromDir(workspaceDir: string): ProjectPaths | undefined {
  const resolvedDir = path.resolve(workspaceDir);
  const configPath = path.join(resolvedDir, PROJECT_CONFIG_FILENAME);
  if (!fs.existsSync(configPath)) {
    return undefined;
  }

  try {
    const entries = fs.readdirSync(resolvedDir);
    const existingProj = entries.find((entry) => entry.toLowerCase().endsWith(".7proj"));
    if (existingProj) {
      return {
        workspaceDir: resolvedDir,
        projectFilePath: path.join(resolvedDir, existingProj),
      };
    }

    const cfg = readProjectConfig(configPath);
    const projName = cfg && cfg.nome.length > 0 ? cfg.nome : path.basename(resolvedDir);
    return {
      workspaceDir: resolvedDir,
      projectFilePath: path.join(resolvedDir, `${projName}.7Proj`),
    };
  } catch {
    const projName = path.basename(resolvedDir);
    return {
      workspaceDir: resolvedDir,
      projectFilePath: path.join(resolvedDir, `${projName}.7Proj`),
    };
  }
}

/**
 * Walks upward from a file or directory path looking for `data7.json` and
 * returns the resolved project directory and `.7Proj` file path.
 */
export function findProjectPathsFromPath(fileOrDirPath: string): ProjectPaths | undefined {
  const trimmed = fileOrDirPath.trim();
  if (!trimmed || trimmed.includes("${")) {
    return undefined;
  }

  const resolved = path.resolve(trimmed);
  let currentDir = resolved;
  try {
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      currentDir = path.dirname(resolved);
    }
  } catch {
    currentDir = path.dirname(resolved);
  }

  const root = path.parse(currentDir).root;
  while (currentDir) {
    const found = resolveProjectPathsFromDir(currentDir);
    if (found) {
      return found;
    }
    if (currentDir === root) {
      break;
    }
    const parent = path.dirname(currentDir);
    if (parent === currentDir) {
      break;
    }
    currentDir = parent;
  }
  return undefined;
}

/**
 * Collects Data7 Basic source files in `workspaceDir`, separating editable
 * project source files from read-only dependency files under `data7_modules/`.
 */
export function collectWorkspaceBasFiles(
  workspaceDir: string,
  options?: { readonly excludePatterns?: readonly string[] },
): WorkspaceBasFiles {
  const resolvedRoot = path.resolve(workspaceDir);
  const excludePatterns = options?.excludePatterns ?? readConfiguration().exclude;
  const sourceFiles: string[] = [];
  const moduleFiles: string[] = [];

  if (!fs.existsSync(resolvedRoot)) {
    return { sourceFiles, moduleFiles };
  }

  const walk = (dir: string, insideModules: boolean): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const lowerName = entry.name.toLowerCase();
      if (SKIPPED_SCAN_DIRS.has(lowerName)) {
        continue;
      }

      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const nextInsideModules = insideModules || lowerName === "data7_modules";
        if (!nextInsideModules && isExcluded(fullPath, excludePatterns)) {
          continue;
        }
        walk(fullPath, nextInsideModules);
        continue;
      }

      if (!entry.isFile() || !isBasicSourcePath(entry.name)) {
        continue;
      }

      if (insideModules || isReadOnlyModuleFile(fullPath)) {
        moduleFiles.push(fullPath);
      } else if (!isExcluded(fullPath, excludePatterns)) {
        sourceFiles.push(fullPath);
      }
    }
  };

  walk(resolvedRoot, false);
  return { sourceFiles, moduleFiles };
}

/**
 * Converts a local filesystem path into the canonical `file:///` URI format
 * expected by `WorkspaceSymbolIndexer` and `DiagnosticsLinter`.
 */
export function toWorkspaceFileUri(fsPath: string): string {
  return pathToFileURL(path.resolve(fsPath)).toString();
}
