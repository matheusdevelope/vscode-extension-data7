/**
 * Tests for MCP external module discovery & installation:
 * - `data7://modules/catalog` resource & `data7://modules/{name}/readme` template
 * - `data7_list_modules` filtering (query, source, onlyNotInstalled, includeReadme)
 * - `data7_install_modules` installing dependencies, syncing `data7_modules/`,
 *   and reindexing the MCP workspace indexer so `data7_lint_bas` immediately resolves imports.
 */
import "../../_setup/global-hooks";

import { strict as assert } from "node:assert";
import { afterEach, beforeEach, describe, mock, test } from "node:test";
import * as fs from "node:fs";
import * as path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer } from "../../../mcp/server";
import { OnlineModuleCache } from "../../../modules/online-module-cache";
import { RepositoryQueryService } from "../../../modules/repository-query-service";

function firstText(result: unknown): string {
  const r = result as { contents?: unknown[]; content?: unknown[] };
  const arr = r.contents ?? r.content ?? [];
  const first = arr[0];
  if (first && typeof first === "object" && "text" in first) {
    const textVal: unknown = first.text;
    return typeof textVal === "string" ? textVal : "";
  }
  return "";
}

function writeLocalModule(
  localRepoRoot: string,
  name: string,
  version: string,
  readme: string,
  basContent: string,
): void {
  const moduleDir = path.join(localRepoRoot, name);
  fs.mkdirSync(path.join(moduleDir, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(moduleDir, "data7.json"),
    JSON.stringify({ nome: name, version, opcoes: { versao: version } }, null, 2),
    "utf-8",
  );
  fs.writeFileSync(path.join(moduleDir, "README.md"), readme, "utf-8");
  fs.writeFileSync(path.join(moduleDir, "src", `${name}.bas`), basContent, "utf-8");
}

describe("MCP modules catalog & installer", () => {
  let tempRoot: string;
  let tempWorkspace: string;
  let tempLocalRepo: string;
  let client: Client;

  beforeEach(async () => {
    const scratchRoot = path.resolve(__dirname, "..", "..", "..", "..", "..", "..", "scratch");
    fs.mkdirSync(scratchRoot, { recursive: true });
    tempRoot = fs.mkdtempSync(path.join(scratchRoot, "test-mcp-modules-"));
    tempWorkspace = path.join(tempRoot, "workspace");
    tempLocalRepo = path.join(tempRoot, "local_modules");
    fs.mkdirSync(path.join(tempWorkspace, "src"), { recursive: true });
    fs.mkdirSync(tempLocalRepo, { recursive: true });

    fs.writeFileSync(
      path.join(tempWorkspace, "data7.json"),
      JSON.stringify(
        {
          nome: "MyApp",
          opcoes: { versao: "1.0.0.0" },
          dependencies: { mod_installed: "1.0.0" },
        },
        null,
        2,
      ),
      "utf-8",
    );

    writeLocalModule(
      tempLocalRepo,
      "mod_installed",
      "1.0.0",
      "# mod_installed\nAlready installed helper.\n",
      "Namespace mod_installed\nEnd Namespace\n",
    );
    writeLocalModule(
      tempLocalRepo,
      "mod_pdf_export",
      "1.2.0",
      "# mod_pdf_export\nGenerates PDF invoices and receipts.\n",
      [
        "Namespace mod_pdf_export",
        "  Class TPdfExporter",
        "    Public Function ExportPdf() As String",
        '      Return "ok"',
        "    End Function",
        "  End Class",
        "End Namespace",
      ].join("\n"),
    );

    OnlineModuleCache.setBaseDirForTesting(path.join(tempRoot, "cache"));
    RepositoryQueryService.resetStateForTesting();
    mock.method(RepositoryQueryService, "getLocalPrivateModulesPath", () => tempLocalRepo);
    mock.method(RepositoryQueryService, "listOnlineModuleEntries", async () => [
      {
        name: "mod_http_client",
        source: "online" as const,
        version: "2.0.0",
        releaseTag: "mod_http_client-v2.0.0",
      },
    ]);
    mock.method(RepositoryQueryService, "fetchOnlineModuleReadme", async (moduleName: string) => {
      if (moduleName.toLowerCase() === "mod_http_client") {
        return "# mod_http_client\nPerforms REST HTTP requests with retries.\n";
      }
      return undefined;
    });

    const { server } = buildServer({ workspacePath: tempWorkspace });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "data7-mcp-modules-test", version: "0.0.0" });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  });

  afterEach(async () => {
    mock.restoreAll();
    RepositoryQueryService.resetStateForTesting();
    OnlineModuleCache.setBaseDirForTesting(undefined);
    if (client) {
      await client.close();
    }
    if (fs.existsSync(tempRoot)) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test("reads data7://modules/catalog and individual README resource template", async () => {
    const catalogRes = await client.readResource({ uri: "data7://modules/catalog" });
    const catalog = JSON.parse(firstText(catalogRes)) as {
      hasProjectManifest: boolean;
      total: number;
      modules: Array<{
        name: string;
        source: string;
        installed: boolean;
        readme?: string;
        readmeUri: string;
      }>;
    };

    assert.equal(catalog.hasProjectManifest, true);
    assert.equal(catalog.total, 3);
    const pdf = catalog.modules.find((m) => m.name === "mod_pdf_export");
    const http = catalog.modules.find((m) => m.name === "mod_http_client");
    const existing = catalog.modules.find((m) => m.name === "mod_installed");
    assert.equal(pdf?.installed, false);
    assert.match(pdf?.readme ?? "", /PDF invoices/);
    assert.equal(http?.source, "online");
    assert.match(http?.readme ?? "", /REST HTTP requests/);
    assert.equal(existing?.installed, true);

    const readmeRes = await client.readResource({ uri: "data7://modules/mod_http_client/readme" });
    assert.match(firstText(readmeRes), /Performs REST HTTP requests/);
  });

  test("data7_list_modules filters by keyword over README, source, and onlyNotInstalled", async () => {
    const res = await client.callTool({
      name: "data7_list_modules",
      arguments: { query: "HTTP", onlyNotInstalled: true },
    });
    const payload = JSON.parse(firstText(res)) as {
      total: number;
      modules: Array<{ name: string }>;
    };
    assert.equal(payload.total, 1);
    assert.equal(payload.modules[0]?.name, "mod_http_client");

    const localOnlyRes = await client.callTool({
      name: "data7_list_modules",
      arguments: { source: "local", onlyNotInstalled: true, includeReadme: false },
    });
    const localOnly = JSON.parse(firstText(localOnlyRes)) as {
      total: number;
      modules: Array<{ name: string; readme?: string }>;
    };
    assert.equal(localOnly.total, 1);
    assert.equal(localOnly.modules[0]?.name, "mod_pdf_export");
    assert.equal(localOnly.modules[0]?.readme, undefined);
  });

  test("data7_install_modules installs module, syncs data7_modules and reindexes workspace for lint", async () => {
    const installRes = await client.callTool({
      name: "data7_install_modules",
      arguments: { modules: ["mod_pdf_export"] },
    });
    const installPayload = JSON.parse(firstText(installRes)) as {
      installed: string[];
      synced: string[];
      missing: string[];
      readmePaths: string[];
    };

    assert.deepEqual(installPayload.installed, ["mod_pdf_export@1.2.0"]);
    assert.deepEqual(installPayload.missing, []);
    assert.ok(installPayload.readmePaths.includes("data7_modules/mod_pdf_export/README.md"));

    const updatedManifest = JSON.parse(
      fs.readFileSync(path.join(tempWorkspace, "data7.json"), "utf-8"),
    ) as { dependencies: Record<string, string> };
    assert.equal(updatedManifest.dependencies.mod_pdf_export, "1.2.0");

    // Newly installed namespace/class should now resolve without missing-import or unknown-symbol errors.
    const lintRes = await client.callTool({
      name: "data7_lint_bas",
      arguments: {
        code: [
          "Imports mod_pdf_export",
          "Namespace mod_consumer",
          "  Sub Run()",
          "    Dim exporter As New TPdfExporter()",
          "  End Sub",
          "End Namespace",
        ].join("\n"),
      },
    });
    const lintPayload = JSON.parse(firstText(lintRes)) as {
      diagnostics: Array<{ code: string }>;
    };
    const criticalErrors = lintPayload.diagnostics.filter(
      (d) => d.code === "missing-import" || d.code === "unknown-symbol",
    );
    assert.deepEqual(criticalErrors, []);
  });

  test("data7_install_modules returns isError when workspacePath has no data7.json", async () => {
    const emptyDir = path.join(tempRoot, "no-manifest");
    fs.mkdirSync(emptyDir, { recursive: true });

    const res = (await client.callTool({
      name: "data7_install_modules",
      arguments: { modules: ["mod_pdf_export"], workspacePath: emptyDir },
    })) as { isError?: boolean };

    assert.equal(res.isError, true);
    assert.match(firstText(res), /data7\.json/);
  });
});
