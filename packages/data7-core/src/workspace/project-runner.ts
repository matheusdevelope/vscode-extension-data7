import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { readConfiguration } from "../infra/configuration";
import { PROJECT_CONFIG_FILENAME } from "../infra/constants";
import { ModuleOrchestrator } from "../modules/module-orchestrator";
import { BuildCache } from "../project/build-cache";
import { readProjectConfig } from "../project/project-config";
import type { SugarEngineOptions } from "../project/sugar-registry";
import {
  isPrintInterceptionEnabled,
  resolveSugarOptionsFromConfiguration,
} from "../project/sugars";
import { isXmlRecord, parseProjectXml, xmlRecord } from "../utils/xml-helpers";
import { findProjectPathsFromPath, resolveProjectPathsFromDir } from "./project-paths";
import { lintWorkspaceProject } from "./workspace-linter";

export const DEFAULT_RUN_TIMEOUT_MS = 30_000;
export const MAX_RUN_TIMEOUT_MS = 300_000;

export interface ExecutorConnectionInfo {
  readonly id: string;
  readonly desc: string;
}

export interface ParsedCompilerError {
  readonly module: string;
  readonly line: number;
  readonly column?: number;
  readonly sourceLine?: string;
  readonly message: string;
}

export interface RunLintErrorItem {
  readonly file: string;
  readonly line: number;
  readonly character: number;
  readonly code: unknown;
  readonly message: string;
}

export type ProjectRunStatus =
  | "passed"
  | "lint_failed"
  | "build_failed"
  | "executor_failed"
  | "timed_out"
  | "config_error";

export interface RunData7ProjectOptions {
  readonly workspacePath: string;
  readonly timeoutMs?: number;
  readonly syncDependencies?: boolean;
  readonly skipLint?: boolean;
  readonly interceptPrint?: boolean;
  readonly executorPath?: string;
  readonly connectionId?: string;
  readonly companyCode?: number;
  readonly branchCode?: number;
  readonly userName?: string;
  readonly onOutputChunk?: (chunk: string) => void;
}

export interface RunData7ProjectResult {
  readonly status: ProjectRunStatus;
  readonly ok: boolean;
  readonly workspacePath: string | null;
  readonly runProjectFilePath?: string;
  readonly executorPath?: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly error?: string;
  readonly availableConnections?: readonly ExecutorConnectionInfo[];
  readonly lintErrors: readonly RunLintErrorItem[];
  readonly compilerErrors: readonly ParsedCompilerError[];
  readonly stdout: string;
  readonly loggerOutput: string;
  readonly output: string;
}

export interface ProjectRunnerDependencies {
  readonly spawn?: typeof spawn;
}

/**
 * Returns `.data7/run/<ProjectName>.run.7Proj`, matching the VS Code F5 build artifact path.
 */
export function getRunProjectFilePath(workspaceDir: string, projectFilePath: string): string {
  const projectName = path.basename(projectFilePath, path.extname(projectFilePath));
  return path.join(workspaceDir, ".data7", "run", `${projectName}.run.7Proj`);
}

/**
 * Clears/creates `.data7/logs/vscode-executor.log` where `mod_logger.ConfigureVSCode` writes.
 */
export function prepareVSCodeLoggerFile(workspaceDir: string): string {
  const logsDir = path.join(workspaceDir, ".data7", "logs");
  if (!fs.existsSync(logsDir)) {
    fs.mkdirSync(logsDir, { recursive: true });
  }
  const logFilePath = path.join(logsDir, "vscode-executor.log");
  fs.writeFileSync(logFilePath, "", "utf-8");
  return logFilePath;
}

/** Builds explicit `Executor.exe` CLI arguments matching `BuildService.runProjectFileDirectly`. */
export function buildExecutorArgs(options: {
  readonly connectionId: string;
  readonly companyCode: number;
  readonly branchCode: number;
  readonly userName: string;
  readonly projectFilePath: string;
}): string[] {
  return [
    "-c",
    options.connectionId,
    "-e",
    String(options.companyCode),
    "-f",
    String(options.branchCode),
    "-u",
    options.userName,
    "-p",
    options.projectFilePath,
  ];
}

