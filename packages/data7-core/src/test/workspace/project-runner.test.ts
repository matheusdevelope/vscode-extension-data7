import "../_setup/global-hooks";

import { strict as assert } from "node:assert";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";

import {
  clearExtensionSettingsProviderForTests,
  installExtensionSettingsProvider,
} from "../../infra/configuration";
import { DEFAULT_EXTENSION_SETTINGS } from "../../infra/extension-settings";
import { parseData7CompilerErrors, runData7Project } from "../../workspace/project-runner";

class FakeChildProcess extends EventEmitter {
  public readonly stdout = new EventEmitter();
  public readonly stderr = new EventEmitter();
  public killed = false;
  public kill(): boolean {
    this.killed = true;
    return true;
  }
}

describe("project-runner", () => {
  let tempRoot: string;
  let tempWorkspace: string;
  let fakeExecutorPath: string;

  beforeEach(() => {
    const scratchRoot = path.resolve(__dirname, "..", "..", "..", "..", "..", "scratch");
    fs.mkdirSync(scratchRoot, { recursive: true });
    tempRoot = fs.mkdtempSync(path.join(scratchRoot, "test-proj-runner-"));
    tempWorkspace = path.join(tempRoot, "app");
    fs.mkdirSync(path.join(tempWorkspace, "src"), { recursive: true });
    fakeExecutorPath = path.join(tempRoot, "Executor.exe");
    fs.writeFileSync(fakeExecutorPath, "stub", "utf-8");

    fs.writeFileSync(
      path.join(tempWorkspace, "data7.json"),
      JSON.stringify(
        {
          nome: "SampleApp",
          language: "Basic",
          version: "1.0.0.0",
          targetPlatform: "Windows",
          opcoes: {
            autor: "Test",
            versao: "1.0.0.0",
            informacoes: "",
            codEmpresa: 1,
            codFilial: 2,
            nomeUsuario: "Agent",
            preScript: "",
            identificacaoBancoDados: "CONN-123",
          },
          virtualFolders: [],
          modulesMetadata: {},
          dependencies: {},
        },
        null,
        2,
      ),
      "utf-8",
    );

    fs.writeFileSync(
      path.join(tempWorkspace, "src", "Principal.bas"),
      ["Sub Main()", '  Dim msg As String = "ok"', "End Sub"].join("\n"),
      "utf-8",
    );

    installExtensionSettingsProvider(() => ({
      ...DEFAULT_EXTENSION_SETTINGS,
      executorPath: fakeExecutorPath,
      features: {
        ...DEFAULT_EXTENSION_SETTINGS.features,
        language: {
          ...DEFAULT_EXTENSION_SETTINGS.features.language,
          interceptPrint: true,
        },
      },
    }));
  });

  afterEach(() => {
    clearExtensionSettingsProviderForTests();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  test("parseData7CompilerErrors parses summary and detailed Data7Hook blocks", () => {
    const raw = [
      "[Data7Compiler] Iniciando (argc=11)...",
      "[Data7Hook] Erros de compilacao (1 erro(s)):",
      '  [mod_logger:189] Identificador não declarado "TTList_LogTransport"',
      "Sequência de erro.: 0",
      "Linha.............: Private _list As TTList_LogTransport",
      'Mensagem..........: Identificador não declarado "TTList_LogTransport"',
      "Nome do módulo....: mod_logger",
      "Número da linha...: 189",
      "Número da Coluna..: 16",
    ].join("\n");

    const parsed = parseData7CompilerErrors(raw);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]?.module, "mod_logger");
    assert.equal(parsed[0]?.line, 189);
    assert.equal(parsed[0]?.column, 16);
    assert.equal(parsed[0]?.sourceLine, "Private _list As TTList_LogTransport");
  });

  test("returns config_error with available connections when connectionId is missing", async () => {
    const cfgPath = path.join(tempWorkspace, "data7.json");
    const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf-8")) as {
      opcoes: { identificacaoBancoDados: string };
    };
    cfg.opcoes.identificacaoBancoDados = "";
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), "utf-8");

    fs.writeFileSync(
      path.join(tempRoot, "dataset.config"),
      '<Configuracoes><Item ID="DB-LOCAL" Descricao="Local Dev" /></Configuracoes>',
      "utf-8",
    );

    const result = await runData7Project({ workspacePath: tempWorkspace, syncDependencies: false });
    assert.equal(result.status, "config_error");
    assert.equal(result.ok, false);
    assert.equal(result.availableConnections?.[0]?.id, "DB-LOCAL");
  });

  test("aborts before build/execute with lintErrors when workspace has lint errors", async () => {
    fs.writeFileSync(
      path.join(tempWorkspace, "src", "Principal.bas"),
      ["Sub Main()", "  Dim bad As NonExistentType", "End Sub"].join("\n"),
      "utf-8",
    );

    let spawnCalled = false;
    const result = await runData7Project(
      { workspacePath: tempWorkspace, syncDependencies: false },
      {
        spawn: (() => {
          spawnCalled = true;
          return new FakeChildProcess();
        }) as unknown as typeof import("node:child_process").spawn,
      },
    );

    assert.equal(result.status, "lint_failed");
    assert.equal(spawnCalled, false);
    assert.ok(result.lintErrors.some((e) => e.code === "unknown-type"));
  });

  test("builds .run.7Proj, spawns Executor, and captures stdout + loggerOutput", async () => {
    let capturedArgs: readonly string[] = [];
    const result = await runData7Project(
      { workspacePath: tempWorkspace, syncDependencies: false },
      {
        spawn: ((_cmd: string, args?: readonly string[]) => {
          capturedArgs = args ?? [];
          const child = new FakeChildProcess();
          setImmediate(() => {
            child.stdout.emit("data", Buffer.from("[Data7Compiler] OK\n", "utf-8"));
            fs.writeFileSync(
              path.join(tempWorkspace, ".data7", "logs", "vscode-executor.log"),
              "[INFO] Hello from Data7\n",
              "utf-8",
            );
            child.emit("close", 0);
          });
          return child;
        }) as unknown as typeof import("node:child_process").spawn,
      },
    );

    assert.equal(result.status, "passed");
    assert.equal(result.ok, true);
    assert.equal(result.exitCode, 0);
    assert.ok(capturedArgs.includes("-c"));
    assert.ok(capturedArgs.includes("CONN-123"));
    assert.ok(fs.existsSync(result.runProjectFilePath!));
    assert.match(result.stdout, /\[Data7Compiler\] OK/);
    assert.match(result.loggerOutput, /Hello from Data7/);
    assert.match(result.output, /Hello from Data7/);
  });

  test("marks timedOut and kills Executor process when timeoutMs expires", async () => {
    let killedChild: FakeChildProcess | undefined;
    const result = await runData7Project(
      { workspacePath: tempWorkspace, syncDependencies: false, timeoutMs: 1000 },
      {
        spawn: (() => {
          const child = new FakeChildProcess();
          killedChild = child;
          return child;
        }) as unknown as typeof import("node:child_process").spawn,
      },
    );

    assert.equal(result.status, "timed_out");
    assert.equal(result.timedOut, true);
    assert.equal(result.ok, false);
    assert.equal(killedChild?.killed, true);
  });
});
