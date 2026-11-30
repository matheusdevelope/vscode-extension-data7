import * as fs from "node:fs";
import * as path from "node:path";

import * as vscode from "../platform/vscode-api";
import { getAnalysisHost } from "../analysis/analysis-host";
import { DependencyScanner } from "../analysis/dependency-scanner";
import { LanguageProcessor } from "../analysis/language-processor";
import { WorkspaceSymbolIndexer } from "../analysis/symbol-indexer";
import { DiagnosticCodes, setDiagnosticPayload } from "../diagnostics/diagnostic-codes";
import { DiagnosticsLinter } from "../diagnostics/diagnostics";
import { collectUnusedCodeDiagnostics } from "../diagnostics/unused-code-analyzer";
import {
  isReadOnlyModuleFile,
  readConfiguration,
  resolveDiagnosticSeverity,
} from "../infra/configuration";
import { PROJECT_CONFIG_FILENAME } from "../infra/constants";
import { getCoreModulesPath } from "../infra/extension-paths";
import { ModuleOrchestrator } from "../modules/module-orchestrator";
import { RepositoryQueryService } from "../modules/repository-query-service";
import { DEFAULT_REACHABILITY_REMOVE_OPTIONS } from "../analysis/declaration-reachability";
import { resolveBuildOptimizationOptions } from "../project/optimizer";
import { readProjectConfig } from "../project/project-config";
import type { ProjectMetadata } from "../project/project-metadata";
import { lookupSystemNamespaceOrClassByName } from "../system-library";
import { extractSuppressedCodes, isSuppressed } from "../utils/suppression-comments";
import { buildMockDocument } from "../utils/text-edit-utils";
import { stripUtf8Bom } from "../utils/utf8-bom";
import {
  collectWorkspaceBasFiles,
  findProjectPathsFromPath,
  resolveProjectPathsFromDir,
  toWorkspaceFileUri,
} from "./project-paths";

export type WorkspaceLintTarget = string | { readonly path: string; readonly content?: string };

export type LintSeverityFilter = "all" | "error" | "warning";

export interface LintWorkspaceProjectOptions {
  readonly workspacePath?: string;
  readonly files?: readonly WorkspaceLintTarget[];
  readonly indexer?: WorkspaceSymbolIndexer;
  readonly includeUnusedCode?: boolean;
  readonly syncDependencies?: boolean;
  readonly severityFilter?: LintSeverityFilter;
  readonly maxDiagnostics?: number;
}

export interface SerializedLintDiagnosticItem {
  readonly code: unknown;
  readonly message: string;
  readonly severity: number;
  readonly severityLabel: "error" | "warning" | "info" | "hint";
  readonly range: {
    readonly start: { readonly line: number; readonly character: number };
    readonly end: { readonly line: number; readonly character: number };
  };
  readonly source?: string;
  readonly data?: unknown;
}

export interface LintWorkspaceSummary {
  readonly errors: number;
  readonly warnings: number;
  readonly info: number;
  readonly hints: number;
  readonly truncated: boolean;
}

export interface LintWorkspaceProjectResult {
  readonly workspacePath: string | null;
  readonly hasProjectManifest: boolean;
  readonly indexedFiles: number;
  readonly indexedModuleFiles: number;
  readonly filesAnalysed: number;
  readonly totalDiagnostics: number;
  readonly summary: LintWorkspaceSummary;
  readonly missingFiles: readonly string[];
  readonly byFile: Record<string, SerializedLintDiagnosticItem[]>;
}

interface NormalizedTargetInput {
  readonly rawPath: string;
  readonly content?: string;
}

interface ResolvedTargetFile {
  readonly displayPath: string;
  readonly uri: string;
  readonly fsPath: string;
  readonly content: string;
  readonly isInlineOverride: boolean;
}

interface ModuleReferenceValidationContext {
  readonly dependencies: Readonly<Record<string, string>>;
  readonly coreModules: ReadonlySet<string>;
  readonly localPrivateModules: ReadonlyMap<string, string>;
  readonly localModules: ReadonlySet<string>;
  readonly localTypes: ReadonlySet<string>;
}