/** Builds a clean Windows/process environment for launching `Executor.exe`. */
export function createExecutorEnvironment(executorPath: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? path.dirname(executorPath),
    SystemRoot: process.env.SystemRoot,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
  };
}

/**
 * Reads `dataset.config` or `Data7.Config` beside `Executor.exe` (or `C:\Data7\bin`)
 * to list configured database connection IDs and descriptions.
 */
export function loadAvailableConnectionsFromExecutorDir(
  configuredExecutorPath?: string,
): ExecutorConnectionInfo[] {
  let executorDir = "";
  if (
    configuredExecutorPath &&
    !configuredExecutorPath.includes("[Executor.exe") &&
    fs.existsSync(configuredExecutorPath)
  ) {
    executorDir = path.dirname(configuredExecutorPath);
  } else if (fs.existsSync("C:\\Data7\\bin")) {
    executorDir = "C:\\Data7\\bin";
  }

  if (!executorDir) {
    return [];
  }

  let configFile = path.join(executorDir, "dataset.config");
  if (!fs.existsSync(configFile)) {
    configFile = path.join(executorDir, "Data7.Config");
  }
  if (!fs.existsSync(configFile)) {
    return [];
  }

  try {
    const xml = fs.readFileSync(configFile, "utf-8");
    const parsed = parseProjectXml(xml);
    const root: Record<string, unknown> = isXmlRecord(parsed)
      ? (pickFirstXmlRecord(parsed, ["Configurações", "Configuracoes"]) ?? parsed)
      : {};
    const itemsRaw = root.Item;
    if (!itemsRaw) return [];
    const itemList = Array.isArray(itemsRaw) ? itemsRaw : [itemsRaw];

    const connections: ExecutorConnectionInfo[] = [];
    for (const item of itemList) {
      if (!isXmlRecord(item)) continue;
      const id =
        (typeof item["@_ID"] === "string" ? item["@_ID"] : undefined) ??
        (typeof item.ID === "string" ? item.ID : undefined);
      const desc =
        (typeof item["Descrição"] === "string" ? item["Descrição"] : undefined) ??
        (typeof item.Descricao === "string" ? item.Descricao : "");
      if (id) {
        connections.push({ id: id.trim(), desc: desc.trim() });
      }
    }
    return connections;
  } catch {
    return [];
  }
}

/**
 * Parses `[Data7Hook]` compilation errors emitted by `Executor.exe` into structured items.
 */
export function parseData7CompilerErrors(outputText: string): ParsedCompilerError[] {
  if (!outputText.trim()) {
    return [];
  }

  const lines = outputText.split(/\r?\n/);
  const detailedByKey = new Map<string, ParsedCompilerError>();
  const summaryErrors: ParsedCompilerError[] = [];

  const summaryRe = /^\s*\[([^\]:]+):(\d+)\]\s+(.+?)\s*$/;
  let activeModule: string | undefined;
  let activeLine: number | undefined;
  let activeColumn: number | undefined;
  let activeSourceLine: string | undefined;
  let activeMessage: string | undefined;

  const flushDetailed = (): void => {
    if (activeModule && activeLine !== undefined && activeMessage) {
      const key = `${activeModule.toLowerCase()}:${activeLine}:${activeMessage}`;
      if (!detailedByKey.has(key)) {
        detailedByKey.set(key, {
          module: activeModule,
          line: activeLine,
          ...(activeColumn !== undefined ? { column: activeColumn } : {}),
          ...(activeSourceLine !== undefined ? { sourceLine: activeSourceLine } : {}),
          message: activeMessage,
        });
      }
    }
    activeModule = undefined;
    activeLine = undefined;
    activeColumn = undefined;
    activeSourceLine = undefined;
    activeMessage = undefined;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const summaryMatch = summaryRe.exec(rawLine);
    if (summaryMatch?.[1] && summaryMatch[2] && summaryMatch[3]) {
      const lineNum = Number.parseInt(summaryMatch[2], 10);
      if (Number.isFinite(lineNum)) {
        summaryErrors.push({
          module: summaryMatch[1].trim(),
          line: lineNum,
          message: summaryMatch[3].trim(),
        });
      }
      continue;
    }

    if (/^Sequência de erro\.+:/i.test(trimmed) || /^Sequencia de erro\.+:/i.test(trimmed)) {
      flushDetailed();
      continue;
    }

    const fieldMatch = /^([^:]+?):\s*(.*)$/.exec(trimmed);
    if (!fieldMatch?.[1]) continue;
    const label = fieldMatch[1].toLowerCase();
    const value = (fieldMatch[2] ?? "").trim();
    if (label.startsWith("linha.")) activeSourceLine = value;
    else if (label.startsWith("mensagem.")) activeMessage = value;
    else if (label.startsWith("nome do módulo.") || label.startsWith("nome do modulo.")) {
      activeModule = value;
    } else if (label.startsWith("número da linha.") || label.startsWith("numero da linha.")) {
      const n = Number.parseInt(value, 10);
      if (Number.isFinite(n)) activeLine = n;
    } else if (label.startsWith("número da coluna.") || label.startsWith("numero da coluna.")) {
      const n = Number.parseInt(value, 10);
      if (Number.isFinite(n)) activeColumn = n;
    }
  }
  flushDetailed();

  const merged = new Map<string, ParsedCompilerError>();
  for (const item of summaryErrors) {
    merged.set(`${item.module.toLowerCase()}:${item.line}:${item.message}`, item);
  }
  for (const [key, item] of detailedByKey) {
    merged.set(key, item);
  }
  return Array.from(merged.values());
}

