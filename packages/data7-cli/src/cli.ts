#!/usr/bin/env node
import {
  Builder,
  createNodeAnalysisHost,
  installAnalysisHost,
  lintWorkspaceProject,
  loadDotEnv,
  MissingModuleReadmeError,
  ModuleOrchestrator,
  resolveExtensionSettingsFilePath,
  runData7Project,
  setRepoBasPathOverride,
  workspaceFolderFromPath,
} from "@data7/core";
import * as fs from "fs";
import * as path from "path";

loadDotEnv(process.cwd());

const rawArgs = process.argv.slice(2);
const command = rawArgs[0];

if (!command) {
  printHelp();
  process.exit(1);
}

interface ParsedFlags {
  readonly positionals: string[];
  readonly workspace?: string;
  readonly settings?: string;
  readonly timeoutMs?: number;
  readonly connectionId?: string;
  readonly executorPath?: string;
  readonly noSync: boolean;
  readonly skipLint: boolean;
  readonly includeUnused: boolean;
  readonly sync: boolean;
  readonly json: boolean;
}

function parseFlags(argv: readonly string[]): ParsedFlags {
  const positionals: string[] = [];
  let workspace: string | undefined;
  let settings: string | undefined;
  let timeoutMs: number | undefined;
  let connectionId: string | undefined;
  let executorPath: string | undefined;
  let noSync = false;
  let skipLint = false;
  let includeUnused = false;
  let sync = false;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? "";
    if (token === "--no-sync") noSync = true;
    else if (token === "--skip-lint") skipLint = true;
    else if (token === "--unused") includeUnused = true;
    else if (token === "--sync") sync = true;
    else if (token === "--json") json = true;
    else if (token.startsWith("--workspace=")) workspace = token.slice("--workspace=".length);
    else if (token === "--workspace" && argv[i + 1]) workspace = argv[++i];
    else if (token.startsWith("--settings=")) settings = token.slice("--settings=".length);
    else if (token === "--settings" && argv[i + 1]) settings = argv[++i];
    else if (token.startsWith("--connection=")) connectionId = token.slice("--connection=".length);
    else if (token === "--connection" && argv[i + 1]) connectionId = argv[++i];
    else if (token.startsWith("--executor=")) executorPath = token.slice("--executor=".length);
    else if (token === "--executor" && argv[i + 1]) executorPath = argv[++i];
    else if (token.startsWith("--timeout=")) {
      const parsed = Number.parseInt(token.slice("--timeout=".length), 10);
      if (Number.isFinite(parsed)) timeoutMs = parsed;
    } else if (token === "--timeout" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i] ?? "", 10);
      if (Number.isFinite(parsed)) timeoutMs = parsed;
    } else if (!token.startsWith("--")) {
      positionals.push(token);
    }
  }

  return {
    positionals,
    workspace,
    settings,
    timeoutMs,
    connectionId,
    executorPath,
    noSync,
    skipLint,
    includeUnused,
    sync,
    json,
  };
}

const parsed = parseFlags(rawArgs.slice(1));
const workspaceDir = path.resolve(parsed.workspace ?? process.cwd());

const resolvedSettings = resolveExtensionSettingsFilePath({
  explicitPath: parsed.settings,
  scriptPath: process.argv[1],
  discoverIdeFallback: true,
});
if (resolvedSettings) {
  const siblingRepoDir = path.join(path.dirname(resolvedSettings), "repository");
  if (fs.existsSync(siblingRepoDir)) {
    setRepoBasPathOverride(siblingRepoDir);
  }
}

installAnalysisHost(
  createNodeAnalysisHost({
    workspaceFolders: [workspaceFolderFromPath(workspaceDir)],
    settingsPath: resolvedSettings,
    discoverIdeSettingsFallback: true,
  }),
);

