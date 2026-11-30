import * as fs from "node:fs";
import * as crypto from "node:crypto";
import * as path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL, fileURLToPath } from "node:url";
import type { ProjectMetadata, VirtualFolder, ModuleMetadata } from "./project-metadata";
import { escapeXml } from "../utils/xml-helpers";
import { generateProjectGuid } from "../utils/guid";
import {
  WorkspaceSymbolIndexer,
  type FileSymbols,
  type SymbolInfo,
} from "../analysis/symbol-indexer";
import { flattenConcreteTypeArgName } from "./generics/type-names";
import { TypeResolver } from "../analysis/type-resolver";
import { collectGenericsContext, type GenericsContext } from "../analysis/generics-analyzer";
import { detectEnumerable } from "../analysis/enumerable-detector";
import { lookupSystemByName } from "../system-library";
import { readProjectConfig, writeProjectConfig, PROJECT_CONFIG_FILENAME } from "./project-config";
import {
  SugarTranspiler,
  type TranspileContext,
  type SugarDiagnostic,
  type TranspileResult,
} from "./transpiler";
import type { StackTraceLocationMode } from "./transpiler-types";
import {
  LOGGER_PRINT_SUGAR_ID,
  STACK_TRACE_SUGAR_ID,
  SugarEngine,
  SugarRegistry,
  sugarOptionsWithPrintInterception,
  sugarOptionsWithStackTrace,
  type SugarEngineOptions,
} from "./sugar-registry";
import { rewriteGeneratedStackTraceLocations } from "./sugars/plugins/stack-trace";
import type {
  ClassGenericMethodRequest,
  ExternalGenericTemplate,
  MetaTypeKind,
  RequestedGenericInstantiation,
} from "./generics";
import { GenericsMonomorphizer, MAX_INSTANTIATIONS } from "./generics";
import type { TypeReference } from "./ast/ast";
import {
  resolveBuildOptimizationOptions,
  minifyData7TextWithMap,
  pruneBuildModules,
  uglifyBuildModules,
  type BuildOptimizationOptions,
  type BuildOptimizationOverride,
  type PruneOptimizationOptions,
} from "./optimizer";
import { analyzeDeclarationReachability } from "../analysis/declaration-reachability";
import {
  composeLineMaps,
  Data7SourceMapBuilder,
  identityLineMap,
  lineCountOf,
  shiftLineMapForInsert,
  writeData7SourceMapFiles,
  type Data7SymbolMapping,
} from "./source-map";
import { topologicalSortModulesByNamespaceDependency } from "./module-dependency-order";
import { BuildPipelineProfiler } from "./build-pipeline-profiler";

function collectOpenTypeParams(templates: readonly ExternalGenericTemplate[]): ReadonlySet<string> {
  const result = new Set<string>();
  for (const template of templates) {
    for (const typeParam of template.typeParams) {
      result.add(typeParam.toLowerCase());
    }
  }
  return result;
}

function hasOpenGenericTypeArgument(
  typeArgs: readonly string[],
  openTypeParams: ReadonlySet<string>,
): boolean {
  return typeArgs.some((typeArg) => {
    const lower = typeArg.toLowerCase();
    for (const openParam of openTypeParams) {
      if (new RegExp(`\\b${escapeRegExp(openParam)}\\b`, "i").test(lower)) return true;
    }
    return false;
  });
}

function simpleGenericTypeArgName(
  typeArg: string,
  homonymousSimpleNames?: ReadonlySet<string>,
): string {
  return flattenConcreteTypeArgName(typeArg, homonymousSimpleNames);
}

function genericInstantiationKey(request: RequestedGenericInstantiation): string {
  return `${request.templateName.toLowerCase()}<${request.typeArgs.map((arg) => arg.toLowerCase()).join(",")}>`;
}

function collectHomonymousTypeSimpleNames(indexer: WorkspaceSymbolIndexer): Set<string> {
  const namespacesBySimple = new Map<string, Set<string>>();
  for (const symbol of indexer.getAllSymbols()) {
    if (symbol.kind !== "class" && symbol.kind !== "structure" && symbol.kind !== "delegate") {
      continue;
    }
    if (!symbol.containerName || symbol.isSyntheticGenericInstantiation) continue;
    const simple = symbol.name.toLowerCase();
    let namespaces = namespacesBySimple.get(simple);
    if (!namespaces) {
      namespaces = new Set();
      namespacesBySimple.set(simple, namespaces);
    }
    namespaces.add(symbol.containerName.toLowerCase());
  }
  const homonyms = new Set<string>();
  for (const [simple, namespaces] of namespacesBySimple) {
    if (namespaces.size > 1) homonyms.add(simple);
  }
  return homonyms;
}

/**
 * Substitutes enclosing-template type parameters inside a collected (already
 * flattened) type argument. Exact matches keep identity (`TypeRow` → `TGridRow`);
 * flattened nested names also rewrite (`TTList_TypeRow` → `TTList_TGridRow`).
 * Underscore is treated as a delimiter so `T` does not match inside `Product`.
 */
