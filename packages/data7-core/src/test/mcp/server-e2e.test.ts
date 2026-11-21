/**
 * In-process end-to-end test of the MCP server. Drives `buildServer()`
 * through the REAL protocol via a linked in-memory transport pair + an
 * MCP `Client`. This validates the parts the count-only `server.test.ts`
 * cannot: that resources actually READ (including multi-segment URIs that
 * exercise the RFC 6570 `{+path}` template), and that tools return
 * sensible payloads.
 *
 * Regression guard: `data7://examples/<category>/<slug>` reads used to
 * fail with "Resource not found" because the template was `{path}`
 * (single-segment) instead of `{+path}` (reserved, multi-segment).
 */
import "../_setup/global-hooks";

import { strict as assert } from "node:assert";
import { describe, test, before, after } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer } from "../../mcp/server";

let client: Client;

before(async () => {
  const { server } = buildServer();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "data7-e2e-test", version: "0.0.0" });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
});

after(async () => {
  await client.close();
});

function firstText(result: unknown): string {
  const r = result as { contents?: unknown[]; content?: unknown[] };
  const arr = r.contents ?? r.content ?? [];
  const first = arr[0];
  if (first && typeof first === "object" && "text" in first) {
    const t: unknown = first.text;
    return typeof t === "string" ? t : "";
  }
  return "";
}

import { listOfficialArticles } from "../../mcp/resources/official";