/**
 * Executes static analysis (`DiagnosticsLinter`, module-reference checks, and optional
 * project-wide unused-code reachability) against a real project directory on disk
 * (including `data7_modules/` dependencies), a partial subset of real file paths,
 * or inline code overlays without forcing callers to read/pass every file manually.
 */
export async function lintWorkspaceProject(
  options: LintWorkspaceProjectOptions = {},
): Promise<LintWorkspaceProjectResult> {
  const normalizedTargets = normalizeTargetInputs(options.files);
  const workspaceDir = resolveTargetWorkspaceDir(options.workspacePath, normalizedTargets);
  const hasProjectManifest = Boolean(
    workspaceDir && fs.existsSync(path.join(workspaceDir, PROJECT_CONFIG_FILENAME)),
  );

  if (options.syncDependencies && workspaceDir && hasProjectManifest) {
    await ModuleOrchestrator.syncDependencies(workspaceDir);
  }

  const diskScan = workspaceDir
    ? collectWorkspaceBasFiles(workspaceDir)
    : { sourceFiles: [] as readonly string[], moduleFiles: [] as readonly string[] };

  const indexer = options.indexer ?? WorkspaceSymbolIndexer.createDetached();
  const contentByUriKey = new Map<string, { readonly uri: string; readonly content: string }>();

  if (workspaceDir) {
    syncDiskWorkspaceIntoIndexer(
      workspaceDir,
      diskScan.sourceFiles,
      diskScan.moduleFiles,
      indexer,
      contentByUriKey,
    );
  }

  const { targets, missingFiles } = resolveTargetDocuments(
    workspaceDir,
    diskScan.sourceFiles,
    normalizedTargets,
    contentByUriKey,
  );

  // Overlay any inline buffer changes so cross-file symbol resolution sees edits
  // immediately without modifying files on disk.
  for (const target of targets) {
    if (target.isInlineOverride) {
      indexer.updateFileContent(target.uri, target.content);
      contentByUriKey.set(target.uri.toLowerCase(), { uri: target.uri, content: target.content });
    }
  }

  const host = getAnalysisHost();
  const openDocs = buildOpenDocumentsForHost(workspaceDir, targets, indexer, contentByUriKey);
  host.setOpenDocuments?.(openDocs);

  const rawByDisplayPath = new Map<string, vscode.Diagnostic[]>();
  const displayPathByUriKey = new Map<string, string>();
  const textByUriKey = new Map<string, string>();
  for (const target of targets) {
    rawByDisplayPath.set(target.displayPath, []);
    displayPathByUriKey.set(target.uri.toLowerCase(), target.displayPath);
    textByUriKey.set(target.uri.toLowerCase(), target.content);
  }

  try {
    const moduleRefCtx =
      workspaceDir && hasProjectManifest
        ? buildModuleReferenceContext(workspaceDir, indexer)
        : undefined;

    for (const target of targets) {
      const mockDoc = buildMockDocument(vscode.Uri.parse(target.uri), target.content);
      const diagnostics = [...DiagnosticsLinter.runAdvancedDiagnostics(mockDoc, indexer)];

      if (moduleRefCtx) {
        const extra = collectModuleReferenceDiagnostics(
          target.uri,
          target.content,
          indexer,
          moduleRefCtx,
        );
        diagnostics.push(...extra);
      }

      rawByDisplayPath.set(target.displayPath, diagnostics);
    }

    const isFullProject = normalizedTargets.length === 0;
    const includeUnused = options.includeUnusedCode ?? (isFullProject && hasProjectManifest);

    if (includeUnused && workspaceDir && hasProjectManifest && diskScan.sourceFiles.length > 0) {
      attachUnusedCodeDiagnostics(
        workspaceDir,
        diskScan.sourceFiles,
        indexer,
        contentByUriKey,
        displayPathByUriKey,
        textByUriKey,
        rawByDisplayPath,
      );
    }
  } finally {
    host.setOpenDocuments?.([]);
  }

  return serializeResults({
    workspaceDir,
    hasProjectManifest,
    indexedFiles: diskScan.sourceFiles.length + diskScan.moduleFiles.length,
    indexedModuleFiles: diskScan.moduleFiles.length,
    targets,
    missingFiles,
    rawByDisplayPath,
    severityFilter: options.severityFilter ?? "all",
    maxDiagnostics: options.maxDiagnostics,
  });
}

