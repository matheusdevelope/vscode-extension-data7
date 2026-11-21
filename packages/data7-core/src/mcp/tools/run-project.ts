/**
 * Tool `data7_run_project` — runs the full VS Code `F5` workflow
 * (dependency sync → pre-run linter → `.data7/run/<proj>.run.7Proj` build →
 * `Executor.exe` launch → captured stdout/stderr, compiler errors, and
 * `.data7/logs/vscode-executor.log` output).
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import {
  DEFAULT_RUN_TIMEOUT_MS,
  MAX_RUN_TIMEOUT_MS,
  runData7Project,
} from "../../workspace/project-runner";
import { resolveWorkspaceDir } from "../utils/modules-catalog";

export interface RunProjectToolDeps {
  readonly getWorkspacePath: () => string | undefined;
}

export function registerRunProject(server: McpServer, deps: RunProjectToolDeps): void {
  server.registerTool(
    "data7_run_project",
    {
      title: "Executar projeto Data7 (fluxo F5) e ler output",
      description:
        "Executa o fluxo completo do F5 do VS Code: sincroniza `data7_modules/`, valida com o linter, compila `.data7/run/<nome>.run.7Proj` com as configurações da extensão (`interceptPrint`, `generics`, `sugars`, `stackTrace`), dispara o `Executor.exe` e retorna stdout/stderr, erros de compilação do Data7 e logs do `mod_logger`.",
      inputSchema: {
        workspacePath: z
          .string()
          .optional()
          .describe(
            "Raiz do projeto Data7 contendo `data7.json`. Opcional quando o servidor MCP iniciou com `--workspace=<caminho>`.",
          ),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .max(MAX_RUN_TIMEOUT_MS)
          .optional()
          .describe(
            `Tempo máximo de execução em ms antes de encerrar o processo (padrão ${DEFAULT_RUN_TIMEOUT_MS}, máximo ${MAX_RUN_TIMEOUT_MS}).`,
          ),
        syncDependencies: z
          .boolean()
          .optional()
          .describe(
            "Quando true (padrão), sincroniza dependências de `data7.json` antes do build.",
          ),
        skipLint: z
          .boolean()
          .optional()
          .describe("Quando true, pula o gate inicial do linter antes de empacotar e executar."),
        interceptPrint: z
          .boolean()
          .optional()
          .describe(
            "Sobrescreve opcionalmente a configuração `features.language.interceptPrint` durante este run.",
          ),
        executorPath: z
          .string()
          .optional()
          .describe(
            "Caminho opcional para `Executor.exe` (usa as configurações da extensão por padrão).",
          ),
        connectionId: z
          .string()
          .optional()
          .describe(
            "ID opcional da conexão de banco de dados (sobrescreve `data7.json`/configuração).",
          ),
        companyCode: z.number().int().optional().describe("Código opcional da empresa (`-e`)."),
        branchCode: z.number().int().optional().describe("Código opcional da filial (`-f`)."),
        userName: z.string().optional().describe("Usuário opcional (`-u`)."),
      },
    },
    async (args) => {
      const targetWorkspace = resolveWorkspaceDir(args.workspacePath, deps.getWorkspacePath());
      if (!targetWorkspace) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  status: "config_error",
                  ok: false,
                  error:
                    "Diretório do projeto Data7 não informado ou inexistente. Informe `workspacePath` ou inicie o servidor MCP com `--workspace=<caminho>`.",
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      const result = await runData7Project({
        workspacePath: targetWorkspace,
        timeoutMs: args.timeoutMs,
        syncDependencies: args.syncDependencies,
        skipLint: args.skipLint,
        interceptPrint: args.interceptPrint,
        executorPath: args.executorPath,
        connectionId: args.connectionId,
        companyCode: args.companyCode,
        branchCode: args.branchCode,
        userName: args.userName,
      });

      return {
        isError: result.status === "config_error",
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );
}
