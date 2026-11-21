/**
 * End-to-end MCP tests for workspace path-based linting (`data7_lint_project`,
 * `data7_lint_bas({ filePath })`) and F5 project execution (`data7_run_project`)
 * including `extension-settings.json` integration.
 */
import "../../_setup/global-hooks";

import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { clearExtensionSettingsProviderForTests } from "../../../infra/configuration";
import {
  createExtensionSettingsFile,
  normalizeExtensionSettings,
} from "../../../infra/extension-settings";
import { buildServer } from "../../../mcp/server";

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

describe("MCP workspace lint & run tools", () => {
  let tempRoot: string;
  let tempWorkspace: string;
  let settingsFilePath: string;
  let client: Client;

  beforeEach(async () => {
    const scratchRoot = path.resolve(__dirname, "..", "..", "..", "..", "..", "..", "scratch");
    fs.mkdirSync(scratchRoot, { recursive: true });
    tempRoot = fs.mkdtempSync(path.join(scratchRoot, "test-mcp-ws-tools-"));
    tempWorkspace = path.join(tempRoot, "workspace");
    settingsFilePath = path.join(tempRoot, "extension-settings.json");

    fs.mkdirSync(path.join(tempWorkspace, "src"), { recursive: true });
    fs.mkdirSync(path.join(tempWorkspace, "data7_modules", "mod_helper", "src"), {
      recursive: true,
    });

    fs.writeFileSync(
      path.join(tempWorkspace, "data7.json"),
      JSON.stringify(
        {
          nome: "McpApp",
          opcoes: { versao: "1.0.0.0", identificacaoBancoDados: "" },
          dependencies: { mod_helper: "1.0.0" },
        },
        null,
        2,
      ),
      "utf-8",
    );

    fs.writeFileSync(
      path.join(tempWorkspace, "data7_modules", "mod_helper", "src", "mod_helper.bas"),
      [
        "Namespace mod_helper",
        "  Class THelper",
        "    Public Function Ping() As String",
        '      Return "pong"',
        "    End Function",
        "  End Class",
        "End Namespace",
      ].join("\n"),
      "utf-8",
    );

    fs.writeFileSync(
      path.join(tempWorkspace, "src", "Principal.bas"),
      [
        "Imports mod_helper",
        "",
        "Sub Main()",
        "  Dim h As New THelper()",
        "  h.MissingMethod()",
        "End Sub",
      ].join("\n"),
      "utf-8",
    );

    fs.writeFileSync(
      settingsFilePath,
      JSON.stringify(
        createExtensionSettingsFile(
          normalizeExtensionSettings({
            executorPath: path.join(tempRoot, "MissingExecutor.exe"),
          }),
        ),
        null,
        2,
      ),
      "utf-8",
    );

    const { server } = buildServer({
      workspacePath: tempWorkspace,
      settingsPath: settingsFilePath,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "data7-ws-tools-test", version: "0.0.0" });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  });

  afterEach(async () => {
    await client.close();
    clearExtensionSettingsProviderForTests();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  test("data7_lint_project lints whole project from disk without file content arguments", async () => {
    const res = await client.callTool({
      name: "data7_lint_project",
      arguments: {},
    });

    const payload = JSON.parse(firstText(res)) as {
      filesAnalysed: number;
      indexedModuleFiles: number;
      summary: { errors: number };
      byFile: Record<string, { code: string }[]>;
    };
    assert.equal(payload.filesAnalysed, 1);
    assert.equal(payload.indexedModuleFiles, 1);
    assert.equal(payload.summary.errors, 1);
    assert.ok(payload.byFile["src/Principal.bas"]?.some((d) => d.code === "unknown-member"));
  });

  test("data7_lint_bas accepts filePath directly and resolves data7_modules", async () => {
    const res = await client.callTool({
      name: "data7_lint_bas",
      arguments: { filePath: "src/Principal.bas" },
    });

    const payload = JSON.parse(firstText(res)) as {
      filePath: string;
      count: number;
      diagnostics: { code: string }[];
    };
    assert.equal(payload.filePath, "src/Principal.bas");
    assert.ok(payload.diagnostics.some((d) => d.code === "unknown-member"));
    assert.equal(
      payload.diagnostics.some((d) => d.code === "unknown-type"),
      false,
    );
  });

  test("data7_run_project reads executorPath from IDE extension-settings.json", async () => {
    const res = await client.callTool({
      name: "data7_run_project",
      arguments: {},
    });

    const payload = JSON.parse(firstText(res)) as {
      status: string;
      error?: string;
    };
    assert.equal(payload.status, "config_error");
    assert.match(payload.error ?? "", /MissingExecutor\.exe/);
  });
});