function substituteFlatTypeArg(typeArg: string, paramToFlat: ReadonlyMap<string, string>): string {
  const exact = paramToFlat.get(typeArg.toLowerCase());
  if (exact !== undefined) return exact;
  let result = typeArg;
  for (const [fromLower, toFlat] of paramToFlat) {
    result = result.replace(
      new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(fromLower)}(?![A-Za-z0-9])`, "gi"),
      toFlat,
    );
  }
  return result;
}

interface NestedGenericTemplateUsages {
  readonly typeParams: readonly string[];
  readonly usages: Array<{
    readonly templateName: string;
    readonly typeArgs: readonly string[];
  }>;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isGenericTypeArgumentSymbol(symbol: SymbolInfo): boolean {
  if (symbol.isSyntheticGenericInstantiation) return false;
  if (!symbol.containerName) return false;
  return symbol.kind === "class" || symbol.kind === "structure" || symbol.kind === "delegate";
}

function pickHomonymForGenericArgument(
  candidates: readonly SymbolInfo[],
  contextFileUri: string,
  indexer: WorkspaceSymbolIndexer,
): SymbolInfo | undefined {
  if (candidates.length === 0) return undefined;
  if (candidates.length === 1) return candidates[0];
  if (!contextFileUri) return undefined;

  const sameFile = candidates.filter((symbol) => symbol.fileUri === contextFileUri);
  if (sameFile.length >= 1) return sameFile[0];

  const fileSym = indexer.getFileSymbols(contextFileUri);
  if (!fileSym) return undefined;
  for (const imported of fileSym.imports) {
    const hit = candidates.find(
      (symbol) => symbol.containerName?.toLowerCase() === imported.toLowerCase(),
    );
    if (hit) return hit;
  }
  const declaredNs = fileSym.symbols.find((symbol) => symbol.kind === "namespace");
  if (!declaredNs) return undefined;
  return candidates.find(
    (symbol) => symbol.containerName?.toLowerCase() === declaredNs.name.toLowerCase(),
  );
}

function qualifyGenericTypeArgument(
  typeArg: string,
  contextFileUri: string,
  indexer: WorkspaceSymbolIndexer,
  homonymousSimpleNames?: ReadonlySet<string>,
): string {
  const trimmed = typeArg.trim();
  if (!trimmed || trimmed.includes(".")) return typeArg;
  if (BUILDER_PRIMITIVE_TYPE_NAMES.has(trimmed.toLowerCase())) return typeArg;

  const candidates = indexer.getSymbolsByName(trimmed).filter(isGenericTypeArgumentSymbol);
  const picked = pickHomonymForGenericArgument(candidates, contextFileUri, indexer);
  if (picked?.containerName) return `${picked.containerName}.${trimmed}`;

  if (!contextFileUri && homonymousSimpleNames?.has(trimmed.toLowerCase())) {
    return typeArg;
  }

  const symbol = indexer.findSymbolByName(trimmed, contextFileUri);
  if (!symbol?.containerName) return typeArg;
  if (!isGenericTypeArgumentSymbol(symbol)) return typeArg;
  return `${symbol.containerName}.${trimmed}`;
}

function qualifyClassGenericTypeReference(
  typeRef: TypeReference,
  indexer: WorkspaceSymbolIndexer,
  contextFileUri?: string,
): TypeReference {
  const qualifiedName = qualifyGenericTypeArgument(typeRef.name, contextFileUri ?? "", indexer);
  return {
    kind: "TypeReference",
    name: qualifiedName,
    typeArguments: typeRef.typeArguments.map((arg) =>
      qualifyClassGenericTypeReference(arg, indexer, contextFileUri),
    ),
  };
}

function qualifyClassGenericMethodRequests(
  requests: readonly ClassGenericMethodRequest[],
  indexer: WorkspaceSymbolIndexer,
): ClassGenericMethodRequest[] {
  return requests.map((request) => ({
    ...request,
    ownerConcreteArgs: request.ownerConcreteArgs.map((typeRef) =>
      qualifyClassGenericTypeReference(typeRef, indexer),
    ),
    methodConcreteArgs: request.methodConcreteArgs.map((typeRef) =>
      qualifyClassGenericTypeReference(typeRef, indexer),
    ),
  }));
}

const BUILDER_PRIMITIVE_TYPE_NAMES = new Set([
  "boolean",
  "byte",
  "currency",
  "date",
  "double",
  "integer",
  "long",
  "single",
  "string",
  "tdatetime",
  "variant",
  "void",
]);

export interface BuildProjectOptions {
  readonly vscodeLoggerFilePath?: string;
  readonly sugarOptions?: SugarEngineOptions;
  readonly genericsEnabled?: boolean;
  /** Host kill-switch for stack-trace support. Default true when omitted. */
  readonly stackTraceEnabled?: boolean;
  /** F5 uses `source`; final build / DevStudio use `generated`. */
  readonly stackTraceLocationMode?: StackTraceLocationMode;
  /** Host switch for rewriting global `Print(...)` calls to `mod_logger`. Default true when omitted. */
  readonly interceptPrintEnabled?: boolean;
  readonly optimizationOptions?: BuildOptimizationOptions;
  readonly optimizationOverride?: BuildOptimizationOverride;
  readonly isExcluded?: (filePath: string) => boolean;
  readonly onWarning?: (message: string) => void;
  readonly validateTranspiled?: (
    sources: readonly TranspiledBuildSource[],
    indexer: WorkspaceSymbolIndexer,
  ) => void;
  /**
   * Conjunto de caminhos absolutos dos arquivos `.bas` atualmente abertos no
   * editor. Quando fornecido, apenas os módulos cujo arquivo consta nesse
   * conjunto serão marcados com `<Aberto>true</Aberto>` no XML de saída.
   * Se ausente, o campo `aberto` do `modulesMetadata` existente é preservado
   * (ou `false` para módulos novos).
   */
  readonly openEditorPaths?: ReadonlySet<string>;
}

export interface TranspiledBuildSource {
  readonly fileUri: string;
  readonly code: string;
}

interface CachedTranspileEntry {
  readonly sourceHash: string;
  readonly contextHash: string;
  readonly result: TranspileResult;
}

const transpileCache = new Map<string, CachedTranspileEntry>();

function sha1(text: string): string {
  return crypto.createHash("sha1").update(text).digest("hex");
}

function stableJson(value: unknown): string {
  if (value === undefined) return '"__undefined__"';
  if (typeof value === "function" || typeof value === "symbol") {
    return JSON.stringify(String(value));
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(value);
  }
  return result;
}

function withStackTraceFile(
  ctx: TranspileContext,
  filePath: string,
  moduleName: string,
  wrapPrincipal: boolean,
): TranspileContext {
  if (!ctx.stackTrace) return ctx;
  return {
    ...ctx,
    stackTrace: {
      ...ctx.stackTrace,
      sourceFilePath: filePath,
      moduleName,
      wrapPrincipal,
    },
  };
}

function cloneTranspileResult(result: TranspileResult): TranspileResult {
  return {
    code: result.code,
    diagnostics: [...result.diagnostics],
    ...(result.lineMap ? { lineMap: [...result.lineMap] } : {}),
    ...(result.usedSugars ? { usedSugars: new Set(result.usedSugars) } : {}),
  };
}

/**
 * Packages a workspace tree (`src/Principal.bas`, modules under `src/**`, optional
 * `data7_modules/`) into a single `.7Proj` XML container.
 *
 * XML emission goes through {@link escapeXml} (data7_domain.mdc requires escaping
 * `&`, `<`, `>`, `"`, `'`). GUIDs are produced by {@link generateProjectGuid}
 * (`crypto.randomUUID`). Comment stripping reuses {@link DependencyScanner.stripComments}
 * — never re-implement it locally.
 */
export class Builder {
  public static __resetBuildCacheForTests(): void {
    transpileCache.clear();
  }

  private static optimizeCode(
    code: string,
    optimizationOptions: BuildOptimizationOptions,
    stripCommentsEnabled: boolean,
  ): string {
    return this.optimizeCodeWithMap(code, optimizationOptions, stripCommentsEnabled).code;
  }

  private static optimizeCodeWithMap(
    code: string,
    optimizationOptions: BuildOptimizationOptions,
    stripCommentsEnabled: boolean,
  ): { readonly code: string; readonly lineMap: number[] } {
    return minifyData7TextWithMap(code, {
      enabled: optimizationOptions.minify.enabled,
      stripComments: stripCommentsEnabled,
      collapseWhitespace: optimizationOptions.minify.collapseWhitespace,
    });
  }

  private static getDirsRecursive(dir: string): string[] {
    let results: string[] = [];
    if (!fs.existsSync(dir)) return results;
    const list = fs.readdirSync(dir);
    for (const file of list) {
      const filePath = path.join(dir, file);
      const stat = fs.statSync(filePath);
      if (stat.isDirectory()) {
        results.push(filePath);
        results = results.concat(this.getDirsRecursive(filePath));
      }
    }
    return results;
  }

  /**
   * Case-insensitive identity for virtual-folder relative paths.
   * Windows (and default macOS) treat `src/Modules` and `src/modules` as the
   * same directory; without normalizing, the builder would keep both entries
   * from metadata and then create a second tree from the on-disk casing.
   */
  private static folderPathKey(relPath: string): string {
    if (!relPath || relPath === "." || relPath === "") return "";
    return relPath
      .replace(/[/\\]+/g, "/")
      .replace(/^\/+|\/+$/g, "")
      .toLowerCase();
  }

  /**
   * `.7Proj` module tags and `modulesMetadata` are keyed by the `.bas` basename.
   * Duplicate basenames in different folders silently collapse content (last-write-wins)
   * while still emitting two XML tags — fail fast instead.
   */
  private static assertUniqueModuleBasenames(
    filePaths: readonly string[],
    workspaceDir: string,
  ): void {
    const firstPathByBase = new Map<string, string>();
    for (const filePath of filePaths) {
      const baseName = path.basename(filePath, path.extname(filePath));
      if (baseName.toLowerCase() === "principal") continue;
      const key = baseName.toLowerCase();
      const previous = firstPathByBase.get(key);
      if (previous !== undefined) {
        const relPrevious = path.relative(workspaceDir, previous) || previous;
        const relCurrent = path.relative(workspaceDir, filePath) || filePath;
        throw new Error(
          `Módulo duplicado "${baseName}": o nome do arquivo .bas deve ser único em todo o projeto ` +
            `(é a chave do módulo no .7Proj).\n` +
            `  - ${relPrevious}\n` +
            `  - ${relCurrent}\n` +
            `Renomeie um dos arquivos. Namespaces parciais usam basenames distintos ` +
            `(ex.: mod_entry.1.bas e mod_entry.2.bas) com o mesmo Namespace.`,
        );
      }
      firstPathByBase.set(key, filePath);
    }
  }

  /**
   * Builds a {@link TranspileContext} backed by a detached indexer scoped to
   * THIS build. Using a detached indexer (instead of the extension singleton)
   * guarantees that build-time pre-indexing does not leak into the live
   * `WorkspaceSymbolIndexer.getInstance()` consumed by providers, and that
   * the build sees a deterministic snapshot built only from files actually
   * on disk under `srcDir` + `data7ModulesDir`.
   */
  private static buildTranspileContext(
    srcDir: string,
    data7ModulesDir: string,
    options: BuildProjectOptions,
    pruneOptions?: PruneOptimizationOptions,
  ): { transpileCtx: TranspileContext; indexer: WorkspaceSymbolIndexer } {
    const indexer = WorkspaceSymbolIndexer.createDetached();
    const isExcluded = options.isExcluded ?? (() => false);
    const onWarning = options.onWarning ?? (() => undefined);
    BuildPipelineProfiler.measure("index", () => {
      this.preIndexDirectory(indexer, srcDir, isExcluded, onWarning);
      if (fs.existsSync(data7ModulesDir)) {
        this.preIndexDirectory(indexer, data7ModulesDir, isExcluded, onWarning);
      }
    });
    const genericsEnabled = options.genericsEnabled !== false;
    const externalGenericTemplates = genericsEnabled
      ? this.collectExternalGenericTemplates(indexer)
      : [];
    const liveNamespacesForGenerics =
      genericsEnabled && pruneOptions?.enabled
        ? BuildPipelineProfiler.measure("live-namespaces", () =>
            this.collectLiveNamespacesForGenericDiscovery(
              indexer,
              pruneOptions,
              srcDir,
              options.sugarOptions,
            ),
          )
        : undefined;
    const homonymousGenericTypeNames = genericsEnabled
      ? collectHomonymousTypeSimpleNames(indexer)
      : undefined;
    const requestedGenericInstantiations = genericsEnabled
      ? BuildPipelineProfiler.measure("collect-generics", () =>
          this.collectRequestedGenericInstantiations(
            indexer,
            externalGenericTemplates,
            liveNamespacesForGenerics,
            srcDir,
            homonymousGenericTypeNames,
          ),
        )
      : [];
    const requestedClassGenericMethods = genericsEnabled
      ? BuildPipelineProfiler.measure("collect-generics", () =>
          this.collectRequestedClassGenericMethods(
            indexer,
            srcDir,
            externalGenericTemplates,
            requestedGenericInstantiations,
            homonymousGenericTypeNames,
          ),
        )
      : [];
    const transpileCtx = {
      detectEnumerable: (typeName: string, preferredElementType?: string) =>
        detectEnumerable(
          typeName,
          (t) => TypeResolver.getAllMembersForType(t, indexer),
          preferredElementType,
        ),
      isTypeDescendantOf: (typeName: string, baseTypeName: string) =>
        TypeResolver.isSubclassOf(typeName, baseTypeName, indexer),
      resolveTypeKind: (typeName: string): MetaTypeKind | undefined =>
        this.resolveTypeKind(typeName, indexer),
      resolveTypeImport: (typeName: string, usageFileUri?: string) =>
        this.resolveTypeImport(typeName, indexer, usageFileUri),
      qualifyTypeArgument: (typeName: string, usageFileUri?: string) =>
        qualifyGenericTypeArgument(
          typeName,
          usageFileUri ?? "",
          indexer,
          homonymousGenericTypeNames,
        ),
      resolveGlobalSymbolType: (name: string, argumentCount: number) =>
        indexer.findSymbolByName(name)?.type ??
        lookupSystemByName(name).find(
          (symbol) =>
            !symbol.containerName &&
            (!symbol.parameters || symbol.parameters.length === argumentCount),
        )?.type,
      resolveMemberType: (typeName: string, name: string, argumentCount: number) =>
        TypeResolver.findMember(typeName, name, indexer, argumentCount)?.type,
      resolveGlobalSignature: (name: string, argumentCount: number) => {
        const symbol =
          indexer.findSymbolByName(name) ??
          lookupSystemByName(name).find(
            (candidate) =>
              !candidate.containerName &&
              (!candidate.parameters || candidate.parameters.length === argumentCount),
          );
        return symbol
          ? {
              type: symbol.type,
              typeParameters: symbol.genericTypeParameters,
              parameters: symbol.parameters?.map((parameter) => ({
                name: parameter.name,
                type: parameter.type,
                isByRef: parameter.isByRef,
              })),
            }
          : undefined;
      },
      resolveMemberSignature: (typeName: string, name: string, argumentCount: number) => {
        const symbol = TypeResolver.findMember(typeName, name, indexer, argumentCount);
        return symbol
          ? {
              type: symbol.type,
              typeParameters: symbol.genericTypeParameters,
              parameters: symbol.parameters?.map((parameter) => ({
                name: parameter.name,
                type: parameter.type,
                isByRef: parameter.isByRef,
              })),
            }
          : undefined;
      },
      resolveDelegateSignature: (delegateType: string) => {
        const name = delegateType.replace(/<.*>$/, "");
        const symbol =
          indexer.getSymbolsByName(name).find((candidate) => candidate.kind === "delegate") ??
          lookupSystemByName(name).find((candidate) => candidate.kind === "delegate");
        return symbol
          ? {
              type: symbol.type,
              typeParameters: symbol.genericTypeParameters,
              parameters: symbol.parameters?.map((parameter) => ({
                name: parameter.name,
                type: parameter.type,
                isByRef: parameter.isByRef,
              })),
            }
          : undefined;
      },
      resolveListElementType: (typeName: string) =>
        TypeResolver.resolveListElementType(typeName, indexer),
      externalGenericTemplates,
      requestedGenericInstantiations,
      requestedClassGenericMethods,
      homonymousGenericTypeNames,
      genericsEnabled,
      sugarOptions: options.sugarOptions,
      rewritePrintToLogger: options.interceptPrintEnabled !== false,
      stackTrace: options.stackTraceLocationMode
        ? {
            locationMode: options.stackTraceLocationMode,
            sourceFilePath: "",
            moduleName: "",
            wrapPrincipal: false,
          }
        : undefined,
    };
    return { transpileCtx, indexer };
  }

  /**
   * Namespaces that enabled sugars will reference after transpile, even when
   * the pre-transpile Principal closure does not mention them. `logger-print`
   * rewrites `Print` to qualified `mod_logger.Printe` without `Imports`, so
   * reachability on the original source never marks `mod_logger` live — yet
   * that module's `TTList<LogTransport>` must still be requested.
   */
  private static sugarRuntimeNamespacesForGenericDiscovery(
    sugarOptions?: SugarEngineOptions,
  ): readonly string[] {
    const engine = new SugarEngine(sugarOptions);
    const namespaces: string[] = [];
    if (engine.isEnabled(LOGGER_PRINT_SUGAR_ID) || engine.isEnabled(STACK_TRACE_SUGAR_ID)) {
      namespaces.push("mod_logger");
    }
    if (engine.isEnabled(STACK_TRACE_SUGAR_ID)) {
      namespaces.push("StackTrace");
    }
    return namespaces;
  }

  /**
   * Pre-transpile principal-closure of namespaces used to gate generic
   * instantiation discovery when prune is enabled. Without this, unused
   * dependency modules still request `TTList_MyGridRow`-style monomorphs that
   * survive in `mod_tlist` after their type-arg types are pruned.
   *
   * Only the workspace `src/Principal.bas` is treated as the entry Principal.
   * Dependency packages often ship their own `Principal.bas` (tests/demos);
   * naming those "Principal" would steal the reachability seed and mark unused
   * dependency namespaces as live.
   */
  private static collectLiveNamespacesForGenericDiscovery(
    indexer: WorkspaceSymbolIndexer,
    pruneOptions: PruneOptimizationOptions,
    srcDir: string,
    sugarOptions?: SugarEngineOptions,
  ): ReadonlySet<string> | undefined {
    const srcDirNormalized = path.resolve(srcDir).toLowerCase();
    const inputs: {
      moduleName: string;
      fileUri: string;
      code: string;
    }[] = [];
    for (const fileSyms of indexer.getAllFileSymbols()) {
      const resolvedPath = path.resolve(fileSyms.filePath);
      const basename = path.basename(resolvedPath, path.extname(resolvedPath));
      if (!basename) continue;
      const underSrc = resolvedPath.toLowerCase().startsWith(srcDirNormalized + path.sep);
      const isWorkspacePrincipal = underSrc && basename.toLowerCase() === "principal";
      // Unique module keys for non-entry files; only the workspace Principal keeps
      // the canonical name so reachability seeds Main from the real project entry.
      const moduleName = isWorkspacePrincipal
        ? "Principal"
        : path
            .relative(path.resolve(srcDir, ".."), resolvedPath)
            .replace(/\\/g, "/")
            .replace(/\.bas$/i, "") || basename;
      inputs.push({
        moduleName,
        fileUri: fileSyms.fileUri,
        code: fileSyms.content,
      });
    }
    if (inputs.length === 0) return undefined;

    const analysis = analyzeDeclarationReachability(inputs, {
      alwaysInclude: pruneOptions.alwaysInclude,
      remove: pruneOptions.remove,
      allowPartialParse: true,
    });
    if (analysis.skippedDueToParseErrors) {
      // Fail open: keep previous discovery behaviour rather than under-monomorphizing.
      return undefined;
    }
    const live = new Set(analysis.live.namespaces);
    for (const namespaceName of this.sugarRuntimeNamespacesForGenericDiscovery(sugarOptions)) {
      live.add(namespaceName.toLowerCase());
    }
    return live;
  }

  private static fileContributesGenericDiscovery(
    fileSyms: FileSymbols,
    liveNamespaces: ReadonlySet<string> | undefined,
    srcDir?: string,
  ): boolean {
    if (!liveNamespaces) return true;
    const resolvedPath = path.resolve(fileSyms.filePath);
    if (srcDir) {
      const srcDirNormalized = path.resolve(srcDir).toLowerCase();
      const basename = path.basename(resolvedPath, path.extname(resolvedPath));
      const underSrc = resolvedPath.toLowerCase().startsWith(srcDirNormalized + path.sep);
      // Only the project's own Principal — never a dependency's Principal.bas.
      if (underSrc && basename.toLowerCase() === "principal") return true;
    }
    for (const symbol of fileSyms.symbols) {
      if (symbol.kind === "namespace" && liveNamespaces.has(symbol.name.toLowerCase())) {
        return true;
      }
    }
    return false;
  }

  private static resolveTypeKind(
    typeName: string,
    indexer: WorkspaceSymbolIndexer,
  ): MetaTypeKind | undefined {
    const trimmed = typeName.trim();
    if (!trimmed) return undefined;
    const withoutGeneric = trimmed.replace(/<[^>]*>/g, "").trim();
    const simple = withoutGeneric.includes(".")
      ? withoutGeneric.slice(withoutGeneric.lastIndexOf(".") + 1)
      : withoutGeneric;
    if (!simple) return undefined;

    if (TypeResolver.findDelegateSymbol(simple, indexer)) return "Delegate";

    const classLike =
      TypeResolver.findClassSymbol(simple, indexer) ??
      TypeResolver.findClassSymbol(withoutGeneric, indexer);
    if (classLike?.kind === "delegate") return "Delegate";
    if (classLike?.kind === "structure") return "Structure";
    if (classLike?.kind === "enum") return "Enum";
    if (classLike?.kind === "class") return "Class";

    const enumHit = indexer
      .getSymbolsByName(simple)
      .find((symbol) => symbol.kind === "enum" && indexer.isFileValid(symbol.fileUri));
    if (enumHit) return "Enum";

    return undefined;
  }

  private static resolveTypeImport(
    typeName: string,
    indexer: WorkspaceSymbolIndexer,
    usageFileUri?: string,
  ): string | undefined {
    const trimmed = typeName.trim();
    if (!trimmed) return undefined;

    const simpleName = trimmed.includes(".")
      ? trimmed.substring(trimmed.lastIndexOf(".") + 1)
      : trimmed;
    if (BUILDER_PRIMITIVE_TYPE_NAMES.has(simpleName.toLowerCase())) return undefined;

    const primary = this.namespaceContainerOf(
      indexer.findSymbolByName(simpleName, usageFileUri),
      indexer,
    );
    if (primary) return primary;

    for (const candidate of indexer.getSymbolsByName(simpleName)) {
      const ns = this.namespaceContainerOf(candidate, indexer);
      if (ns) return ns;
    }

    if (trimmed.includes(".")) {
      const qualifier = trimmed.substring(0, trimmed.lastIndexOf("."));
      if (this.containerIsDeclaredNamespace(qualifier, indexer)) return qualifier;
    }

    // Flat monomorphs (`TTList_Foo`) may not be indexed yet when a usage file is
    // transpiled; fall back to the open template's namespace (`TTList` → mod_tlist).
    const lower = simpleName.toLowerCase();
    for (const candidate of indexer.getAllSymbols()) {
      if (candidate.isSyntheticGenericInstantiation) continue;
      if (candidate.kind !== "class" && candidate.kind !== "delegate") continue;
      if (!candidate.genericTypeParameters || candidate.genericTypeParameters.length === 0) {
        continue;
      }
      if (!candidate.containerName) continue;
      if (!this.containerIsDeclaredNamespace(candidate.containerName, indexer)) continue;
      if (lower.startsWith(`${candidate.name.toLowerCase()}_`)) {
        return candidate.containerName;
      }
    }
    return undefined;
  }

  /**
   * Import targets are namespaces. Synthetic members of a monomorph
   * (`TTList_TCampoValue.Find`) store the flat class name in `containerName`;
   * that string is not a namespace and must not become `Imports`.
   */
  private static namespaceContainerOf(
    symbol: SymbolInfo | undefined,
    indexer: WorkspaceSymbolIndexer,
  ): string | undefined {
    if (!symbol?.containerName) return undefined;
    if (symbol.kind !== "class" && symbol.kind !== "structure" && symbol.kind !== "delegate") {
      return undefined;
    }
    if (!this.containerIsDeclaredNamespace(symbol.containerName, indexer)) return undefined;
    return symbol.containerName;
  }

  private static containerIsDeclaredNamespace(
    containerName: string,
    indexer: WorkspaceSymbolIndexer,
  ): boolean {
    return indexer.getSymbolsByName(containerName).some((symbol) => symbol.kind === "namespace");
  }

  private static collectExternalGenericTemplates(
    indexer: WorkspaceSymbolIndexer,
  ): ExternalGenericTemplate[] {
    const byName = new Map<string, ExternalGenericTemplate>();
    for (const sym of indexer.getAllSymbols()) {
      if (sym.isSyntheticGenericInstantiation) continue;
      if (sym.kind !== "class" && sym.kind !== "delegate" && sym.kind !== "method") {
        continue;
      }
      if (!sym.genericTypeParameters || sym.genericTypeParameters.length === 0) continue;
      const key = sym.name.toLowerCase();
      const kind =
        sym.kind === "method" ? "method" : sym.kind === "delegate" ? "delegate" : "class";
      const previous = byName.get(key);
      if (previous && previous.kind !== "method") continue;
      if (previous?.kind === "method" && kind === "method") continue;
      byName.set(key, { name: sym.name, typeParams: sym.genericTypeParameters, kind });
    }
    return [...byName.values()];
  }

  private static collectRequestedGenericInstantiations(
    indexer: WorkspaceSymbolIndexer,
    externalGenericTemplates: readonly ExternalGenericTemplate[],
    liveNamespaces?: ReadonlySet<string>,
    srcDir?: string,
    homonymousSimpleNames?: ReadonlySet<string>,
  ): RequestedGenericInstantiation[] {
    const requests: RequestedGenericInstantiation[] = [];
    const seen = new Set<string>();
    const nestedByTemplate = new Map<string, NestedGenericTemplateUsages>();
    const workspaceTemplateNames = new Set(
      externalGenericTemplates.map((template) => template.name.toLowerCase()),
    );
    const openTypeParams = collectOpenTypeParams(externalGenericTemplates);
    const analysisTemplates = externalGenericTemplates.map((template) => ({
      kind: "class" as const,
      name: template.name,
      typeParams: template.typeParams,
      line: 0,
    }));

    for (const fileSyms of indexer.getAllFileSymbols()) {
      const contributes = this.fileContributesGenericDiscovery(fileSyms, liveNamespaces, srcDir);
      const declaresGenericTemplate = fileSyms.symbols.some(
        (symbol) => (symbol.genericTypeParameters?.length ?? 0) > 0,
      );
      if (!contributes && !declaresGenericTemplate) continue;

      const ctx = collectGenericsContext(fileSyms.content, {
        externalTemplates: analysisTemplates,
      });
      this.recordNestedGenericUsages(ctx, nestedByTemplate);

      if (!contributes) continue;
      for (const usage of ctx.usages) {
        if (!workspaceTemplateNames.has(usage.templateName.toLowerCase())) continue;
        if (hasOpenGenericTypeArgument(usage.typeArgs, openTypeParams)) continue;
        const qualifiedTypeArgs = usage.typeArgs.map((typeArg) =>
          qualifyGenericTypeArgument(typeArg, fileSyms.fileUri, indexer, homonymousSimpleNames),
        );
        const key = `${usage.templateName.toLowerCase()}<${qualifiedTypeArgs.map((arg) => arg.toLowerCase()).join(",")}>`;
        if (seen.has(key)) continue;
        seen.add(key);
        requests.push({
          templateName: usage.templateName,
          typeArgs: qualifiedTypeArgs,
          flatTypeArgs: qualifiedTypeArgs.map((typeArg) =>
            simpleGenericTypeArgName(typeArg, homonymousSimpleNames),
          ),
        });
      }
    }

    return this.closeNestedGenericInstantiations(
      requests,
      nestedByTemplate,
      workspaceTemplateNames,
      openTypeParams,
      indexer,
      homonymousSimpleNames,
    );
  }

  private static recordNestedGenericUsages(
    ctx: GenericsContext,
    nestedByTemplate: Map<string, NestedGenericTemplateUsages>,
  ): void {
    for (const usage of ctx.usages) {
      const enclosing = usage.enclosingTemplateName;
      if (!enclosing) continue;
      const enclosingKey = enclosing.toLowerCase();
      const enclosingTemplate = ctx.templates.get(enclosingKey);
      if (!enclosingTemplate || enclosingTemplate.typeParams.length === 0) continue;

      let entry = nestedByTemplate.get(enclosingKey);
      if (!entry) {
        entry = { typeParams: enclosingTemplate.typeParams, usages: [] };
        nestedByTemplate.set(enclosingKey, entry);
      }
      entry.usages.push({
        templateName: usage.templateName,
        typeArgs: usage.typeArgs,
      });
    }
  }

  /**
   * When `TTMatrix<TGridRow>` is requested, also request nested generics from
   * the template body (`TTList<TypeRow>` → `TTList<TGridRow>`). Cross-file
   * templates such as `TTList` are only materialized via this global queue.
   */
  private static closeNestedGenericInstantiations(
    seeds: readonly RequestedGenericInstantiation[],
    nestedByTemplate: ReadonlyMap<string, NestedGenericTemplateUsages>,
    workspaceTemplateNames: ReadonlySet<string>,
    openTypeParams: ReadonlySet<string>,
    indexer: WorkspaceSymbolIndexer,
    homonymousSimpleNames?: ReadonlySet<string>,
  ): RequestedGenericInstantiation[] {
    const worklist: RequestedGenericInstantiation[] = [...seeds];
    const seen = new Set(seeds.map(genericInstantiationKey));

    for (let index = 0; index < worklist.length && index < MAX_INSTANTIATIONS; index++) {
      const request = worklist[index];
      if (!request) continue;
      const nested = nestedByTemplate.get(request.templateName.toLowerCase());
      if (!nested) continue;
      if (nested.typeParams.length !== request.typeArgs.length) continue;

      const flats =
        request.flatTypeArgs ??
        request.typeArgs.map((typeArg) => simpleGenericTypeArgName(typeArg, homonymousSimpleNames));
      if (flats.length !== nested.typeParams.length) continue;

      const paramToQualified = new Map<string, string>();
      const paramToFlat = new Map<string, string>();
      for (let paramIndex = 0; paramIndex < nested.typeParams.length; paramIndex++) {
        const paramName = nested.typeParams[paramIndex];
        const qualifiedArg = request.typeArgs[paramIndex];
        const flatArg = flats[paramIndex];
        if (!paramName || !qualifiedArg || !flatArg) continue;
        paramToQualified.set(paramName.toLowerCase(), qualifiedArg);
        paramToFlat.set(
          paramName.toLowerCase(),
          simpleGenericTypeArgName(qualifiedArg, homonymousSimpleNames),
        );
      }

      for (const usage of nested.usages) {
        if (!workspaceTemplateNames.has(usage.templateName.toLowerCase())) continue;
        const substFlats = usage.typeArgs.map((typeArg) =>
          substituteFlatTypeArg(typeArg, paramToFlat),
        );
        if (hasOpenGenericTypeArgument(substFlats, openTypeParams)) continue;

        const qualifiedTypeArgs = usage.typeArgs.map((typeArg, argIndex) => {
          const exact = paramToQualified.get(typeArg.toLowerCase());
          if (exact !== undefined) return exact;
          const substFlat = substFlats[argIndex] ?? typeArg;
          return qualifyGenericTypeArgument(substFlat, "", indexer, homonymousSimpleNames);
        });
        const nestedRequest: RequestedGenericInstantiation = {
          templateName: usage.templateName,
          typeArgs: qualifiedTypeArgs,
          flatTypeArgs: qualifiedTypeArgs.map((typeArg) =>
            simpleGenericTypeArgName(typeArg, homonymousSimpleNames),
          ),
        };
        const key = genericInstantiationKey(nestedRequest);
        if (seen.has(key)) continue;
        seen.add(key);
        worklist.push(nestedRequest);
      }
    }

    return worklist;
  }

  private static collectRequestedClassGenericMethods(
    indexer: WorkspaceSymbolIndexer,
    srcDir: string,
    externalGenericTemplates: readonly ExternalGenericTemplate[],
    requestedGenericInstantiations: readonly RequestedGenericInstantiation[],
    homonymousSimpleNames?: ReadonlySet<string>,
  ): ClassGenericMethodRequest[] {
    const genericTemplateSources: string[] = [];
    for (const fileSyms of indexer.getAllFileSymbols()) {
      if (/\bClass\s+TTList\s*</i.test(fileSyms.content)) {
        genericTemplateSources.push(fileSyms.content);
      }
    }
    if (genericTemplateSources.length === 0) return [];

    const usageSources: string[] = [];
    const srcDirNormalized = path.resolve(srcDir).toLowerCase();
    for (const fileSyms of indexer.getAllFileSymbols()) {
      let filePath: string;
      try {
        filePath = fileURLToPath(fileSyms.fileUri);
      } catch {
        continue;
      }
      if (!path.resolve(filePath).toLowerCase().startsWith(srcDirNormalized)) continue;
      if (!filePath.toLowerCase().endsWith(".bas")) continue;
      usageSources.push(fileSyms.content);
    }

    return qualifyClassGenericMethodRequests(
      GenericsMonomorphizer.collectWorkspaceClassGenericMethodRequests({
        externalTemplates: externalGenericTemplates,
        requestedInstantiations: requestedGenericInstantiations,
        homonymousTypeNames: homonymousSimpleNames,
        genericTemplateSources,
        usageSources,
      }),
      indexer,
    );
  }

  private static buildTranspileCacheContextHash(
    ctx: TranspileContext,
    indexer: WorkspaceSymbolIndexer,
  ): string {
    const publicSymbols = indexer
      .getAllSymbols()
      .filter((symbol) => !symbol.isPrivate)
      .map((symbol) => ({
        name: symbol.name,
        kind: symbol.kind,
        type: symbol.type,
        isShared: symbol.isShared,
        isProtected: symbol.isProtected,
        isConst: symbol.isConst,
        isReadOnly: symbol.isReadOnly,
        parameters: symbol.parameters,
        overloads: symbol.overloads,
        genericTypeParameters: symbol.genericTypeParameters,
        genericTypeConstraints: symbol.genericTypeConstraints,
        isSyntheticGenericInstantiation: symbol.isSyntheticGenericInstantiation,
        containerName: symbol.containerName,
        inheritsFrom: symbol.inheritsFrom,
        constraintName: symbol.constraintName,
        fileUri: symbol.fileUri,
      }))
      .sort((a, b) =>
        `${a.fileUri}:${a.containerName ?? ""}:${a.kind}:${a.name}`.localeCompare(
          `${b.fileUri}:${b.containerName ?? ""}:${b.kind}:${b.name}`,
        ),
      );

    return sha1(
      stableJson({
        genericsEnabled: ctx.genericsEnabled !== false,
        rewritePrintToLogger: ctx.rewritePrintToLogger !== false,
        sugarOptions: ctx.sugarOptions,
        externalGenericTemplates: [...(ctx.externalGenericTemplates ?? [])].sort((a, b) =>
          a.name.localeCompare(b.name),
        ),
        requestedGenericInstantiations: [...(ctx.requestedGenericInstantiations ?? [])].sort(
          (a, b) =>
            `${a.templateName}<${a.typeArgs.join(",")}>`.localeCompare(
              `${b.templateName}<${b.typeArgs.join(",")}>`,
            ),
        ),
        requestedClassGenericMethods: [...(ctx.requestedClassGenericMethods ?? [])].sort((a, b) =>
          `${a.ownerFlatName}.${a.methodFlatName}`.localeCompare(
            `${b.ownerFlatName}.${b.methodFlatName}`,
          ),
        ),
        publicSymbols,
        stackTrace: ctx.stackTrace,
      }),
    );
  }

  private static transpileWithCache(
    fileUri: string,
    code: string,
    ctx: TranspileContext,
    contextHash: string,
  ): TranspileResult {
    const sourceHash = sha1(code);
    const cacheKey = `${fileUri}\0${sourceHash}\0${contextHash}`;
    const t0 = BuildPipelineProfiler.isEnabled() ? performance.now() : 0;
    const cached = transpileCache.get(cacheKey);
    if (cached?.sourceHash === sourceHash && cached.contextHash === contextHash) {
      BuildPipelineProfiler.recordTranspileFile(fileUri, performance.now() - t0, true);
      return cloneTranspileResult(cached.result);
    }

    const result = BuildPipelineProfiler.measure("transpile", () =>
      SugarTranspiler.transpile(code, { ...ctx, usageFileUri: fileUri }),
    );
    transpileCache.set(cacheKey, {
      sourceHash,
      contextHash,
      result: cloneTranspileResult(result),
    });
    BuildPipelineProfiler.recordTranspileFile(fileUri, performance.now() - t0, false);
    return result;
  }

  private static preIndexDirectory(
    indexer: WorkspaceSymbolIndexer,
    dir: string,
    isExcluded: (filePath: string) => boolean,
    onWarning: (message: string) => void,
  ): void {
    if (!fs.existsSync(dir)) return;
    // Respect the user's `data7.exclude` patterns just like the live workspace
    // indexer does — otherwise files the user explicitly excluded (legacy
    // backups, generated stubs) would still inform the type resolver during
    // build and surface stale members.
    if (isExcluded(dir)) return;
    const list = fs.readdirSync(dir);
    for (const entry of list) {
      const full = path.join(dir, entry);
      if (isExcluded(full)) continue;
      const stat = fs.statSync(full);
      if (stat.isDirectory()) {
        this.preIndexDirectory(indexer, full, isExcluded, onWarning);
        continue;
      }
      const ext = path.extname(entry).toLowerCase();
      if (ext !== ".bas" && ext !== ".d7b") continue;
      try {
        const content = fs.readFileSync(full, "utf-8");
        const uri = pathToFileURL(full).toString();
        indexer.updateFileContent(uri, content);
      } catch (err: unknown) {
        onWarning(
          `Falha ao pré-indexar ${full} para o transpilador: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  /**
   * Reports `not-enumerable` diagnostics produced by {@link SugarTranspiler}
   * into the shared OutputChannel. The Builder stays pure (no `vscode.window`
   * UI here) — the editor-visible warning is owned by the linter rule in
   * `src/diagnostics/diagnostics.ts`.
   */
  private static reportSugarDiagnostics(
    fileLabel: string,
    diagnostics: readonly SugarDiagnostic[],
    onWarning: (message: string) => void,
  ): void {
    if (diagnostics.length === 0) return;
    for (const d of diagnostics) {
      onWarning(
        `Transpiler [${fileLabel}:${(d.line + 1).toString()}]: o tipo "${d.typeName}" ` +
          `não expõe o par Count + indexador esperado pelo "For Each".`,
      );
    }
  }

  public static buildProject(
    workspaceDir: string,
    outputFilePath: string,
    _sharedModulesDir?: string,
    options: BuildProjectOptions = {},
  ): string {
    const configPath = path.join(workspaceDir, PROJECT_CONFIG_FILENAME);
    const projectConfig = readProjectConfig(configPath);
    if (!projectConfig) {
      throw new Error("Configuração do projeto (data7.json) não encontrada no workspace.");
    }
    // The Builder needs the FULL ProjectMetadata shape (incl. virtualFolders +
    // modulesMetadata) which the narrowed snapshot does not own. Re-cast the
    // raw record for those fields — `narrow()` already validated the root
    // shape and basic fields above, so this cast is safe.
    const metadata = projectConfig.raw as unknown as ProjectMetadata;
    if (!metadata.virtualFolders) {
      metadata.virtualFolders = [];
    }
    if (!metadata.modulesMetadata) {
      metadata.modulesMetadata = {};
    }
    const srcDir = path.join(workspaceDir, "src");
    const data7ModulesDir = path.join(workspaceDir, "data7_modules");

    if (!fs.existsSync(srcDir)) {
      throw new Error("Pasta src/ não encontrada no workspace.");
    }

    const mainCodePath = path.join(srcDir, "Principal.bas");
    if (!fs.existsSync(mainCodePath)) {
      throw new Error("Código principal src/Principal.bas não encontrado.");
    }

    const stackTraceOn = projectConfig.stackTraceEnabled && (options.stackTraceEnabled ?? true);
    const interceptPrintOn = options.interceptPrintEnabled ?? true;
    const stackTraceLocationMode =
      options.stackTraceLocationMode ?? (options.vscodeLoggerFilePath ? "source" : "generated");
    const sugarOptions = sugarOptionsWithPrintInterception(
      sugarOptionsWithStackTrace(options.sugarOptions, stackTraceOn),
      interceptPrintOn,
    );
    let optimizationOptions =
      options.optimizationOptions ??
      resolveBuildOptimizationOptions(metadata, options.optimizationOverride);
    if (stackTraceOn) {
      optimizationOptions = {
        ...optimizationOptions,
        prune: {
          ...optimizationOptions.prune,
          alwaysInclude: uniqueStrings([...optimizationOptions.prune.alwaysInclude, "StackTrace"]),
        },
      };
    }
    const effectiveOptions: BuildProjectOptions = {
      ...options,
      sugarOptions,
      stackTraceLocationMode: stackTraceOn ? stackTraceLocationMode : undefined,
    };
    const stripComments = this.shouldStripComments(metadata, optimizationOptions);
    if (BuildPipelineProfiler.isEnabled()) {
      BuildPipelineProfiler.beginRun();
    }
    const { transpileCtx, indexer: buildIndexer } = this.buildTranspileContext(
      srcDir,
      data7ModulesDir,
      effectiveOptions,
      optimizationOptions.prune,
    );
    const transpileCacheContextHash = BuildPipelineProfiler.measure("context-hash", () =>
      this.buildTranspileCacheContextHash(transpileCtx, buildIndexer),
    );

    const globalUsedSugars = new Set<string>();

    const getFilesRecursive = (dir: string, ext: string): string[] => {
      let results: string[] = [];
      if (!fs.existsSync(dir)) return results;
      const list = fs.readdirSync(dir);
      for (const file of list) {
        const filePath = path.join(dir, file);
        const stat = fs.statSync(filePath);
        if (stat.isDirectory()) {
          results = results.concat(getFilesRecursive(filePath, ext));
        } else if (path.extname(file).toLowerCase() === ext) {
          results.push(filePath);
        }
      }
      return results;
    };

    const getVirtualRelPath = (relPath: string): string => {
      if (!relPath || relPath === "." || relPath === "") {
        return "";
      }
      const segments = relPath.split(/[/\\]/);
      if (segments.length >= 2 && segments[1] === "src") {
        segments.splice(1, 1);
      }
      return segments.join("/");
    };

    const getPhysicalPath = (virtualRelPath: string, wsDir: string): string => {
      const srcFolder = path.join(wsDir, "src");
      if (virtualRelPath.startsWith("data7_modules") || virtualRelPath === "data7_modules") {
        const segments = virtualRelPath.split(/[/\\]/);
        if (segments.length >= 2) {
          const moduleName = segments[1] ?? "";
          const rest = segments.slice(2);
          const physicalModuleDir = path.join(wsDir, "data7_modules", moduleName);
          if (rest.length > 0) {
            const srcPath = path.join(physicalModuleDir, "src");
            if (fs.existsSync(srcPath) && fs.statSync(srcPath).isDirectory()) {
              return path.join(physicalModuleDir, "src", ...rest);
            }
          }
          return physicalModuleDir;
        }
        return path.join(wsDir, virtualRelPath);
      }
      return path.join(srcFolder, virtualRelPath);
    };

    const srcFiles = BuildPipelineProfiler.measure("scan-files", () =>
      getFilesRecursive(srcDir, ".bas"),
    );
    const dependencyFilesForUniqueness = fs.existsSync(data7ModulesDir)
      ? BuildPipelineProfiler.measure("scan-files", () =>
          getFilesRecursive(data7ModulesDir, ".bas"),
        )
      : [];
    this.assertUniqueModuleBasenames([...srcFiles, ...dependencyFilesForUniqueness], workspaceDir);

    const localModulesCount = srcFiles.filter(
      (filePath) => path.basename(filePath, ".bas") !== "Principal",
    ).length;

    let dependencyModulesCount = 0;
    if (fs.existsSync(data7ModulesDir)) {
      dependencyModulesCount = BuildPipelineProfiler.measure(
        "scan-files",
        () =>
          getFilesRecursive(data7ModulesDir, ".bas").filter((filePath) => {
            const rawCode = fs.readFileSync(filePath, "utf-8");
            return this.extractDeclaredNamespacesFromCode(rawCode).length > 0;
          }).length,
      );
    }
    const totalModulesCount = localModulesCount + dependencyModulesCount;

    let rootFolder = metadata.virtualFolders.find(
      (f) => !f.pastaId && f.nome.startsWith("Unidades"),
    );
    const rootFolderId = rootFolder ? rootFolder.id : generateProjectGuid();

    const getVirtualFolderRelPath = (folderId: string): string => {
      const folder = metadata.virtualFolders.find((f) => f.id === folderId);
      if (!folder) return "";
      if (!folder.pastaId || folder.id === rootFolderId) return "";

      if (folder.nome === "data7_modules" && folder.pastaId === rootFolderId) {
        return "data7_modules";
      }

      const parentPath = getVirtualFolderRelPath(folder.pastaId);
      const sanitizedName = folder.nome.replace(/[\\/:*?"<>|]/g, "_");
      return parentPath ? path.join(parentPath, sanitizedName) : sanitizedName;
    };

    const activeFolders = metadata.virtualFolders.filter((folder) => {
      if (!folder.pastaId || folder.id === rootFolderId) return true;
      if (folder.nome === "data7_modules" && folder.pastaId === rootFolderId) {
        return fs.existsSync(data7ModulesDir);
      }
      const relPath = getVirtualFolderRelPath(folder.id);
      const physicalPath = getPhysicalPath(relPath, workspaceDir);
      return fs.existsSync(physicalPath) && fs.statSync(physicalPath).isDirectory();
    });

    const virtualFolders = [...activeFolders];
    if (!rootFolder) {
      rootFolder = {
        nome: `Unidades (${totalModulesCount})`,
        id: rootFolderId,
        pastaId: "",
        aberta: "Sim",
      };
      virtualFolders.push(rootFolder);
    } else {
      const idx = virtualFolders.findIndex((f) => f.id === rootFolderId);
      const found = idx !== -1 ? virtualFolders[idx] : undefined;
      if (found) {
        found.nome = `Unidades (${totalModulesCount})`;
      } else {
        rootFolder.nome = `Unidades (${totalModulesCount})`;
        virtualFolders.push(rootFolder);
      }
    }

    let data7ModulesFolderId: string | undefined;
    if (fs.existsSync(data7ModulesDir)) {
      const data7ModulesFolder = virtualFolders.find(
        (f) => f.nome === "data7_modules" && f.pastaId === rootFolderId,
      );
      data7ModulesFolderId = data7ModulesFolder?.id;
      if (!data7ModulesFolderId) {
        data7ModulesFolderId = generateProjectGuid();
        virtualFolders.push({
          nome: "data7_modules",
          id: data7ModulesFolderId,
          pastaId: rootFolderId,
          aberta: "Nao",
        });
      }
    }

    const physicalDirs = this.getDirsRecursive(srcDir);
    // Keys are normalized with folderPathKey() so Windows case variants collide.
    const foldersByPath = new Map<string, string>();
    const folderRelPathById = new Map<string, string>();

    const buildPathMap = (folderId: string): string => {
      const cached = folderRelPathById.get(folderId);
      if (cached !== undefined) return cached;
      const folder = virtualFolders.find((f) => f.id === folderId);
      if (!folder) return "";
      if (folder.id === rootFolderId) {
        foldersByPath.set("", folder.id);
        folderRelPathById.set(folder.id, "");
        return "";
      }
      const parentPath = buildPathMap(folder.pastaId);
      const sanitizedName = folder.nome.replace(/[\\/:*?"<>|]/g, "_");
      const fullPath = parentPath ? path.join(parentPath, sanitizedName) : sanitizedName;
      const key = this.folderPathKey(fullPath);
      // Prefer the first folder that claims a path; later case-variants are dropped below.
      if (!foldersByPath.has(key)) {
        foldersByPath.set(key, folder.id);
      }
      folderRelPathById.set(folder.id, fullPath);
      return fullPath;
    };
    virtualFolders.forEach((f) => buildPathMap(f.id));

    // Collapse case-variant duplicates left over from earlier builds / renames
    // (e.g. metadata "modules" + on-disk "Modules" both surviving existsSync).
    const discardedFolderIds = new Set<string>();
    const folderIdRemap = new Map<string, string>();
    for (const folder of virtualFolders) {
      if (folder.id === rootFolderId) continue;
      const relPath = folderRelPathById.get(folder.id) ?? buildPathMap(folder.id);
      const key = this.folderPathKey(relPath);
      const keptId = foldersByPath.get(key);
      if (keptId && keptId !== folder.id) {
        discardedFolderIds.add(folder.id);
        folderIdRemap.set(folder.id, keptId);
      }
    }
    if (discardedFolderIds.size > 0) {
      for (const folder of virtualFolders) {
        const remappedParent = folderIdRemap.get(folder.pastaId);
        if (remappedParent) {
          folder.pastaId = remappedParent;
        }
      }
      for (let i = virtualFolders.length - 1; i >= 0; i--) {
        const folder = virtualFolders[i];
        if (folder && discardedFolderIds.has(folder.id)) {
          virtualFolders.splice(i, 1);
          folderRelPathById.delete(folder.id);
        }
      }
    }

    const resolveFolderId = (relPath: string, fallbackId: string): string =>
      foldersByPath.get(this.folderPathKey(relPath)) ?? fallbackId;

    physicalDirs.forEach((dir) => {
      const relPath = path.relative(srcDir, dir);
      const key = this.folderPathKey(relPath);
      const existingId = foldersByPath.get(key);
      if (existingId) {
        const existing = virtualFolders.find((f) => f.id === existingId);
        if (existing) {
          // Sync display name to the casing reported by the filesystem.
          existing.nome = path.basename(relPath);
          folderRelPathById.set(existingId, relPath);
        }
        return;
      }

      const parentDir = path.dirname(relPath);
      let parentId = rootFolderId;
      if (parentDir !== "." && parentDir !== "") {
        parentId = resolveFolderId(parentDir, rootFolderId);
      }

      const newId = generateProjectGuid();
      const folderName = path.basename(relPath);
      virtualFolders.push({ nome: folderName, id: newId, pastaId: parentId, aberta: "Nao" });
      foldersByPath.set(key, newId);
      folderRelPathById.set(newId, relPath);
    });

    if (fs.existsSync(data7ModulesDir) && data7ModulesFolderId) {
      const depDirs = this.getDirsRecursive(data7ModulesDir);
      depDirs.forEach((dir) => {
        const relPath = path.relative(data7ModulesDir, dir);
        const virtualRelPath = getVirtualRelPath(relPath);
        const fullRelPath = path.join("data7_modules", virtualRelPath);
        const key = this.folderPathKey(fullRelPath);
        const existingId = foldersByPath.get(key);
        if (existingId) {
          const existing = virtualFolders.find((f) => f.id === existingId);
          if (existing && virtualRelPath) {
            existing.nome = path.basename(virtualRelPath);
            folderRelPathById.set(existingId, fullRelPath);
          }
          return;
        }

        const parentDir = path.dirname(fullRelPath);
        let parentId = data7ModulesFolderId;
        if (parentDir !== "data7_modules" && parentDir !== "") {
          parentId = resolveFolderId(parentDir, data7ModulesFolderId);
        }

        const newId = generateProjectGuid();
        const folderName = path.basename(virtualRelPath);
        virtualFolders.push({ nome: folderName, id: newId, pastaId: parentId, aberta: "Nao" });
        foldersByPath.set(key, newId);
        folderRelPathById.set(newId, fullRelPath);
      });
    }

    // 1. Transpile all code to collect used sugars
    const mainCodeRaw = fs.readFileSync(mainCodePath, "utf-8");
    const mainUri = pathToFileURL(mainCodePath).toString();
    const mainTranspiledRaw = this.transpileWithCache(
      mainUri,
      mainCodeRaw,
      withStackTraceFile(transpileCtx, mainCodePath, "Principal", true),
      transpileCacheContextHash,
    );
    const loggerRuntimeEnabled =
      interceptPrintOn && new SugarEngine(sugarOptions).isEnabled(LOGGER_PRINT_SUGAR_ID);
    const loggerInject = this.injectRuntimeLoggerConfig(
      mainTranspiledRaw.code,
      loggerRuntimeEnabled ? options.vscodeLoggerFilePath : undefined,
    );
    const mainTranspiled: TranspileResult = {
      ...mainTranspiledRaw,
      code: loggerInject.code,
      lineMap: shiftLineMapForInsert(
        mainTranspiledRaw.lineMap ?? identityLineMap(lineCountOf(mainTranspiledRaw.code)),
        loggerInject.insertAt,
        loggerInject.insertedLines,
      ),
    };
    if (mainTranspiled.usedSugars) {
      for (const s of mainTranspiled.usedSugars) globalUsedSugars.add(s);
    }

    interface TranspiledModule {
      name: string;
      fileUri: string;
      code: string;
      lineMap: number[];
      diagnostics: readonly SugarDiagnostic[];
      folderId: string;
      aberto: boolean;
      ordemAbertura: number;
    }
    const transpiledSrcModules: TranspiledModule[] = [];

    srcFiles.forEach((filePath) => {
      const filename = path.basename(filePath, ".bas");
      if (filename === "Principal") return;

      const relFileDir = path.relative(srcDir, path.dirname(filePath));
      const folderId = relFileDir ? resolveFolderId(relFileDir, rootFolderId) : rootFolderId;
      const rawCode = fs.readFileSync(filePath, "utf-8");
      const fileUri = pathToFileURL(filePath).toString();
      const transpiled = this.transpileWithCache(
        fileUri,
        rawCode,
        withStackTraceFile(transpileCtx, filePath, filename, false),
        transpileCacheContextHash,
      );
      if (transpiled.usedSugars) {
        for (const s of transpiled.usedSugars) globalUsedSugars.add(s);
      }

      const modulesMetadata = metadata.modulesMetadata as
        | Record<string, ModuleMetadata>
        | undefined;
      const existingMeta = modulesMetadata?.[filename];
      // When the caller provides the set of open editor paths, use it as the
      // source of truth for `aberto`. Normalize to lower-case for a
      // case-insensitive comparison that works correctly on Windows where
      // `vscode.Uri.fsPath` and `path.join` may differ in drive-letter casing.
      const normalizedFilePath = path.normalize(filePath).toLowerCase();
      const resolvedAberto =
        options.openEditorPaths != null
          ? options.openEditorPaths.has(normalizedFilePath)
          : (existingMeta?.aberto ?? false);
      const meta = existingMeta ?? {
        nome: filename,
        aberto: resolvedAberto,
        ordemAbertura: 0,
        pastaId: folderId,
      };

      transpiledSrcModules.push({
        name: filename,
        fileUri,
        code: transpiled.code,
        lineMap: transpiled.lineMap ?? identityLineMap(lineCountOf(transpiled.code)),
        diagnostics: transpiled.diagnostics,
        folderId,
        aberto: resolvedAberto,
        ordemAbertura: meta.ordemAbertura,
      });
    });

    const transpiledDepModules: {
      name: string;
      fileUri: string;
      code: string;
      lineMap: number[];
      diagnostics: readonly SugarDiagnostic[];
      folderId: string;
    }[] = [];

    if (fs.existsSync(data7ModulesDir) && data7ModulesFolderId) {
      const dependencyFiles = getFilesRecursive(data7ModulesDir, ".bas");
      if (dependencyFiles.length > 0) {
        dependencyFiles.forEach((filePath) => {
          const filename = path.basename(filePath, ".bas");
          const fileDir = path.dirname(filePath);
          const relFileDir = path.relative(data7ModulesDir, fileDir);
          const virtualRelDir = getVirtualRelPath(relFileDir);
          const virtualPath = virtualRelDir
            ? path.join("data7_modules", virtualRelDir)
            : "data7_modules";
          const folderId = resolveFolderId(virtualPath, data7ModulesFolderId!);

          let rawCode = fs.readFileSync(filePath, "utf-8");

          const declaredNamespaces = this.extractDeclaredNamespacesFromCode(rawCode);
          if (declaredNamespaces.length === 0) {
            return;
          }

          if (!rawCode.toLowerCase().includes("@module-imported")) {
            if (rawCode.toLowerCase().includes("@module")) {
              rawCode = rawCode.replace(/@module/i, "@Module-Imported");
            } else {
              rawCode = `'@Module-Imported\r\n` + rawCode;
            }
          }

          const fileUri = pathToFileURL(filePath).toString();
          const transpiled = this.transpileWithCache(
            fileUri,
            rawCode,
            withStackTraceFile(transpileCtx, filePath, filename, false),
            transpileCacheContextHash,
          );
          if (transpiled.usedSugars) {
            for (const s of transpiled.usedSugars) globalUsedSugars.add(s);
          }
          transpiledDepModules.push({
            name: filename,
            fileUri,
            code: transpiled.code,
            lineMap: transpiled.lineMap ?? identityLineMap(lineCountOf(transpiled.code)),
            diagnostics: transpiled.diagnostics,
            folderId,
          });
        });
      }
    }

    // 2. Resolve transitive sugar dependencies and their utility modules.
    const resolvedSugars = SugarRegistry.resolveDependencies(globalUsedSugars);
    const resolvedSugarUtilities = SugarRegistry.getUtilityModules(resolvedSugars);

    // 3. Prepare virtual sugar modules and the build compile list.
    interface ModuleData {
      name: string;
      code: string;
      folderId: string;
      aberto: boolean;
      ordemAbertura: number;
    }
    interface VirtualSugarModule {
      name: string;
      fileUri: string;
      code: string;
      lineMap: number[];
      folderId: string;
    }
    const modulesToCompile: ModuleData[] = [];
    const newModulesMetadata: Record<string, ModuleMetadata> = {};
    const virtualSugarModules: VirtualSugarModule[] = [];

    for (const utility of resolvedSugarUtilities) {
      const virtualSugarCode = utility.generateCode();
      const virtualSugarUri = `file:///synthetic/${utility.namespace}.bas`;
      virtualSugarModules.push({
        name: utility.namespace,
        fileUri: virtualSugarUri,
        code: virtualSugarCode,
        lineMap: identityLineMap(lineCountOf(virtualSugarCode)),
        folderId: rootFolderId,
      });
    }

    const onWarning = options.onWarning ?? (() => undefined);

    const codeByModuleName = new Map<string, string>();
    const lineMapByModuleName = new Map<string, number[]>();
    const fileUriByModuleName = new Map<string, string>();
    const excludedPrunedModules = new Set<string>();

    const seedModuleTrace = (
      moduleName: string,
      fileUri: string,
      code: string,
      lineMap: number[],
    ): void => {
      codeByModuleName.set(moduleName, code);
      lineMapByModuleName.set(moduleName, lineMap);
      fileUriByModuleName.set(moduleName, fileUri);
    };

    seedModuleTrace(
      "Principal",
      mainUri,
      mainTranspiled.code,
      mainTranspiled.lineMap ?? identityLineMap(lineCountOf(mainTranspiled.code)),
    );
    for (const m of virtualSugarModules) {
      seedModuleTrace(m.name, m.fileUri, m.code, m.lineMap);
    }
    for (const m of transpiledSrcModules) {
      seedModuleTrace(m.name, m.fileUri, m.code, m.lineMap);
    }
    for (const m of transpiledDepModules) {
      seedModuleTrace(m.name, m.fileUri, m.code, m.lineMap);
    }

    const composeModuleLineMap = (
      moduleName: string,
      passMap: readonly number[] | undefined,
    ): void => {
      if (!passMap) return;
      const previous = lineMapByModuleName.get(moduleName);
      if (!previous) {
        lineMapByModuleName.set(moduleName, [...passMap]);
        return;
      }
      lineMapByModuleName.set(moduleName, composeLineMaps(passMap, previous));
    };

    const optimizationModuleInputs = (): {
      readonly moduleName: string;
      readonly fileUri: string;
      readonly code: string;
    }[] => [
      {
        moduleName: "Principal",
        fileUri: mainUri,
        code: codeByModuleName.get("Principal") ?? mainTranspiled.code,
      },
      ...virtualSugarModules.map((m) => ({
        moduleName: m.name,
        fileUri: m.fileUri,
        code: codeByModuleName.get(m.name) ?? m.code,
      })),
      ...transpiledSrcModules.map((m) => ({
        moduleName: m.name,
        fileUri: m.fileUri,
        code: codeByModuleName.get(m.name) ?? m.code,
      })),
      ...transpiledDepModules.map((m) => ({
        moduleName: m.name,
        fileUri: m.fileUri,
        code: codeByModuleName.get(m.name) ?? m.code,
      })),
    ];

    if (optimizationOptions.prune.enabled) {
      const pruned = pruneBuildModules(optimizationModuleInputs(), optimizationOptions.prune);
      for (const [moduleName, code] of pruned.modules) {
        codeByModuleName.set(moduleName, code);
        composeModuleLineMap(moduleName, pruned.lineMaps?.get(moduleName));
      }
      for (const moduleName of pruned.excludedModuleNames) {
        excludedPrunedModules.add(moduleName);
        codeByModuleName.delete(moduleName);
        lineMapByModuleName.delete(moduleName);
      }
      if (pruned.report && pruned.report.warnings.length > 0) {
        for (const warning of pruned.report.warnings) {
          onWarning(warning);
        }
      }
      if (pruned.report && optimizationOptions.prune.report) {
        onWarning(
          `Prune: ${pruned.report.liveNamespaces.length} namespace(s) kept, ${pruned.report.excludedNamespaces.length} removed, ${pruned.report.excludedModules.length} module(s) dropped.`,
        );
      }
    }

    const pruneActive = optimizationOptions.prune.enabled;
    const moduleCode = (moduleName: string, fallback: string): string | undefined => {
      if (pruneActive && excludedPrunedModules.has(moduleName)) {
        return undefined;
      }
      const resolved = codeByModuleName.get(moduleName);
      if (resolved !== undefined) {
        return resolved;
      }
      if (pruneActive && moduleName.toLowerCase() !== "principal") {
        return undefined;
      }
      return fallback;
    };

    BuildPipelineProfiler.measure("reindex", () => {
      virtualSugarModules.forEach((m) => {
        buildIndexer.updateFileContent(m.fileUri, moduleCode(m.name, m.code) ?? "");
      });
      buildIndexer.updateFileContent(
        mainUri,
        moduleCode("Principal", mainTranspiled.code) ?? mainTranspiled.code,
      );
      transpiledSrcModules.forEach((m) => {
        buildIndexer.updateFileContent(m.fileUri, moduleCode(m.name, m.code) ?? "");
      });
      transpiledDepModules.forEach((m) => {
        buildIndexer.updateFileContent(m.fileUri, moduleCode(m.name, m.code) ?? "");
      });
    });

    BuildPipelineProfiler.measure("validate", () => {
      options.validateTranspiled?.(
        [
          {
            fileUri: mainUri,
            code: moduleCode("Principal", mainTranspiled.code) ?? mainTranspiled.code,
          },
          ...transpiledSrcModules
            .map((m) => ({ ...m, code: moduleCode(m.name, m.code) }))
            .filter((m): m is typeof m & { code: string } => m.code !== undefined),
          ...transpiledDepModules
            .map((m) => ({ ...m, code: moduleCode(m.name, m.code) }))
            .filter((m): m is typeof m & { code: string } => m.code !== undefined),
        ],
        buildIndexer,
      );
    });

    // 4. Report transpilation diagnostics and collect modules.
    //    Order: prune (above) → uglify → minify. Minify is last so
    //    `stripComments` cannot eat `@data7:keep-name` before rename, and so
    //    leftover optimizer directives are stripped from the emitted .7Proj.
    this.reportSugarDiagnostics("Principal.bas", mainTranspiled.diagnostics, onWarning);
    let mainCode = moduleCode("Principal", mainTranspiled.code) ?? mainTranspiled.code;

    virtualSugarModules.forEach((m) => {
      if (excludedPrunedModules.has(m.name)) return;
      const code = moduleCode(m.name, m.code);
      if (!code) return;
      modulesToCompile.push({
        name: m.name,
        code,
        folderId: m.folderId,
        aberto: false,
        ordemAbertura: 0,
      });
    });

    transpiledSrcModules.forEach((m) => {
      if (excludedPrunedModules.has(m.name)) return;
      this.reportSugarDiagnostics(`${m.name}.bas`, m.diagnostics, onWarning);
      const code = moduleCode(m.name, m.code);
      if (!code) return;

      newModulesMetadata[m.name] = {
        nome: m.name,
        aberto: m.aberto,
        ordemAbertura: m.ordemAbertura,
        pastaId: m.folderId,
      };

      modulesToCompile.push({
        name: m.name,
        code,
        folderId: m.folderId,
        aberto: m.aberto,
        ordemAbertura: m.ordemAbertura,
      });
    });

    transpiledDepModules.forEach((m) => {
      if (excludedPrunedModules.has(m.name)) return;
      this.reportSugarDiagnostics(`data7_modules/${m.name}.bas`, m.diagnostics, onWarning);
      const code = moduleCode(m.name, m.code);
      if (!code) return;
      modulesToCompile.push({
        name: m.name,
        code,
        folderId: m.folderId,
        aberto: false,
        ordemAbertura: 0,
      });
    });

    let uglifySymbols: readonly Data7SymbolMapping[] = [];
    if (optimizationOptions.uglify.enabled) {
      BuildPipelineProfiler.measure("uglify", () => {
        const uglifyInputs = [
          {
            moduleName: "Principal",
            fileUri: fileUriByModuleName.get("Principal") ?? mainUri,
            code: mainCode,
          },
          ...modulesToCompile.map((m) => ({
            moduleName: m.name,
            fileUri: fileUriByModuleName.get(m.name) ?? m.name,
            code: m.code,
          })),
        ];
        const uglified = uglifyBuildModules(uglifyInputs, optimizationOptions.uglify);
        mainCode = uglified.modules.get("Principal") ?? mainCode;
        composeModuleLineMap("Principal", uglified.lineMaps?.get("Principal"));
        for (const module of modulesToCompile) {
          const next = uglified.modules.get(module.name);
          if (next !== undefined) {
            module.code = next;
          }
          composeModuleLineMap(module.name, uglified.lineMaps?.get(module.name));
        }
        uglifySymbols = uglified.symbols ?? [];
      });
    }

    BuildPipelineProfiler.measure("minify", () => {
      const mainMinified = this.optimizeCodeWithMap(mainCode, optimizationOptions, stripComments);
      mainCode = mainMinified.code;
      composeModuleLineMap("Principal", mainMinified.lineMap);
      for (const module of modulesToCompile) {
        const minified = this.optimizeCodeWithMap(module.code, optimizationOptions, stripComments);
        module.code = minified.code;
        composeModuleLineMap(module.name, minified.lineMap);
      }
    });
    if (stackTraceOn && stackTraceLocationMode === "generated") {
      mainCode = rewriteGeneratedStackTraceLocations(mainCode, "Principal");
      for (const module of modulesToCompile) {
        module.code = rewriteGeneratedStackTraceLocations(module.code, module.name);
      }
    }
    // Order virtual folders: root first, data7_modules folder next, then the rest.
    const orderedFolders: VirtualFolder[] = [];
    const root = virtualFolders.find((f) => f.id === rootFolderId);
    if (root) orderedFolders.push(root);
    const d7Modules = virtualFolders.find(
      (f) => f.nome === "data7_modules" && f.pastaId === rootFolderId,
    );
    if (d7Modules) orderedFolders.push(d7Modules);
    virtualFolders.forEach((f) => {
      if (f.id !== rootFolderId && !(f.nome === "data7_modules" && f.pastaId === rootFolderId)) {
        orderedFolders.push(f);
      }
    });

    const sortedModulesToCompile = topologicalSortModulesByNamespaceDependency(
      modulesToCompile,
      onWarning,
    );
    BuildPipelineProfiler.measure("emit", () => {
      const xml = this.assembleXml(metadata, mainCode, orderedFolders, sortedModulesToCompile);

      const outputDir = path.dirname(outputFilePath);
      if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
      }
      fs.writeFileSync(outputFilePath, xml, "utf-8");

      if (optimizationOptions.sourceMap) {
        const mapBuilder = new Data7SourceMapBuilder();
        const emitModule = (moduleName: string, generatedCode: string): void => {
          mapBuilder.addLineMappings(
            moduleName,
            generatedCode,
            fileUriByModuleName.get(moduleName) ?? moduleName,
            lineMapByModuleName.get(moduleName),
          );
        };
        emitModule("Principal", mainCode);
        for (const module of sortedModulesToCompile) {
          emitModule(module.name, module.code);
        }
        for (const symbol of uglifySymbols) {
          mapBuilder.addSymbol(symbol);
        }
        writeData7SourceMapFiles(workspaceDir, outputFilePath, mapBuilder.build(outputFilePath));
      }

      metadata.virtualFolders = orderedFolders;
      metadata.modulesMetadata = newModulesMetadata;
      writeProjectConfig(configPath, metadata);
    });

    if (BuildPipelineProfiler.isEnabled()) {
      BuildPipelineProfiler.endRun();
    }
    return outputFilePath;
  }

  private static injectRuntimeLoggerConfig(
    code: string,
    vscodeLoggerFilePath?: string,
  ): { readonly code: string; readonly insertAt: number; readonly insertedLines: number } {
    if (!vscodeLoggerFilePath) {
      return { code, insertAt: 0, insertedLines: 0 };
    }

    const eol = code.includes("\r\n") ? "\r\n" : "\n";
    const lines = code.split(/\r?\n/);
    let insertIdx = 0;

    for (let i = 0; i < lines.length; i++) {
      if (/^\s*Imports\b/i.test(lines[i] ?? "")) {
        insertIdx = i + 1;
      }
    }

    const escapedPath = vscodeLoggerFilePath.replace(/"/g, '""');
    const injected: string[] = [`mod_logger.ConfigureVSCode("${escapedPath}")`];

    lines.splice(insertIdx, 0, ...injected);
    return {
      code: lines.join(eol),
      insertAt: insertIdx,
      insertedLines: injected.length,
    };
  }

  private static shouldStripComments(
    metadata: ProjectMetadata,
    optimizationOptions: BuildOptimizationOptions,
  ): boolean {
    if (optimizationOptions.minify.enabled) {
      return optimizationOptions.minify.stripComments;
    }
    return (
      metadata.build?.optimization?.minify === undefined && metadata.opcoes.stripComments === true
    );
  }

  /**
   * Extracts namespace names imported via `Imports <Name>` statements from
   * already-transpiled Data7 code. This is intentionally a lightweight regex
   * over trivia-level import directives — at this stage the code is transpiled
   * output and `Imports` is structurally unambiguous at the file level.
   */
  /**
   * Extracts namespace names declared via `Namespace <Name>` at the top level
   * of already-transpiled Data7 code.
   */
  private static extractDeclaredNamespacesFromCode(code: string): string[] {
    const namespaces: string[] = [];
    for (const line of code.split(/\r?\n/)) {
      const match = /^\s*Namespace\s+(\S+)/i.exec(line);
      if (match?.[1]) {
        namespaces.push(match[1].trim());
      }
    }
    return namespaces;
  }

  /**
   * Assembles the final XML using {@link escapeXml} for every interpolated text node.
   * Kept as a single method so all escaping decisions live in one place.
   */
  private static assembleXml(
    metadata: ProjectMetadata,
    mainCode: string,
    orderedFolders: VirtualFolder[],
    modulesToCompile: {
      name: string;
      code: string;
      folderId: string;
      aberto: boolean;
      ordemAbertura: number;
    }[],
  ): string {
    const parts: string[] = [];
    parts.push('<?xml version="1.0" encoding="UTF-8"?>');
    parts.push(
      `<Projeto_Data7 xmlns="http://www.se7esistemas.com.br/developer/2024" Version="${escapeXml(metadata.version)}" Language="${escapeXml(metadata.language)}" Type="Plugin" TargetPlataform="${escapeXml(metadata.targetPlatform)}">`,
    );
    parts.push("  <Opcoes>");
    parts.push(`    <Autor>${escapeXml(metadata.opcoes.autor)}</Autor>`);
    parts.push(`    <Versao>${escapeXml(metadata.opcoes.versao)}</Versao>`);
    parts.push(`    <Informacoes>${escapeXml(metadata.opcoes.informacoes)}</Informacoes>`);
    parts.push(`    <CodEmpresa>${metadata.opcoes.codEmpresa}</CodEmpresa>`);
    parts.push(`    <CodFilial>${metadata.opcoes.codFilial}</CodFilial>`);
    parts.push(`    <NomeUsuario>${escapeXml(metadata.opcoes.nomeUsuario)}</NomeUsuario>`);
    parts.push(`    <PreScript>${escapeXml(metadata.opcoes.preScript)}</PreScript>`);
    parts.push(
      `    <IdentificacaoBancoDados>${escapeXml(metadata.opcoes.identificacaoBancoDados)}</IdentificacaoBancoDados>`,
    );
    parts.push("  </Opcoes>");
    parts.push("  <Nome>Principal</Nome>");
    // ISO-8601 timestamp keeps round-trips deterministic across locales.
    parts.push(`  <Data>${new Date().toISOString()}</Data>`);
    parts.push(`  <Codigo>${escapeXml(mainCode)}</Codigo>`);
    parts.push("  <Aberto>true</Aberto>");
    parts.push("  <OrdemAbertura>0</OrdemAbertura>");
    parts.push("  <ItemAberto>0</ItemAberto>");

    parts.push("  <Pastas>");
    for (const f of orderedFolders) {
      parts.push("    <Pasta>");
      parts.push(`      <Nome>${escapeXml(f.nome)}</Nome>`);
      parts.push(`      <ID>${escapeXml(f.id)}</ID>`);
      parts.push(`      <PastaID>${escapeXml(f.pastaId)}</PastaID>`);
      parts.push(`      <Aberta>${escapeXml(f.aberta)}</Aberta>`);
      parts.push("    </Pasta>");
    }
    parts.push("  </Pastas>");

    parts.push("  <Modulos>");
    for (const m of modulesToCompile) {
      // Module tag names come from filenames (Principal.bas + siblings); they are
      // restricted to identifier characters at the source, so no escape is needed.
      parts.push(`    <${m.name}>`);
      parts.push(`      <Codigo>${escapeXml(m.code)}</Codigo>`);
      parts.push(`      <Aberto>${m.aberto}</Aberto>`);
      parts.push(`      <OrdemAbertura>${m.ordemAbertura}</OrdemAbertura>`);
      parts.push(`      <PastaID>${escapeXml(m.folderId)}</PastaID>`);
      parts.push(`    </${m.name}>`);
    }
    parts.push("  </Modulos>");
    parts.push("</Projeto_Data7>");

    return parts.join("\n") + "\n";
  }
}

// Re-export shared metadata types for callers that previously imported from `builder.ts`.
export type { ProjectMetadata, VirtualFolder, ModuleMetadata } from "./project-metadata";