async function run(): Promise<void> {
  switch (command) {
    case "sync":
      console.log(`[data7-cli] Sincronizando dependências no workspace: ${workspaceDir}...`);
      try {
        const synced = await ModuleOrchestrator.syncDependencies(workspaceDir);
        if (synced.length > 0) {
          console.log(`[data7-cli] Sincronização concluída com sucesso:`);
          synced.forEach((s) => console.log(`  - ${s}`));
        } else {
          console.log(`[data7-cli] Todas as dependências já estão sincronizadas.`);
        }
      } catch (err: any) {
        console.error(`[data7-cli] Erro ao sincronizar dependências: ${err.message}`);
        process.exit(1);
      }
      break;

    case "publish-local":
      console.log(`[data7-cli] Publicando módulo localmente a partir de: ${workspaceDir}...`);
      try {
        await ModuleOrchestrator.publishModuleLocally(workspaceDir);
        console.log(`[data7-cli] Módulo publicado localmente com sucesso!`);
      } catch (err: any) {
        console.error(`[data7-cli] Erro ao publicar módulo localmente: ${err.message}`);
        if (err instanceof MissingModuleReadmeError) {
          console.error(
            `\n[data7-cli] Sugestão de prompt para gerar o README.md:\n\n${err.suggestedPrompt}\n`,
          );
        }
        process.exit(1);
      }
      break;

    case "publish-online":
      console.log(`[data7-cli] Iniciando publicação online a partir de: ${workspaceDir}...`);
      try {
        const prUrl = await ModuleOrchestrator.publishModuleOnline(
          workspaceDir,
          (userCode, verificationUri) => {
            console.log(`\n=============================================================`);
            console.log(`AUTENTICAÇÃO NECESSÁRIA COM O GITHUB`);
            console.log(`Por favor, acesse o link no seu navegador:`);
            console.log(`  ${verificationUri}`);
            console.log(`E insira o seguinte código de ativação:`);
            console.log(`  ${userCode}`);
            console.log(`=============================================================\n`);
          },
        );
        console.log(`\n[data7-cli] Módulo publicado e Pull Request criado com sucesso!`);
        console.log(`[data7-cli] Link do PR: ${prUrl}`);
      } catch (err: any) {
        console.error(`[data7-cli] Erro ao publicar módulo online: ${err.message}`);
        if (err instanceof MissingModuleReadmeError) {
          console.error(
            `\n[data7-cli] Sugestão de prompt para gerar o README.md:\n\n${err.suggestedPrompt}\n`,
          );
        }
        process.exit(1);
      }
      break;

    case "unpublish-online": {
      const moduleName = parsed.positionals[0];
      if (!moduleName) {
        console.error(
          "[data7-cli] Erro: informe o nome do módulo. Ex.: data7 unpublish-online forms",
        );
        process.exit(1);
      }
      console.log(`[data7-cli] Solicitando remoção online do módulo: ${moduleName}...`);
      try {
        const prUrl = await ModuleOrchestrator.unpublishModuleOnline(
          moduleName,
          (userCode, verificationUri) => {
            console.log(`\n=============================================================`);
            console.log(`AUTENTICAÇÃO NECESSÁRIA COM O GITHUB`);
            console.log(`Por favor, acesse o link no seu navegador:`);
            console.log(`  ${verificationUri}`);
            console.log(`E insira o seguinte código de ativação:`);
            console.log(`  ${userCode}`);
            console.log(`=============================================================\n`);
          },
        );
        console.log(`\n[data7-cli] Pull Request de remoção criado com sucesso!`);
        console.log(`[data7-cli] Link do PR: ${prUrl}`);
      } catch (err: any) {
        console.error(`[data7-cli] Erro ao remover módulo online: ${err.message}`);
        process.exit(1);
      }
      break;
    }

    case "build":
      console.log(`[data7-cli] Compilando projeto no workspace: ${workspaceDir}...`);
      try {
        const projectFilePath = findProjectFile(workspaceDir);
        if (!projectFilePath) {
          console.error(`[data7-cli] Erro: Arquivo de projeto .7proj não encontrado no workspace.`);
          process.exit(1);
        }

        Builder.buildProject(workspaceDir, projectFilePath);
        console.log(`[data7-cli] Compilação concluída com sucesso!`);
      } catch (err: any) {
        console.error(`[data7-cli] Erro durante a compilação: ${err.message}`);
        process.exit(1);
      }
      break;

    case "lint": {
      if (!parsed.json) {
        console.log(`[data7-cli] Executando análise estática (linter)...`);
      }
      try {
        const targetFiles = parsed.positionals.length > 0 ? parsed.positionals : undefined;
        const result = await lintWorkspaceProject({
          workspacePath: workspaceDir,
          files: targetFiles,
          includeUnusedCode: parsed.includeUnused ? true : undefined,
          syncDependencies: parsed.sync,
        });

        if (parsed.json) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          if (result.missingFiles.length > 0) {
            console.error(
              `[data7-cli] Arquivo(s) não encontrado(s): ${result.missingFiles.join(", ")}`,
            );
          }
          for (const [file, diags] of Object.entries(result.byFile)) {
            if (diags.length === 0) continue;
            console.log(`\nArquivo: ${file}`);
            for (const diag of diags) {
              const label = diag.severityLabel.toUpperCase();
              console.log(
                `  [${label}] Linha ${diag.range.start.line + 1}:${diag.range.start.character + 1} (${String(diag.code)}): ${diag.message}`,
              );
            }
          }
          console.log(
            `\n[data7-cli] Linter finalizado (${result.filesAnalysed} arquivo(s), ${result.indexedModuleFiles} de data7_modules/): ${result.summary.errors} erro(s), ${result.summary.warnings} aviso(s), ${result.summary.hints} hint(s).`,
          );
        }

        if (result.summary.errors > 0 || result.missingFiles.length > 0) {
          process.exit(1);
        }
      } catch (err: any) {
        console.error(`[data7-cli] Erro ao executar linter: ${err.message}`);
        process.exit(1);
      }
      break;
    }

    case "run": {
      if (!parsed.json) {
        console.log(`[data7-cli] Executando projeto (fluxo F5) em: ${workspaceDir}...`);
      }
      try {
        const result = await runData7Project({
          workspacePath: workspaceDir,
          timeoutMs: parsed.timeoutMs,
          syncDependencies: !parsed.noSync,
          skipLint: parsed.skipLint,
          connectionId: parsed.connectionId,
          executorPath: parsed.executorPath,
          onOutputChunk: parsed.json
            ? undefined
            : (chunk) => {
                process.stdout.write(chunk);
              },
        });

        if (parsed.json) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          if (!result.stdout && result.output) {
            console.log(result.output);
          } else if (result.loggerOutput) {
            console.log(`\n--- Data7 Logs (mod_logger) ---\n${result.loggerOutput}`);
          }
          if (result.error) {
            console.error(`\n[data7-cli] ${result.error}`);
          }
        }

        if (!result.ok) {
          process.exit(1);
        }
      } catch (err: any) {
        console.error(`[data7-cli] Erro ao executar projeto: ${err.message}`);
        process.exit(1);
      }
      break;
    }

    case "help":
    default:
      printHelp();
      break;
  }
}

function printHelp(): void {
  console.log(`
Uso: data7 <comando> [opções]

Comandos disponíveis:
  sync            Sincroniza e instala as dependências declaradas no data7.json.
  build           Compila o projeto Data7 (.7proj) ativo no workspace.
  lint [arquivos] Executa o linter completo ou parcial (com data7_modules/). Opções: --unused, --sync, --json, --workspace <dir>, --settings <json>.
  run             Executa o projeto no Executor Data7 (fluxo F5) e exibe o output. Opções: --timeout <ms>, --connection <id>, --executor <path>, --no-sync, --skip-lint, --json.
  publish-local   Publica o módulo atual localmente de forma privada.
  publish-online  Publica o módulo online criando Fork e Pull Request no GitHub.
  unpublish-online <module>  Abre um PR para remover um módulo do catálogo online.
  help            Exibe este menu de ajuda.
`);
}

function findProjectFile(dir: string): string | null {
  const files = fs.readdirSync(dir);
  for (const file of files) {
    if (file.toLowerCase().endsWith(".7proj")) {
      return path.join(dir, file);
    }
  }
  return null;
}

void run();