function normalizeTargetInputs(
  files: readonly WorkspaceLintTarget[] | undefined,
): NormalizedTargetInput[] {
  if (!files || files.length === 0) {
    return [];
  }
  return files.map((item) =>
    typeof item === "string" ? { rawPath: item } : { rawPath: item.path, content: item.content },
  );
}

function resolveTargetWorkspaceDir(
  explicitWorkspacePath: string | undefined,
  targets: readonly NormalizedTargetInput[],
): string | undefined {
  const trimmed = explicitWorkspacePath?.trim();
  if (trimmed && !trimmed.includes("${")) {
    const resolved = path.resolve(trimmed);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      return resolved;
    }
  }

  for (const target of targets) {
    if (target.rawPath.startsWith("file:///")) {
      continue;
    }
    const candidate = findProjectPathsFromPath(target.rawPath);
    if (candidate) {
      return candidate.workspaceDir;
    }
  }

  if (trimmed && !trimmed.includes("${")) {
    const byAncestor = resolveProjectPathsFromDir(trimmed);
    if (byAncestor) {
      return byAncestor.workspaceDir;
    }
  }

  return undefined;
}

function syncDiskWorkspaceIntoIndexer(
  workspaceDir: string,
  sourceFiles: readonly string[],
  moduleFiles: readonly string[],
  indexer: WorkspaceSymbolIndexer,
  contentByUriKey: Map<string, { readonly uri: string; readonly content: string }>,
): void {
  const activeFiles = [...moduleFiles, ...sourceFiles];
  const expectedUriKeys = new Set<string>();
  const resolvedRootLower = path.resolve(workspaceDir).toLowerCase();

  for (const filePath of activeFiles) {
    const uri = toWorkspaceFileUri(filePath);
    expectedUriKeys.add(uri.toLowerCase());
    let content: string;
    try {
      content = stripUtf8Bom(fs.readFileSync(filePath, "utf-8"));
    } catch {
      continue;
    }
    indexer.updateFileContent(uri, content);
    contentByUriKey.set(uri.toLowerCase(), { uri, content });
  }

  // Drop deleted files belonging to this workspace so stale symbols never linger
  // across consecutive MCP lint calls.
  for (const entry of indexer.getAllFileSymbols()) {
    const entryKey = entry.fileUri.toLowerCase();
    if (expectedUriKeys.has(entryKey)) {
      continue;
    }
    try {
      const parsedFsPath = vscode.Uri.parse(entry.fileUri).fsPath.toLowerCase();
      if (parsedFsPath.startsWith(resolvedRootLower)) {
        indexer.removeFile(entry.fileUri);
      }
    } catch {
      // Ignore virtual non-filesystem URIs.
    }
  }
}

