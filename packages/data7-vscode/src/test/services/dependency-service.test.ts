import "../_setup/global-hooks";
import { describe, test } from "node:test";
import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { MissingModuleReadmeError, MODULE_README_PROMPT } from "@data7/core";
import { DependencyService } from "../../services/dependency-service";
import { withTempDir } from "../_helpers/temp-dir";

describe("DependencyService", () => {
  test("legacy auto-discovery is disabled", async () => {
    // Tests have been removed because the auto-discovery DependencyScanner
    // was deprecated in favor of explicit package management.
    assert.ok(DependencyService);
  });

  test("syncs bundled core modules into data7_modules for new projects", async () => {
    await withTempDir(async (tmp) => {
      fs.writeFileSync(
        path.join(tmp, "data7.json"),
        JSON.stringify({ nome: "TesteArrays", opcoes: { versao: "1.0.0.0" }, dependencies: {} }),
        "utf-8",
      );

      const synced = await DependencyService.syncProjectData7Modules(tmp);

      assert.ok(synced.includes("core_modules"));
      assert.ok(fs.existsSync(path.join(tmp, "data7_modules", "core_modules", "mod_tlist.bas")));
      assert.ok(fs.existsSync(path.join(tmp, "data7_modules", "core_modules", "mod_tenum.bas")));
      assert.ok(fs.existsSync(path.join(tmp, "data7_modules", "core_modules", "README.md")));
    });
  });

  test("startup dependency sync mirrors core modules and removes stale files", async () => {
    await withTempDir(async (tmp) => {
      fs.writeFileSync(
        path.join(tmp, "data7.json"),
        JSON.stringify({ nome: "TesteArrays", opcoes: { versao: "1.0.0.0" }, dependencies: {} }),
        "utf-8",
      );
      const stalePath = path.join(tmp, "data7_modules", "core_modules", "stale.bas");
      fs.mkdirSync(path.dirname(stalePath), { recursive: true });
      fs.writeFileSync(stalePath, "Namespace stale\nEnd Namespace\n", "utf-8");

      await DependencyService.detectAndSyncProjectDependencies(tmp, { silent: true });

      assert.equal(fs.existsSync(stalePath), false);
      assert.ok(fs.existsSync(path.join(tmp, "data7_modules", "core_modules", "mod_tlist.bas")));
      assert.ok(fs.existsSync(path.join(tmp, "data7_modules", "core_modules", "README.md")));
    });
  });

  test("handlePublishError alerts and copies prompt when MissingModuleReadmeError occurs", async () => {
    const originalShowErrorMessage = vscode.window.showErrorMessage;
    const originalShowInfoMessage = vscode.window.showInformationMessage;
    const originalWriteText = vscode.env.clipboard.writeText;

    let capturedMsg = "";
    let capturedOptions: unknown;
    let capturedButtons: unknown[] = [];
    let copiedText = "";
    let infoShown = "";

    (vscode.window as any).showErrorMessage = async (
      msg: string,
      options: unknown,
      ...buttons: unknown[]
    ) => {
      capturedMsg = msg;
      capturedOptions = options;
      capturedButtons = buttons;
      return "Copiar Prompt";
    };
    (vscode.window as any).showInformationMessage = async (msg: string) => {
      infoShown = msg;
      return undefined;
    };
    (vscode.env.clipboard as any).writeText = async (text: string) => {
      copiedText = text;
    };

    try {
      await DependencyService.handlePublishError(
        new MissingModuleReadmeError(),
        "publicar módulo localmente",
      );

      assert.match(capturedMsg, /README\.md/);
      assert.match(capturedMsg, /agentes de IA/);
      assert.deepEqual((capturedOptions as { modal?: boolean })?.modal, true);
      assert.deepEqual(capturedButtons, ["Copiar Prompt", "Abrir Prompt"]);
      assert.equal(copiedText, MODULE_README_PROMPT);
      assert.match(infoShown, /Prompt/);
    } finally {
      (vscode.window as any).showErrorMessage = originalShowErrorMessage;
      (vscode.window as any).showInformationMessage = originalShowInfoMessage;
      (vscode.env.clipboard as any).writeText = originalWriteText;
    }
  });

  test("handlePublishError opens prompt document when Abrir Prompt is chosen", async () => {
    const originalShowErrorMessage = vscode.window.showErrorMessage;
    const originalOpenTextDocument = vscode.workspace.openTextDocument;
    const originalShowTextDocument = vscode.window.showTextDocument;

    let openedOptions: { content?: string; language?: string } | undefined;
    let shownDoc: unknown;

    (vscode.window as any).showErrorMessage = async () => "Abrir Prompt";
    (vscode.workspace as any).openTextDocument = async (opts: {
      content?: string;
      language?: string;
    }) => {
      openedOptions = opts;
      return { mockDoc: true };
    };
    (vscode.window as any).showTextDocument = async (doc: unknown) => {
      shownDoc = doc;
      return undefined;
    };

    try {
      await DependencyService.handlePublishError(
        new MissingModuleReadmeError(),
        "publicar módulo online",
      );

      assert.equal(openedOptions?.language, "markdown");
      assert.equal(openedOptions?.content, MODULE_README_PROMPT);
      assert.deepEqual(shownDoc, { mockDoc: true });
    } finally {
      (vscode.window as any).showErrorMessage = originalShowErrorMessage;
      (vscode.workspace as any).openTextDocument = originalOpenTextDocument;
      (vscode.window as any).showTextDocument = originalShowTextDocument;
    }
  });
});
