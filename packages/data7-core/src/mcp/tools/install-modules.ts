/**
 * Tool `data7_install_modules` — installs one or more external Data7 modules
 * (local or online) into the target project by updating `data7.json#dependencies`,
 * syncing `data7_modules/` (including transitive dependencies and `README.md`),
 * and refreshing the MCP workspace symbol indexer.
 */
import * as fs from "fs";
import * as path from "path";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { ManifestRegistry } from "../../modules/manifest-registry";
import { ModuleOrchestrator } from "../../modules/module-orchestrator";
import { RepositoryQueryService } from "../../modules/repository-query-service";
import { resolveWorkspaceDir } from "../utils/modules-catalog";

export interface RegisterInstallModulesDeps {
  readonly getWorkspacePath: () => string | undefined;
  readonly refreshWorkspace: (workspacePath: string) => number;
}

function collectInstalledReadmePaths(workspaceDir: string): string[] {
  const modulesRoot = path.join(workspaceDir, "data7_modules");
  if (!fs.existsSync(modulesRoot)) {
    return [];
  }
  const found: string[] = [];
  try {
    for (const entry of fs.readdirSync(modulesRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      for (const readmeName of ["README.md", "readme.md"]) {
        const candidate = path.join(modulesRoot, entry.name, readmeName);
        if (fs.existsSync(candidate)) {
          found.push(`data7_modules/${entry.name}/${readmeName}`);
          break;
        }
      }
    }
  } catch {
    // Ignore directory read errors.
  }
  return found.sort((a, b) => a.localeCompare(b));
}

export function registerInstallModules(server: McpServer, deps: RegisterInstallModulesDeps): void {
  server.registerTool(
    "data7_install_modules",
    {
      title: "Instalar módulos externos no projeto Data7",
      description:
        "Instala um ou mais módulos externos (locais ou online) no projeto Data7: atualiza `data7.json#dependencies`, sincroniza `data7_modules/` (com dependências transitivas e `README.md`) e reindexa os símbolos no servidor MCP.",
      inputSchema: {
        modules: z
          .array(z.string().min(1))
          .min(1)
          .describe("Lista com os nomes dos módulos a instalar (ex.: ['mod_json', 'core_http'])."),
        workspacePath: z
          .string()
          .optional()
          .describe(
            "Caminho da raiz do projeto Data7 contendo `data7.json`. Opcional quando o servidor MCP já iniciou com `--workspace=<caminho>`.",
          ),
        refreshCatalog: z
          .boolean()
          .optional()
          .describe(
            "Quando true, força revalidação do catálogo online antes de resolver os módulos.",
          ),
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

      const manifestPath = path.join(targetWorkspace, ManifestRegistry.FILENAME);
      if (!fs.existsSync(manifestPath)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  error: `Arquivo '${ManifestRegistry.FILENAME}' não encontrado em '${targetWorkspace}'.`,
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      try {
        if (args.refreshCatalog) {
          await RepositoryQueryService.listOnlineModuleEntries(true);
        }

        const result = await ModuleOrchestrator.installModules(targetWorkspace, args.modules);
        const reindexedFiles = deps.refreshWorkspace(targetWorkspace);
        const readmePaths = collectInstalledReadmePaths(targetWorkspace);

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  workspacePath: targetWorkspace,
                  installed: result.installed,
                  synced: result.synced,
                  missing: result.missing,
                  reindexedFiles,
                  readmePaths,
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({ workspacePath: targetWorkspace, error: message }, null, 2),
            },
          ],
        };
      }
    },
  );
}
