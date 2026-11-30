/**
 * Resource family `data7://modules/*` — surfaces available external Data7
 * modules (local private repository + online GitHub releases) along with
 * their installation status in the active workspace and `README.md` contracts.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";

import { buildMcpModulesCatalog, readSingleModuleReadme } from "../utils/modules-catalog";

export interface RegisterModulesCatalogDeps {
  readonly getWorkspacePath: () => string | undefined;
}

export function registerModulesCatalog(server: McpServer, deps: RegisterModulesCatalogDeps): void {
  server.registerResource(
    "data7-modules-catalog",
    "data7://modules/catalog",
    {
      title: "Catálogo de módulos externos disponíveis (locais e online)",
      description:
        "Lista todos os módulos compartilhados disponíveis para instalação (locais e online), indicando versão, status no projeto atual e conteúdo do README.md.",
      mimeType: "application/json",
    },
    async (uri) => {
      const payload = await buildMcpModulesCatalog({
        defaultWorkspacePath: deps.getWorkspacePath(),
        includeReadme: true,
      });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(payload, null, 2),
          },
        ],
      };
    },
  );

  const readmeTemplate = new ResourceTemplate("data7://modules/{name}/readme", {
    list: undefined,
  });

  server.registerResource(
    "data7-module-readme",
    readmeTemplate,
    {
      title: "README.md de módulo externo Data7",
      description:
        "Retorna o contrato README.md completo de um módulo disponível (local ou online) para análise antes da instalação.",
    },
    async (uri, variables) => {
      const rawName = variables.name;
      const moduleName = Array.isArray(rawName) ? rawName.join("/") : (rawName ?? "");
      const decodedName = decodeURIComponent(moduleName).trim();
      if (!decodedName) {
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: "text/plain",
              text: "Nome do módulo ausente na URI (use data7://modules/<nome>/readme).",
            },
          ],
        };
      }

      const resolved = await readSingleModuleReadme(decodedName);
      if (!resolved) {
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: "text/plain",
              text: `README.md não encontrado para o módulo "${decodedName}" (local ou online).`,
            },
          ],
        };
      }

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: resolved.readme,
          },
        ],
      };
    },
  );
}
