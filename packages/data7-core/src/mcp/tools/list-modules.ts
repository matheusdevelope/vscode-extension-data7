/**
 * Tool `data7_list_modules` — queries available shared Data7 modules
 * (local private repository + online GitHub releases) with their `README.md`
 * contracts, filtering by keyword, source, or uninstalled status.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { buildMcpModulesCatalog } from "../utils/modules-catalog";

export interface RegisterListModulesDeps {
  readonly getWorkspacePath: () => string | undefined;
}

export function registerListModules(server: McpServer, deps: RegisterListModulesDeps): void {
  server.registerTool(
    "data7_list_modules",
    {
      title: "Listar e buscar módulos externos disponíveis (locais e online)",
      description:
        "Lista módulos compartilhados disponíveis nos repositórios local e online com versão, status de instalação no projeto atual e contrato README.md completo, permitindo buscar por palavra-chave ou filtrar módulos ainda não instalados.",
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe(
            "Filtro opcional por texto (case-insensitive) aplicado no nome do módulo e no conteúdo do README.md.",
          ),
        source: z
          .enum(["all", "local", "online"])
          .optional()
          .describe("Filtra a origem dos módulos ('all' por padrão, 'local' ou 'online')."),
        onlyNotInstalled: z
          .boolean()
          .optional()
          .describe(
            "Quando true, retorna apenas módulos ainda não instalados no projeto (requer data7.json no workspace).",
          ),
        includeReadme: z
          .boolean()
          .optional()
          .describe(
            "Quando true (padrão), inclui o conteúdo completo do README.md de cada módulo.",
          ),
        refresh: z
          .boolean()
          .optional()
          .describe(
            "Quando true, revalida imediatamente o catálogo online no GitHub (via ETag) antes de listar.",
          ),
        workspacePath: z
          .string()
          .optional()
          .describe(
            "Caminho da raiz do projeto Data7 (contendo data7.json). Opcional se o servidor iniciou com --workspace.",
          ),
      },
    },
    async (args) => {
      const payload = await buildMcpModulesCatalog({
        explicitWorkspacePath: args.workspacePath,
        defaultWorkspacePath: deps.getWorkspacePath(),
        query: args.query,
        source: args.source,
        onlyNotInstalled: args.onlyNotInstalled,
        includeReadme: args.includeReadme,
        refresh: args.refresh,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      };
    },
  );
}