/**
 * Executes the full VS Code `F5` workflow headlessly:
 * dependency sync → workspace linter gate → `.data7/run/<name>.run.7Proj` build →
 * `Executor.exe` execution → captured `stdout`/`stderr` + `.data7/logs/vscode-executor.log`.
 */
export async function runData7Project(
  options: RunData7ProjectOptions,
  deps: ProjectRunnerDependencies = {},
): Promise<RunData7ProjectResult> {
  const startedAt = Date.now();
  const projectPaths =
    resolveProjectPathsFromDir(options.workspacePath) ??
    findProjectPathsFromPath(options.workspacePath);

  if (!projectPaths) {
    return buildFailureResult({
      status: "config_error",
      workspacePath: null,
      startedAt,
      error: `Projeto Data7 (data7.json) não encontrado em '${options.workspacePath}'.`,
    });
  }

  const { workspaceDir, projectFilePath } = projectPaths;
  const configuration = readConfiguration();
  const configPath = path.join(workspaceDir, PROJECT_CONFIG_FILENAME);
  let projectConfig: ReturnType<typeof readProjectConfig>;
  try {
    projectConfig = readProjectConfig(configPath);
  } catch (err: unknown) {
    return buildFailureResult({
      status: "config_error",
      workspacePath: workspaceDir,
      startedAt,
      error: `Falha ao ler data7.json: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  const executorPath = (options.executorPath ?? configuration.executorPath).trim();
  if (!executorPath || executorPath.includes("[Executor.exe") || !fs.existsSync(executorPath)) {
    return buildFailureResult({
      status: "config_error",
      workspacePath: workspaceDir,
      executorPath: executorPath || undefined,
      startedAt,
      error:
        `Executor.exe não configurado ou não encontrado em '${executorPath || "(vazio)"}'. ` +
        "Configure 'executorPath' em Data7: Configurações ou passe `executorPath`.",
    });
  }

  const connectionId = (
    options.connectionId ??
    projectConfig?.databaseConnectionId ??
    configuration.databaseConnectionId
  ).trim();
  if (!connectionId) {
    const availableConnections = loadAvailableConnectionsFromExecutorDir(executorPath);
    return buildFailureResult({
      status: "config_error",
      workspacePath: workspaceDir,
      executorPath,
      availableConnections,
      startedAt,
      error:
        "ID de conexão do banco de dados não configurado. " +
        "Defina `opcoes.identificacaoBancoDados` em data7.json, `databaseConnectionId` nas configurações da extensão ou informe `connectionId`.",
    });
  }

  const companyCode =
    options.companyCode ?? projectConfig?.opcoes.codEmpresa ?? configuration.companyCode;
  const branchCode =
    options.branchCode ?? projectConfig?.opcoes.codFilial ?? configuration.branchCode;
  const userName = options.userName ?? projectConfig?.opcoes.nomeUsuario ?? configuration.userName;

  if (options.syncDependencies !== false) {
    try {
      await ModuleOrchestrator.syncDependencies(workspaceDir);
    } catch (err: unknown) {
      return buildFailureResult({
        status: "build_failed",
        workspacePath: workspaceDir,
        executorPath,
        startedAt,
        error: `Falha ao sincronizar dependências: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  if (!options.skipLint) {
    const lintResult = await lintWorkspaceProject({
      workspacePath: workspaceDir,
      includeUnusedCode: false,
      severityFilter: "error",
    });
    if (lintResult.summary.errors > 0) {
      const lintErrors: RunLintErrorItem[] = [];
      for (const [file, diags] of Object.entries(lintResult.byFile)) {
        for (const diag of diags) {
          lintErrors.push({
            file,
            line: diag.range.start.line + 1,
            character: diag.range.start.character + 1,
            code: diag.code,
            message: diag.message,
          });
        }
      }
      return {
        status: "lint_failed",
        ok: false,
        workspacePath: workspaceDir,
        executorPath,
        exitCode: null,
        timedOut: false,
        durationMs: Date.now() - startedAt,
        error: `Execução cancelada. O linter encontrou ${lintResult.summary.errors} erro(s) no projeto.`,
        lintErrors,
        compilerErrors: [],
        stdout: "",
        loggerOutput: "",
        output: lintErrors
          .map((e) => `${e.file}:${e.line}:${e.character}: [${String(e.code)}] ${e.message}`)
          .join("\n"),
      };
    }
  }

  const interceptPrint = options.interceptPrint ?? isPrintInterceptionEnabled(configuration);
  const sugarOptions: SugarEngineOptions = resolveSugarOptionsFromConfiguration(configuration);
  const vscodeLoggerFilePath = interceptPrint ? prepareVSCodeLoggerFile(workspaceDir) : undefined;
  const runProjectFilePath = getRunProjectFilePath(workspaceDir, projectFilePath);

  try {
    BuildCache.ensureProjectBuilt(workspaceDir, runProjectFilePath, {
      ...(vscodeLoggerFilePath ? { vscodeLoggerFilePath } : {}),
      genericsEnabled: configuration.features.language.generics,
      sugarOptions,
      stackTraceEnabled: configuration.features.language.stackTrace,
      stackTraceLocationMode: "source",
      interceptPrintEnabled: interceptPrint,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return buildFailureResult({
      status: "build_failed",
      workspacePath: workspaceDir,
      runProjectFilePath,
      executorPath,
      startedAt,
      error: `Falha na compilação antes de executar: ${message}`,
    });
  }

  const timeoutMs = clampTimeoutMs(options.timeoutMs);
  const execArgs = buildExecutorArgs({
    connectionId,
    companyCode,
    branchCode,
    userName,
    projectFilePath: runProjectFilePath,
  });

  const spawnFn = deps.spawn ?? spawn;
  const execResult = await executeChildProcess(spawnFn, executorPath, execArgs, {
    cwd: path.dirname(runProjectFilePath),
    env: createExecutorEnvironment(executorPath),
    timeoutMs,
    onOutputChunk: options.onOutputChunk,
    forceKillTreeOnWindows: deps.spawn === undefined,
  });

  const loggerOutput =
    vscodeLoggerFilePath && fs.existsSync(vscodeLoggerFilePath)
      ? fs.readFileSync(vscodeLoggerFilePath, "utf-8")
      : "";

  const stdout = execResult.stdout;
  const output = formatCombinedOutput(stdout, loggerOutput);
  const compilerErrors = parseData7CompilerErrors(stdout);

  let status: ProjectRunStatus;
  let error: string | undefined;
  if (execResult.spawnError) {
    status = "executor_failed";
    error = `Falha ao iniciar o Executor Data7: ${execResult.spawnError}`;
  } else if (execResult.timedOut) {
    status = "timed_out";
    error = `Execução excedeu o tempo limite de ${timeoutMs} ms e foi encerrada.`;
  } else if (execResult.exitCode !== 0) {
    status = "executor_failed";
    error = `Executor terminou com código ${execResult.exitCode ?? "desconhecido"}.`;
  } else {
    status = "passed";
  }

  return {
    status,
    ok: status === "passed",
    workspacePath: workspaceDir,
    runProjectFilePath,
    executorPath,
    exitCode: execResult.exitCode,
    timedOut: execResult.timedOut,
    durationMs: Date.now() - startedAt,
    ...(error ? { error } : {}),
    lintErrors: [],
    compilerErrors,
    stdout,
    loggerOutput,
    output,
  };
}

function clampTimeoutMs(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return DEFAULT_RUN_TIMEOUT_MS;
  }
  return Math.max(1000, Math.min(Math.trunc(raw), MAX_RUN_TIMEOUT_MS));
}

async function executeChildProcess(
  spawnFn: typeof spawn,
  executablePath: string,
  args: readonly string[],
  options: {
    readonly cwd: string;
    readonly env: NodeJS.ProcessEnv;
    readonly timeoutMs: number;
    readonly onOutputChunk?: (chunk: string) => void;
    readonly forceKillTreeOnWindows: boolean;
  },
): Promise<{
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly spawnError?: string;
}> {
  return new Promise((resolve) => {
    const chunks: string[] = [];
    let timedOut = false;
    let settled = false;

    const finish = (result: {
      readonly exitCode: number | null;
      readonly timedOut: boolean;
      readonly spawnError?: string;
    }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ...result,
        stdout: chunks.join(""),
      });
    };

    const child = spawnFn(executablePath, [...args], {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const pushChunk = (data: Buffer | string): void => {
      const text = typeof data === "string" ? data : data.toString("utf-8");
      if (!text) return;
      chunks.push(text);
      options.onOutputChunk?.(text);
    };

    child.stdout?.on("data", pushChunk);
    child.stderr?.on("data", pushChunk);

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (options.forceKillTreeOnWindows && process.platform === "win32" && child.pid) {
          spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
            shell: false,
            stdio: "ignore",
            windowsHide: true,
          });
        } else {
          child.kill("SIGKILL");
        }
      } catch {
        // Ignore termination failures when process already exited.
      }
      // Guarantee resolution even if child handles remain open briefly after kill.
      setTimeout(() => {
        finish({ exitCode: null, timedOut: true });
      }, 250);
    }, options.timeoutMs);

    child.once("error", (err: Error) => {
      finish({ exitCode: null, timedOut: false, spawnError: err.message });
    });

    child.once("close", (code: number | null) => {
      finish({ exitCode: code, timedOut });
    });
  });
}