function resolveTargetDocuments(
  workspaceDir: string | undefined,
  sourceFiles: readonly string[],
  targets: readonly NormalizedTargetInput[],
  contentByUriKey: Map<string, { readonly uri: string; readonly content: string }>,
): { readonly targets: ResolvedTargetFile[]; readonly missingFiles: string[] } {
  const resolvedTargets: ResolvedTargetFile[] = [];
  const missingFiles: string[] = [];

  if (targets.length === 0) {
    for (const filePath of sourceFiles) {
      const uri = toWorkspaceFileUri(filePath);
      const cached = contentByUriKey.get(uri.toLowerCase());
      if (!cached) {
        continue;
      }
      resolvedTargets.push({
        displayPath: formatDisplayPath(workspaceDir, filePath),
        uri,
        fsPath: filePath,
        content: cached.content,
        isInlineOverride: false,
      });
    }
    return { targets: resolvedTargets, missingFiles };
  }

  const seenUriKeys = new Set<string>();
  for (const item of targets) {
    const { uri, fsPath, displayPath } = resolveSingleTargetPath(workspaceDir, item.rawPath);
    const key = uri.toLowerCase();
    if (seenUriKeys.has(key)) {
      continue;
    }
    seenUriKeys.add(key);

    if (item.content !== undefined) {
      resolvedTargets.push({
        displayPath,
        uri,
        fsPath,
        content: item.content,
        isInlineOverride: true,
      });
      continue;
    }

    const fromDiskCache = contentByUriKey.get(key);
    if (fromDiskCache) {
      resolvedTargets.push({
        displayPath,
        uri,
        fsPath,
        content: fromDiskCache.content,
        isInlineOverride: false,
      });
      continue;
    }

    if (!fs.existsSync(fsPath) || !fs.statSync(fsPath).isFile()) {
      missingFiles.push(displayPath);
      continue;
    }

    try {
      const content = stripUtf8Bom(fs.readFileSync(fsPath, "utf-8"));
      resolvedTargets.push({
        displayPath,
        uri,
        fsPath,
        content,
        isInlineOverride: false,
      });
    } catch {
      missingFiles.push(displayPath);
    }
  }

  return { targets: resolvedTargets, missingFiles };
}

function resolveSingleTargetPath(
  workspaceDir: string | undefined,
  rawPath: string,
): { readonly uri: string; readonly fsPath: string; readonly displayPath: string } {
  if (rawPath.startsWith("file:///")) {
    const parsedFsPath = vscode.Uri.parse(rawPath).fsPath;
    return {
      uri: rawPath,
      fsPath: parsedFsPath,
      displayPath: formatDisplayPath(workspaceDir, parsedFsPath),
    };
  }

  if (workspaceDir && !path.isAbsolute(rawPath)) {
    const joined = path.resolve(workspaceDir, rawPath);
    return {
      uri: toWorkspaceFileUri(joined),
      fsPath: joined,
      displayPath: formatDisplayPath(workspaceDir, joined),
    };
  }

  const resolved = path.resolve(rawPath);
  if (workspaceDir || fs.existsSync(resolved)) {
    return {
      uri: toWorkspaceFileUri(resolved),
      fsPath: resolved,
      displayPath: formatDisplayPath(workspaceDir, resolved),
    };
  }

  const normalised = rawPath.replace(/\\/g, "/");
  const virtualUri = normalised.startsWith("/") ? `file://${normalised}` : `file:///${normalised}`;
  return {
    uri: virtualUri,
    fsPath: rawPath,
    displayPath: rawPath,
  };
}

function formatDisplayPath(workspaceDir: string | undefined, fsPath: string): string {
  if (!workspaceDir) {
    return fsPath.replace(/\\/g, "/");
  }
  const rel = path.relative(workspaceDir, fsPath);
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
    return rel.replace(/\\/g, "/");
  }
  return fsPath.replace(/\\/g, "/");
}

function buildOpenDocumentsForHost(
  workspaceDir: string | undefined,
  targets: readonly ResolvedTargetFile[],
  indexer: WorkspaceSymbolIndexer,
  contentByUriKey: Map<string, { readonly uri: string; readonly content: string }>,
): { readonly uri: string; readonly version: number; getText: () => string }[] {
  const docsByKey = new Map<
    string,
    { readonly uri: string; readonly version: number; getText: () => string }
  >();

  if (workspaceDir) {
    for (const entry of contentByUriKey.values()) {
      docsByKey.set(entry.uri.toLowerCase(), {
        uri: entry.uri,
        version: 1,
        getText: () => entry.content,
      });
    }
  } else {
    for (const fileSyms of indexer.getAllFileSymbols()) {
      docsByKey.set(fileSyms.fileUri.toLowerCase(), {
        uri: fileSyms.fileUri,
        version: 1,
        getText: () => fileSyms.content,
      });
    }
  }

  for (const target of targets) {
    docsByKey.set(target.uri.toLowerCase(), {
      uri: target.uri,
      version: 1,
      getText: () => target.content,
    });
  }

  return Array.from(docsByKey.values());
}