describe("MCP server e2e — initialization instructions", () => {
  test("initialize delivers data7_modules, module discovery/install tools, README.md and read-only guidance", () => {
    const instructions = client.getInstructions() ?? "";
    assert.match(instructions, /data7_modules/);
    assert.match(instructions, /data7:\/\/modules\/catalog/);
    assert.match(instructions, /data7_list_modules/);
    assert.match(instructions, /data7_install_modules/);
    assert.match(instructions, /README\.md/i);
    assert.match(instructions, /NUNCA edite/i);
    assert.match(instructions, /projetos isolados publicados separadamente/i);
    assert.match(instructions, /descartada no próximo build/i);
    assert.match(instructions, /atualize também o arquivo `README\.md` da raiz/i);
  });

  test("initialize warns about case-insensitive type collisions, reserved names, flat block scope and English code convention", () => {
    const instructions = client.getInstructions() ?? "";
    assert.match(instructions, /AGENTS\.md/);
    assert.match(instructions, /case-insensitive/i);
    assert.match(instructions, /Dim field As Field/);
    assert.match(instructions, /Create.*Add.*Get.*Gett.*Type.*TypeName/i);
    assert.match(instructions, /If.*For.*While.*NÃO fecham escopo/i);
    assert.match(instructions, /código em inglês/i);
    assert.match(instructions, /português.*textos finais exibidos em tela/i);
  });

  test("initialize documents runtime pitfalls (Enun Free, Declare, Variant/COM, Int64, overload/&, ownership)", () => {
    const instructions = client.getInstructions() ?? "";
    assert.match(instructions, /NUNCA dê `Free\(\)`/i);
    assert.match(instructions, /Declare Function.*nunca.*dentro de `Class`/i);
    assert.match(instructions, /IsEmpty.*Unassigned/);
    assert.match(instructions, /textStream\.Read/);
    assert.match(instructions, /zeroText\.ToInt64\(\)/);
    assert.match(instructions, /Long.*32 bits/i);
    assert.match(instructions, /PropStr/);
    assert.match(instructions, /headers\.Load\(rangeLine\)/);
    assert.match(instructions, /Invalid pointer operation/);
  });

  test("initialize enforces unique namespace per file, granular SOLID/DRY design and src folder structure", () => {
    const instructions = client.getInstructions() ?? "";
    assert.match(instructions, /Um `Namespace` exclusivo por arquivo/i);
    assert.match(instructions, /SOLID \/ DRY/i);
    assert.match(instructions, /injeção de dependências/i);
    assert.match(instructions, /src\/tests\//);
    assert.match(instructions, /src\/principal\.bas/);
  });
});

describe("MCP server e2e — resource reads", () => {
  test("multi-segment example reads (regression: {+path})", async () => {
    const r = await client.readResource({ uri: "data7://examples/forms/05-grid-com-dados" });
    assert.match(firstText(r), /Cells\(/, "expected the grid example body");
  });

  test("multi-segment real-project file reads", async () => {
    const r = await client.readResource({
      uri: "data7://real-project/src/Principal.bas",
    });
    assert.ok(firstText(r).length > 0, "expected Principal.bas content");
  });

  test("language chapter reads (single segment)", async () => {
    const r = await client.readResource({ uri: "data7://language/construindo-telas" });
    assert.match(firstText(r), /Construindo telas/i);
  });

  test("official article reads (dotted qualified name)", async () => {
    if (listOfficialArticles().length === 0) return;
    const r = await client.readResource({ uri: "data7://official/Collections.StringList.Add" });
    assert.match(firstText(r), /String/);
  });

  test("idioms resource leads with modern collection guidance", async () => {
    const r = await client.readResource({ uri: "data7://idioms" });
    const text = firstText(r);
    const conventionsIdx = text.indexOf("# 12 — Convenções idiomáticas");
    const limitationsIdx = text.indexOf("# 11 — Limitações conhecidas");
    assert.match(text, /AGENTS\.md/);
    assert.match(text, /data7_modules/);
    assert.match(text, /README\.md/i);
    assert.match(text, /descartada no próximo build/i);
    assert.match(text, /case-insensitive/i);
    assert.match(text, /If.*For.*NÃO fecham escopo/i);
    assert.match(text, /IsEmpty.*Unassigned/);
    assert.match(text, /PropStr/);
    assert.match(text, /código em inglês/i);
    assert.match(text, /Hierarquia de coleções/);
    assert.match(text, /array-list/);
    assert.match(text, /Namespaces e Imports/);
    assert.match(text, /nunca.*pontos/i);
    assert.match(text, /circular-import/);
    assert.match(text, /nome_do_namespace\.NomeDoMetodoOuTipoOuVariavel/);
    assert.ok(conventionsIdx >= 0, "expected conventions chapter");
    assert.ok(limitationsIdx >= 0, "expected limitations chapter");
    assert.ok(
      conventionsIdx < limitationsIdx,
      "conventions should appear before limitations in idioms resource",
    );
  });

  test("meta snapshot reports the capability counts", async () => {
    const r = await client.readResource({ uri: "data7://meta/snapshot" });
    const meta = JSON.parse(firstText(r)) as {
      instructions: string;
      capabilities: { resources: number; tools: number; prompts: number };
    };
    assert.match(meta.instructions, /data7_modules/);
    assert.match(meta.instructions, /README\.md/i);
    assert.equal(meta.capabilities.resources, 12);
    assert.equal(meta.capabilities.tools, 15);
    assert.equal(meta.capabilities.prompts, 5);
  });
});

describe("MCP server e2e — tools", () => {
  test("tools/list exposes 15 tools", async () => {
    const r = await client.listTools();
    assert.equal(r.tools.length, 15);
  });

  test("data7_list_controls returns instantiable controls, excludes VCL bases", async () => {
    const r = await client.callTool({ name: "data7_list_controls", arguments: { filter: "Text" } });
    const text = firstText(r);
    assert.match(text, /TextBox/);
    assert.doesNotMatch(text, /"name": "TWinControl"/);
  });

  test("data7_describe_symbol(Forms.Grid) includes the form usage hint", async () => {
    const r = await client.callTool({
      name: "data7_describe_symbol",
      arguments: { qualifiedName: "Forms.Grid" },
    });
    const text = firstText(r);
    assert.match(text, /formUsageHint/);
    assert.match(text, /eventos dispon[ií]veis/i);
  });

  test("data7_lint_bas flags a missing import", async () => {
    const r = await client.callTool({
      name: "data7_lint_bas",
      arguments: {
        code: [
          "Namespace m",
          "  Class T",
          "    Dim x As StringList",
          "  End Class",
          "End Namespace",
        ].join("\n"),
      },
    });
    const parsed = JSON.parse(firstText(r)) as {
      diagnostics: { code: string }[];
    };
    assert.ok(parsed.diagnostics.some((d) => d.code === "missing-import"));
  });
});

describe("MCP server e2e — prompts", () => {
  test("prompts/list exposes 5 prompts", async () => {
    const r = await client.listPrompts();
    assert.equal(r.prompts.length, 5);
    const names = r.prompts.map((p) => p.name);
    assert.ok(names.includes("data7_array_list_collection"));
  });

  test("data7_array_list_collection generates modern array-list pattern", async () => {
    const r = await client.getPrompt({
      name: "data7_array_list_collection",
      arguments: { elementTypeName: "TPayment" },
    });
    const text = r.messages[0]?.content.type === "text" ? r.messages[0].content.text : "";
    assert.match(text, /Dim items\[\] As TPayment/);
    assert.match(text, /Imports mod_tlist/);
    assert.match(text, /\.Filter\(/);
  });

  test("data7_form_skeleton(list) generates a grid listing screen", async () => {
    const r = await client.getPrompt({
      name: "data7_form_skeleton",
      arguments: { className: "TFormX", namespaceName: "mod_x", layout: "list" },
    });
    const text = r.messages[0]?.content.type === "text" ? r.messages[0].content.text : "";
    assert.match(text, /New Forms\.Grid/);
    assert.match(text, /_atualizar/);
  });
});