function formatCombinedOutput(stdout: string, loggerOutput: string): string {
  const trimmedStdout = stdout.trimEnd();
  const trimmedLogger = loggerOutput.trimEnd();
  if (trimmedStdout && trimmedLogger) {
    return `${trimmedStdout}\n\n--- Data7 Logs (mod_logger) ---\n${trimmedLogger}`;
  }
  return trimmedStdout || trimmedLogger;
}

function buildFailureResult(input: {
  readonly status: ProjectRunStatus;
  readonly workspacePath: string | null;
  readonly runProjectFilePath?: string;
  readonly executorPath?: string;
  readonly availableConnections?: readonly ExecutorConnectionInfo[];
  readonly startedAt: number;
  readonly error: string;
}): RunData7ProjectResult {
  return {
    status: input.status,
    ok: false,
    workspacePath: input.workspacePath,
    ...(input.runProjectFilePath ? { runProjectFilePath: input.runProjectFilePath } : {}),
    ...(input.executorPath ? { executorPath: input.executorPath } : {}),
    ...(input.availableConnections && input.availableConnections.length > 0
      ? { availableConnections: input.availableConnections }
      : {}),
    exitCode: null,
    timedOut: false,
    durationMs: Date.now() - input.startedAt,
    error: input.error,
    lintErrors: [],
    compilerErrors: [],
    stdout: "",
    loggerOutput: "",
    output: input.error,
  };
}

function pickFirstXmlRecord(
  parent: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> | undefined {
  for (const key of keys) {
    const rec = xmlRecord(parent, key);
    if (Object.keys(rec).length > 0) return rec;
  }
  return undefined;
}
