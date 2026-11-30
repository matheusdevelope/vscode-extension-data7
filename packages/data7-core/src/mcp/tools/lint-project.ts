/**
 * Tool `data7_lint_project` — lints a Data7 project directly from disk
 * (full project, a partial list of real file paths, or inline content overlays)
 * using the production `DiagnosticsLinter` with full `src/` and `data7_modules/`
 * symbol indexing.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { WorkspaceSymbolIndexer } from "../../analysis/symbol-indexer";
import { lintWorkspaceProject } from "../../workspace/workspace-linter";
import { resolveWorkspaceDir } from "../utils/modules-catalog";

export interface LintProjectToolDeps {
  readonly getWorkspacePath: () => string | undefined;
  readonly getIndexer: () => WorkspaceSymbolIndexer;
}

export function registerLintProject(server: McpServer, deps: LintProjectToolDeps): void {
  server.registerTool(
    "data7_lint_project",
    {
      title: "Lintar projeto Data7 (completo, parcial por path ou snapshot)",
      description:
        "Executa o linter Data7 sobre o projeto inteiro ou um subconjunto de arquivos reais em disco (indexando automaticamente `src/` e `data7_modules/`), sem precisar enviar o conteúdo dos arquivos. Também aceita overlays `{ path, content }` em memória quando necessário.",
      inputSchema: {
        workspacePath: z
          .string()
          .optional()
          .describe(
            "Raiz do projeto Data7 contendo `data7.json`. Opcional quando o servidor iniciou com `--workspace=<caminho>` ou quando `files` contém caminhos reais dentro do projeto.",
          ),
        files: z
          .array(
            z.union([
              z.string().min(1),
              z.object({
                path: z
                  .string()
                  .min(1)
                  .describe("Caminho relativo ao workspace ou absoluto do arquivo `.bas`/`.d7b`."),
                content: z
                  .string()
                  .optional()
                  .describe("Conteúdo opcional em memória; quando omitido, lê direto do disco."),
              }),
            ]),
          )
          .optional()
          .describe(
            "Opcional. Omita para lintar todo o projeto; ou informe paths reais (ex.: ['src/services/auth.bas']) para lint parcial com contexto completo de `src/` e `data7_modules/`.",
          ),
        includeUnusedCode: z
          .boolean()
          .optional()
          .describe(
            "Quando true, inclui avisos `unused-code` via análise de alcançabilidade a partir de Principal (padrão: true no lint completo, false no lint parcial).",
          ),
        syncDependencies: z
          .boolean()
          .optional()
          .describe(
            "Quando true, sincroniza dependências declaradas em `data7.json` para `data7_modules/` antes de lintar.",
          ),
        severityFilter: z
          .enum(["all", "error", "warning"])
          .optional()
          .describe(
            "Filtra severidade retornada ('all' padrão, 'error' apenas erros, 'warning' erros+avisos).",
          ),
        maxDiagnostics: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Limite opcional de diagnósticos detalhados retornados no JSON."),
      },
    },
    async (args) => {
      const explicitOrDefaultWorkspace = resolveWorkspaceDir(
        args.workspacePath,
        deps.getWorkspacePath(),
      );
      const hasInlineContent = Boolean(
        args.files?.some((item) => typeof item !== "string" && item.content !== undefined),
      );
      const hasFilePaths = Boolean(args.files && args.files.length > 0);

      if (!explicitOrDefaultWorkspace && !hasInlineContent && !hasFilePaths) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  error:
                    "Informe `workspacePath`, passe `files` com caminhos reais dentro do projeto Data7, ou inicie o servidor MCP com `--workspace=<caminho>`.",
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      const result = await lintWorkspaceProject({
        workspacePath: explicitOrDefaultWorkspace,
        files: args.files,
        indexer: deps.getIndexer(),
        includeUnusedCode: args.includeUnusedCode,
        syncDependencies: args.syncDependencies,
        severityFilter: args.severityFilter,
        maxDiagnostics: args.maxDiagnostics,
      });

      if (!result.workspacePath && !hasInlineContent) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  error:
                    "Não foi possível localizar um projeto Data7 (`data7.json`) a partir dos argumentos informados.",
                  missingFiles: result.missingFiles,
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );
}