function buildModuleReferenceContext(
  workspaceDir: string,
  indexer: WorkspaceSymbolIndexer,
): ModuleReferenceValidationContext {
  const configPath = path.join(workspaceDir, PROJECT_CONFIG_FILENAME);
  let dependencies: Readonly<Record<string, string>> = {};
  try {
    dependencies = readProjectConfig(configPath)?.dependencies ?? {};
  } catch {
    dependencies = {};
  }

  const coreModules = DependencyScanner.getLocalModuleNames(getCoreModulesPath());
  const localPrivateModules = new Map<string, string>();
  try {
    for (const entry of RepositoryQueryService.listLocalPrivateModules()) {
      localPrivateModules.set(entry.name.toLowerCase(), entry.name);
    }
  } catch {
    // Ignore local repository scan errors cleanly.
  }

  const localModules = new Set<string>();
  const localTypes = new Set<string>();
  for (const fileSyms of indexer.getAllFileSymbols()) {
    for (const sym of fileSyms.symbols) {
      if (sym.kind === "namespace") {
        localModules.add(sym.name.toLowerCase());
      } else if (
        sym.kind === "class" ||
        sym.kind === "structure" ||
        sym.kind === "delegate" ||
        sym.kind === "enum"
      ) {
        localTypes.add(sym.name.toLowerCase());
      }
    }
  }

  return {
    dependencies,
    coreModules,
    localPrivateModules,
    localModules,
    localTypes,
  };
}

function collectModuleReferenceDiagnostics(
  uri: string,
  content: string,
  indexer: WorkspaceSymbolIndexer,
  ctx: ModuleReferenceValidationContext,
): vscode.Diagnostic[] {
  const cachedDoc = LanguageProcessor.getInstance().getOrParse(uri, content);
  const refs = DependencyScanner.collectModuleReferencesFromUnit(cachedDoc.unit);
  if (refs.length === 0) {
    return [];
  }

  const raw: vscode.Diagnostic[] = [];
  for (const reference of refs) {
    const modName = reference.isExplicit
      ? (reference.name.split(".")[0] ?? reference.name)
      : reference.name;
    if (modName.trim().length === 0) {
      continue;
    }

    const lowerName = modName.toLowerCase();
    if (ctx.localModules.has(lowerName) || DependencyScanner.isIgnoredNamespace(lowerName)) {
      continue;
    }
    if (!reference.isExplicit) {
      if (ctx.localTypes.has(lowerName) || lookupSystemNamespaceOrClassByName(modName).length > 0) {
        continue;
      }
      const symbol = indexer.findSymbolByName(modName, uri);
      if (symbol && symbol.kind !== "namespace") {
        continue;
      }
    }

    const line = reference.loc?.line ?? 0;
    const character = reference.loc?.character ?? 0;
    const range = new vscode.Range(line, character, line, character + modName.length);
    const declaredInManifest = Object.keys(ctx.dependencies).some(
      (dep) => dep.toLowerCase() === lowerName,
    );

    if (ctx.coreModules.has(lowerName)) {
      continue;
    }

    const localAvailableName = ctx.localPrivateModules.get(lowerName);
    if (localAvailableName && !declaredInManifest) {
      const diag = new vscode.Diagnostic(
        range,
        `Módulo "${localAvailableName}" está disponível no repositório, mas não está declarado nas dependências do projeto (data7.json).`,
        vscode.DiagnosticSeverity.Error,
      );
      diag.code = DiagnosticCodes.ModuleNotDeclared;
      setDiagnosticPayload(diag, {
        code: DiagnosticCodes.ModuleNotDeclared,
        moduleName: localAvailableName,
      });
      raw.push(diag);
      continue;
    }

    const message = declaredInManifest
      ? `Módulo "${modName}" está declarado em data7.json mas seus arquivos não estão sincronizados em data7_modules/ ou no repositório.`
      : `Módulo "${modName}" não foi encontrado em src/, data7_modules/ ou no repositório local.`;
    const diag = new vscode.Diagnostic(range, message, vscode.DiagnosticSeverity.Error);
    diag.code = DiagnosticCodes.ModuleNotFound;
    setDiagnosticPayload(diag, {
      code: DiagnosticCodes.ModuleNotFound,
      moduleName: modName,
    });
    raw.push(diag);
  }

  return filterSuppressedAndOverrides(content, raw);
}

