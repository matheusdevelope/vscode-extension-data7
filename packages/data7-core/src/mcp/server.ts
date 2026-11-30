/**
 * MCP server entry point — Model Context Protocol surface for AI agents
 * (Cursor / Claude Desktop / Continue) that want structured context about
 * Data7 Basic.
 *
 * The binary is compiled by `tsc` to `out/mcp/server.js` and then bundled
 * by `esbuild` (npm run mcp:bundle) into `out/mcp/server.bundled.js`,
 * which is the single file copied by `MCPService.installMcpServer` to
 * `context.globalStorageUri/mcp/`.
 *
 * Transport: stdio. CLI flags:
 *   --standalone        (default) read snapshots via stdin only.
 *   --workspace=<path>  preload .bas files from the workspace into a
 *                       detached WorkspaceSymbolIndexer (M3+).
 *   --docs-root=<path>  override the auto-detected `docs/` location.
 *
 * Architectural constraints (MCP-001):
 *  - This file MUST NOT import "vscode" directly.
 *  - This file MUST NOT import providers/, services/, or extension.ts.
 *  - Shared core modules use `src/platform/vscode-api.ts`, whose default
 *    implementation is pure and does not require the VS Code extension host.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { registerLanguageChapters } from "./resources/language-chapters";
import { registerSystemLibrary } from "./resources/system-library";
import { registerExamples } from "./resources/examples";
import { registerDiagnosticCodes } from "./resources/diagnostic-codes";
import { registerIdioms } from "./resources/idioms";
import { registerRealProject } from "./resources/real-project";
import { registerOfficial } from "./resources/official";
import { registerGuide } from "./resources/guide";
import { registerMeta } from "./resources/meta";
import { registerModulesCatalog } from "./resources/modules";
import { registerSearchSymbol } from "./tools/search-symbol";
import { registerDescribeSymbol } from "./tools/describe-symbol";
import { registerSearchExamples } from "./tools/search-examples";
import { registerGetCanonicalExample } from "./tools/get-canonical-example";
import { registerGetOfficialExample } from "./tools/get-official-example";
import { registerListDiagnosticCodes } from "./tools/list-diagnostic-codes";
import { registerListSugar } from "./tools/list-sugar";
import { registerListControls } from "./tools/list-controls";
import { registerTranspileBas } from "./tools/transpile-bas";
import { registerLintBas } from "./tools/lint-bas";
import { registerLintProject } from "./tools/lint-project";
import { registerRunProject } from "./tools/run-project";
import { registerSuggestImport } from "./tools/suggest-import";
import { registerListModules } from "./tools/list-modules";
import { registerInstallModules } from "./tools/install-modules";
import { registerModuleSkeleton } from "./prompts/module-skeleton";
import { registerTEnumPattern } from "./prompts/tenum-pattern";
import { registerTypedRecordList } from "./prompts/typed-recordlist";
import { registerArrayListCollection } from "./prompts/array-list-collection";
import { registerFormSkeleton } from "./prompts/form-skeleton";
import {
  createEmptyIndexer,
  loadWorkspaceIntoIndexer,
  refreshWorkspaceInIndexer,
} from "./runtime/workspace-loader";
import { MCP_SERVER_INSTRUCTIONS } from "./instructions";
import { getServerVersion, setDocsRootOverride } from "./utils/paths";
import type { WorkspaceSymbolIndexer } from "../analysis/symbol-indexer";
import {
  createNodeAnalysisHost,
  installAnalysisHost,
  workspaceFolderFromPath,
} from "../analysis/analysis-host";
import { setExtensionRootOverride, setRepoBasPathOverride } from "../infra/extension-paths";
import { resolveExtensionSettingsFilePath } from "../infra/extension-settings";
import * as fs from "node:fs";
import * as path from "node:path";

interface CliOptions {
  readonly standalone: boolean;
  readonly workspace?: string;
  readonly docsRoot?: string;
  readonly settings?: string;
}

function parseCliArgs(argv: readonly string[]): CliOptions {
  let standalone = true;
  let workspace: string | undefined;
  let docsRoot: string | undefined;
  let settings: string | undefined;
  for (const arg of argv) {
    if (arg === "--standalone") standalone = true;
    else if (arg.startsWith("--workspace=")) {
      workspace = arg.slice("--workspace=".length);
      standalone = false;
    } else if (arg.startsWith("--docs-root=")) {
      docsRoot = arg.slice("--docs-root=".length);
    } else if (arg.startsWith("--settings=")) {
      settings = arg.slice("--settings=".length);
    }
  }
  return { standalone, workspace, docsRoot, settings };
}

export interface BuildServerOptions {
  /** Optional workspace path. When provided, M3 tools see a preloaded indexer. */
  readonly workspacePath?: string;
  /** Optional path to the IDE `extension-settings.json` file. */
  readonly settingsPath?: string;
  /** Enables IDE globalStorage auto-discovery when `settingsPath` is omitted (CLI mode). */
  readonly discoverIdeSettingsFallback?: boolean;
}

/**
 * Builds the server with every Resource / Tool / Prompt registered. Kept
 * separate from `main()` so tests can spin up the server in-process and
 * inspect its capabilities without going through stdio.
 */
