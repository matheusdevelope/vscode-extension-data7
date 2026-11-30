import "../_setup/global-hooks";

import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";

import {
  createNodeAnalysisHost,
  installAnalysisHost,
  workspaceFolderFromPath,
} from "../../analysis/analysis-host";
import { WorkspaceSymbolIndexer } from "../../analysis/symbol-indexer";
import { lintWorkspaceProject } from "../../workspace/workspace-linter";

describe("lintWorkspaceProject", () => {
  let tempWorkspace: string;

  beforeEach(() => {
    const scratchRoot = path.resolve(__dirname, "..", "..", "..", "..", "..", "scratch");
    fs.mkdirSync(scratchRoot, { recursive: true });
    tempWorkspace = fs.mkdtempSync(path.join(scratchRoot, "test-ws-linter-"));
    fs.mkdirSync(path.join(tempWorkspace, "src", "services"), { recursive: true });
    fs.mkdirSync(path.join(tempWorkspace, "data7_modules", "mod_billing", "src"), {
      recursive: true,
    });

    fs.writeFileSync(
      path.join(tempWorkspace, "data7.json"),
      JSON.stringify(
        {
          nome: "MyApp",
          opcoes: { versao: "1.0.0.0" },
          dependencies: { mod_billing: "1.0.0" },
        },
        null,
        2,
      ),
      "utf-8",
    );

    // Dependency module under data7_modules/ has a broken unused helper on purpose:
    // the linter must index its symbols WITHOUT emitting diagnostics on read-only data7_modules/.
    fs.writeFileSync(
      path.join(tempWorkspace, "data7_modules", "mod_billing", "src", "mod_billing.bas"),
      [
        "Namespace mod_billing",
        "  Class TInvoice",
        "    Public Function FormatTotal() As String",
        '      Return "ok"',
        "    End Function",
        "  End Class",
        "End Namespace",
      ].join("\n"),
      "utf-8",
    );

    fs.writeFileSync(
      path.join(tempWorkspace, "src", "Principal.bas"),
      [
        "Imports mod_consumer",
        "",
        "Sub Main()",
        "  Dim svc As New TConsumer()",
        "  svc.Run()",
        "End Sub",
      ].join("\n"),
      "utf-8",
    );

    fs.writeFileSync(
      path.join(tempWorkspace, "src", "services", "consumer.bas"),
      [
        "Imports mod_billing",
        "",
        "Namespace mod_consumer",
        "  Class TConsumer",
        "    Public Sub Run()",
        "      Dim inv As New TInvoice()",
        "      inv.FormatTotal()",
        "    End Sub",
        "  End Class",
        "End Namespace",
      ].join("\n"),
      "utf-8",
    );

    installAnalysisHost(
      createNodeAnalysisHost({
        workspaceFolders: [workspaceFolderFromPath(tempWorkspace)],
      }),
    );
  });

  afterEach(() => {
    fs.rmSync(tempWorkspace, { recursive: true, force: true });
  });

  test("lints whole project from disk without passing contents and resolves data7_modules", async () => {
    const result = await lintWorkspaceProject({ workspacePath: tempWorkspace });

    assert.equal(result.workspacePath, path.resolve(tempWorkspace));
    assert.equal(result.hasProjectManifest, true);
    assert.equal(result.indexedModuleFiles, 1);
    assert.equal(result.filesAnalysed, 2);
    assert.equal(result.summary.errors, 0);
    assert.ok("src/Principal.bas" in result.byFile);
    assert.ok("src/services/consumer.bas" in result.byFile);
    assert.equal(
      Object.keys(result.byFile).some((file) => file.includes("data7_modules")),
      false,
    );
  });

  test("lints only requested partial file paths while resolving workspace + data7_modules", async () => {
    fs.writeFileSync(
      path.join(tempWorkspace, "src", "services", "broken.bas"),
      [
        "Imports mod_billing",
        "",
        "Namespace mod_broken",
        "  Class TBroken",
        "    Public Sub Run()",
        "      Dim inv As New TInvoice()",
        "      inv.DoesNotExist()",
        "    End Sub",
        "  End Class",
        "End Namespace",
      ].join("\n"),
      "utf-8",
    );

    const indexer = WorkspaceSymbolIndexer.createDetached();
    const result = await lintWorkspaceProject({
      files: [path.join(tempWorkspace, "src", "services", "broken.bas")],
      indexer,
    });

    assert.equal(result.workspacePath, path.resolve(tempWorkspace));
    assert.equal(result.filesAnalysed, 1);
    assert.deepEqual(Object.keys(result.byFile), ["src/services/broken.bas"]);
    const brokenDiags = result.byFile["src/services/broken.bas"] ?? [];
    assert.ok(brokenDiags.some((d) => String(d.code) === "unknown-member"));
    assert.equal(
      brokenDiags.some((d) => String(d.code) === "unknown-type"),
      false,
      "TInvoice from data7_modules must resolve cleanly",
    );
  });

  test("reports missing imports against data7.json / data7_modules and missing paths", async () => {
    fs.writeFileSync(
      path.join(tempWorkspace, "src", "services", "consumer.bas"),
      [
        "Imports mod_nonexistent",
        "",
        "Namespace mod_consumer",
        "  Class TConsumer",
        "    Public Sub Run()",
        "    End Sub",
        "  End Class",
        "End Namespace",
      ].join("\n"),
      "utf-8",
    );

    const result = await lintWorkspaceProject({
      workspacePath: tempWorkspace,
      files: ["src/services/consumer.bas", "src/services/does_not_exist.bas"],
    });

    assert.deepEqual(result.missingFiles, ["src/services/does_not_exist.bas"]);
    const consumerDiags = result.byFile["src/services/consumer.bas"] ?? [];
    assert.ok(consumerDiags.some((d) => String(d.code) === "module-not-found"));
  });
});