function attachUnusedCodeDiagnostics(
  workspaceDir: string,
  sourceFiles: readonly string[],
  indexer: WorkspaceSymbolIndexer,
  contentByUriKey: Map<string, { readonly uri: string; readonly content: string }>,
  displayPathByUriKey: Map<string, string>,
  textByUriKey: Map<string, string>,
  rawByDisplayPath: Map<string, vscode.Diagnostic[]>,
): void {
  const reachabilityInputs = sourceFiles
    .filter((filePath) => !isReadOnlyModuleFile(filePath))
    .map((filePath) => {
      const uri = toWorkspaceFileUri(filePath);
      const key = uri.toLowerCase();
      const code =
        textByUriKey.get(key) ??
        contentByUriKey.get(key)?.content ??
        indexer.getFileSymbols(uri)?.content ??
        "";
      const moduleName = path.basename(filePath).replace(/\.(bas|d7b)$/i, "");
      return { moduleName, fileUri: uri, code };
    })
    .filter((entry) => entry.code.length > 0);

  if (reachabilityInputs.length === 0) {
    return;
  }

  let alwaysInclude: readonly string[] = [];
  let remove = DEFAULT_REACHABILITY_REMOVE_OPTIONS;
  try {
    const cfg = readProjectConfig(path.join(workspaceDir, PROJECT_CONFIG_FILENAME));
    if (cfg) {
      const resolved = resolveBuildOptimizationOptions(cfg.raw as unknown as ProjectMetadata);
      alwaysInclude = resolved.prune.alwaysInclude;
      remove = resolved.prune.remove;
    }
  } catch {
    // Keep defaults if project metadata is partial.
  }

  const hits = collectUnusedCodeDiagnostics(reachabilityInputs, { alwaysInclude, remove });
  for (const hit of hits) {
    const uriKey = hit.fileUri.toLowerCase();
    const displayPath = displayPathByUriKey.get(uriKey);
    if (!displayPath) {
      continue;
    }
    const text = textByUriKey.get(uriKey) ?? "";
    const filtered = filterSuppressedAndOverrides(text, [hit.diagnostic]);
    if (filtered.length === 0) {
      continue;
    }
    const list = rawByDisplayPath.get(displayPath);
    if (list) {
      list.push(...filtered);
    }
  }
}

function filterSuppressedAndOverrides(
  text: string,
  diagnostics: readonly vscode.Diagnostic[],
): vscode.Diagnostic[] {
  const suppressed = extractSuppressedCodes(text);
  const overrides = readConfiguration().diagnosticSeverity;
  const output: vscode.Diagnostic[] = [];

  for (const diag of diagnostics) {
    const code = extractDiagnosticCodeString(diag.code);
    if (code && isSuppressed(suppressed, diag.range.start.line, code)) {
      continue;
    }
    const resolved = code
      ? resolveDiagnosticSeverity(code, diag.severity, overrides)
      : diag.severity;
    if (resolved === undefined) {
      continue;
    }
    diag.severity = resolved;
    output.push(diag);
  }

  return output;
}