export function buildServer(options: BuildServerOptions = {}): {
  server: McpServer;
  counts: { resources: number; tools: number; prompts: number };
  indexer: WorkspaceSymbolIndexer;
} {
  const resolvedSettings = resolveExtensionSettingsFilePath({
    explicitPath: options.settingsPath,
    scriptPath: process.argv[1],
    discoverIdeFallback: options.discoverIdeSettingsFallback,
  });
  if (resolvedSettings) {
    const siblingRepoDir = path.join(path.dirname(resolvedSettings), "repository");
    if (fs.existsSync(siblingRepoDir)) {
      setRepoBasPathOverride(siblingRepoDir);
    }
  }

  installAnalysisHost(
    createNodeAnalysisHost({
      workspaceFolders: options.workspacePath
        ? [workspaceFolderFromPath(options.workspacePath)]
        : undefined,
      settingsPath: resolvedSettings,
      discoverIdeSettingsFallback: options.discoverIdeSettingsFallback,
      log: (level, message, err) => {
        if (level === "error") {
          process.stderr.write(
            `[data7-mcp] ${message}${err !== undefined ? ` ${String(err)}` : ""}\n`,
          );
        }
      },
    }),
  );

  const server = new McpServer(
    {
      name: "data7-mcp",
      version: getServerVersion(),
    },
    {
      capabilities: {
        resources: {},
        tools: {},
        prompts: {},
      },
      instructions: MCP_SERVER_INSTRUCTIONS,
    },
  );

  // Build the shared detached indexer once and share it across tools.
  // - With `--workspace=<path>`, preload every `.bas` so lint/transpile
  //   can resolve cross-file Imports/types.
  // - Without `--workspace`, start empty; the agent supplies snippets
  //   inline through `lint_bas` / `lint_project`.
  const indexer = options.workspacePath
    ? loadWorkspaceIntoIndexer(options.workspacePath).indexer
    : createEmptyIndexer();

  // Resources (12). Order is purely cosmetic.
  registerLanguageChapters(server);
  registerSystemLibrary(server);
  registerExamples(server);
  registerDiagnosticCodes(server);
  registerIdioms(server);
  registerRealProject(server);
  registerOfficial(server);
  registerGuide(server);
  registerModulesCatalog(server, { getWorkspacePath: () => options.workspacePath });

  // Tools — lookup + executable + suggest_import + list_controls + modules + run.
  registerSearchSymbol(server);
  registerDescribeSymbol(server);
  registerSearchExamples(server);
  registerGetCanonicalExample(server);
  registerGetOfficialExample(server);
  registerListDiagnosticCodes(server);
  registerListSugar(server);
  registerListControls(server);
  registerTranspileBas(server, { getIndexer: () => indexer });
  registerLintBas(server, {
    getIndexer: () => indexer,
    getWorkspacePath: () => options.workspacePath,
  });
  registerLintProject(server, {
    getWorkspacePath: () => options.workspacePath,
    getIndexer: () => indexer,
  });
  registerRunProject(server, { getWorkspacePath: () => options.workspacePath });
  registerSuggestImport(server, { getIndexer: () => indexer });
  registerListModules(server, { getWorkspacePath: () => options.workspacePath });
  registerInstallModules(server, {
    getWorkspacePath: () => options.workspacePath,
    refreshWorkspace: (targetPath) => refreshWorkspaceInIndexer(indexer, targetPath),
  });

  // Prompts (5 templates).
  registerModuleSkeleton(server);
  registerTEnumPattern(server);
  registerArrayListCollection(server);
  registerTypedRecordList(server);
  registerFormSkeleton(server);

  const RESOURCE_COUNT = 12;
  const TOOL_COUNT = 15;
  const PROMPT_COUNT = 5;
  // `registerMeta` last so it can carry the final capability counts.
  registerMeta(server, {
    resourceCount: RESOURCE_COUNT,
    toolCount: TOOL_COUNT,
    promptCount: PROMPT_COUNT,
  });

  return {
    server,
    counts: {
      resources: RESOURCE_COUNT,
      tools: TOOL_COUNT,
      prompts: PROMPT_COUNT,
    },
    indexer,
  };
}

export async function main(argv: readonly string[]): Promise<void> {
  const cli = parseCliArgs(argv);
  const docsRoot = cli.docsRoot ?? process.env.DATA7_DOCS_ROOT;
  if (cli.docsRoot) setDocsRootOverride(cli.docsRoot);
  if (docsRoot) {
    const extRoot = path.resolve(docsRoot, "..");
    if (fs.existsSync(path.join(extRoot, "core_modules"))) {
      setExtensionRootOverride(extRoot);
    }
  }
  void cli.standalone;

  const { server } = buildServer({
    workspacePath: cli.workspace,
    settingsPath: cli.settings,
    discoverIdeSettingsFallback: true,
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

// `require.main === module` guard so test code can import this file
// without spinning up stdio.

const isDirectInvocation = require.main === module;
if (isDirectInvocation) {
  main(process.argv.slice(2)).catch((err: unknown) => {
    // Log to stderr — stdout is reserved for the MCP transport.
    process.stderr.write(`[data7-mcp] fatal: ${String(err)}\n`);
    process.exit(1);
  });
}