function serializeResults(input: {
  readonly workspaceDir: string | undefined;
  readonly hasProjectManifest: boolean;
  readonly indexedFiles: number;
  readonly indexedModuleFiles: number;
  readonly targets: readonly ResolvedTargetFile[];
  readonly missingFiles: readonly string[];
  readonly rawByDisplayPath: ReadonlyMap<string, readonly vscode.Diagnostic[]>;
  readonly severityFilter: LintSeverityFilter;
  readonly maxDiagnostics?: number;
}): LintWorkspaceProjectResult {
  const byFile: Record<string, SerializedLintDiagnosticItem[]> = {};
  let errors = 0;
  let warnings = 0;
  let info = 0;
  let hints = 0;
  let totalDiagnostics = 0;
  let truncated = false;
  const limit = input.maxDiagnostics && input.maxDiagnostics > 0 ? input.maxDiagnostics : undefined;

  for (const target of input.targets) {
    const raw = input.rawByDisplayPath.get(target.displayPath) ?? [];
    const filtered = raw
      .filter((diag) => matchesSeverityFilter(diag.severity, input.severityFilter))
      .slice()
      .sort((a, b) => {
        if (a.range.start.line !== b.range.start.line) {
          return a.range.start.line - b.range.start.line;
        }
        return a.range.start.character - b.range.start.character;
      });

    const serializedList: SerializedLintDiagnosticItem[] = [];
    for (const diag of filtered) {
      if (diag.severity === vscode.DiagnosticSeverity.Error) errors++;
      else if (diag.severity === vscode.DiagnosticSeverity.Warning) warnings++;
      else if (diag.severity === vscode.DiagnosticSeverity.Information) info++;
      else hints++;

      if (limit !== undefined && totalDiagnostics >= limit) {
        truncated = true;
        continue;
      }

      const withData = diag as unknown as { data?: unknown };
      serializedList.push({
        code: diag.code,
        message: diag.message,
        severity: diag.severity,
        severityLabel: toSeverityLabel(diag.severity),
        range: {
          start: { line: diag.range.start.line, character: diag.range.start.character },
          end: { line: diag.range.end.line, character: diag.range.end.character },
        },
        ...(diag.source ? { source: diag.source } : {}),
        ...(withData.data !== undefined ? { data: withData.data } : {}),
      });
      totalDiagnostics++;
    }

    byFile[target.displayPath] = serializedList;
  }

  return {
    workspacePath: input.workspaceDir ?? null,
    hasProjectManifest: input.hasProjectManifest,
    indexedFiles: input.indexedFiles,
    indexedModuleFiles: input.indexedModuleFiles,
    filesAnalysed: input.targets.length,
    totalDiagnostics,
    summary: {
      errors,
      warnings,
      info,
      hints,
      truncated,
    },
    missingFiles: input.missingFiles,
    byFile,
  };
}

function matchesSeverityFilter(
  severity: vscode.DiagnosticSeverity,
  filter: LintSeverityFilter,
): boolean {
  if (filter === "error") {
    return severity === vscode.DiagnosticSeverity.Error;
  }
  if (filter === "warning") {
    return (
      severity === vscode.DiagnosticSeverity.Error || severity === vscode.DiagnosticSeverity.Warning
    );
  }
  return true;
}

function toSeverityLabel(
  severity: vscode.DiagnosticSeverity,
): "error" | "warning" | "info" | "hint" {
  switch (severity) {
    case vscode.DiagnosticSeverity.Error:
      return "error";
    case vscode.DiagnosticSeverity.Warning:
      return "warning";
    case vscode.DiagnosticSeverity.Information:
      return "info";
    default:
      return "hint";
  }
}

function extractDiagnosticCodeString(rawCode: unknown): string {
  if (typeof rawCode === "string") return rawCode;
  if (typeof rawCode === "number") return String(rawCode);
  if (rawCode && typeof rawCode === "object" && "value" in rawCode) {
    return String((rawCode as { value: unknown }).value);
  }
  return "";
}
