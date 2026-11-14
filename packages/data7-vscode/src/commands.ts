import * as vscode from "vscode";
import * as path from "path";

import { COMMAND_IDS, logger } from "@data7/core";

import { ActivationService } from "./services/activation-service";
import { BuildService } from "./services/build-service";
import { DependencyService } from "./services/dependency-service";
import { DocsService } from "./services/docs-service";
import { MCPService } from "./services/mcp-service";
import { ProjectService } from "./services/project-service";
import { RepositoryService } from "./services/repository-service";
import { PreviewService } from "./services/preview-service";
import { WorkspaceFixService } from "./services/workspace-fix-service";
import { DiagnosticService } from "./services/diagnostic-service";

/**
 * Registers every `data7.*` command contributed by the extension. Each entry
 * here must have a matching `contributes.commands` entry in `package.json`
 * (kept in lockstep through the {@link COMMAND_IDS} table in
 * `infra/constants.ts`).
 *
 * Lives outside `extension.ts` so the activation entry point stays focused on
 * orchestration only.
 */
export function registerCommands(context: vscode.ExtensionContext): void {
  const commands: [string, (...args: never[]) => unknown][] = [
    // Project commands
    [COMMAND_IDS.newProject, () => ProjectService.createNewProject()],
    [COMMAND_IDS.openProject, (uri: vscode.Uri) => ProjectService.openProject(uri)],
    [COMMAND_IDS.openDevStudio, () => BuildService.openInDevStudio()],
    [COMMAND_IDS.build, () => BuildService.build()],
    [COMMAND_IDS.runProject, () => BuildService.run()],
    [COMMAND_IDS.decompose, (uri: vscode.Uri) => ProjectService.decomposeActiveProject(uri)],

    // Module commands
    [
      COMMAND_IDS.installModule,
      async (moduleNameOrItem?: string | { moduleName?: string }) => {
        await DependencyService.installModule(resolveModuleName(moduleNameOrItem));
        await vscode.commands.executeCommand("data7.modules.refreshView");
      },
    ],
    [
      COMMAND_IDS.installModulesBulk,
      async (moduleNames: string[]) => {
        await DependencyService.installModules(moduleNames);
        await vscode.commands.executeCommand("data7.modules.refreshView");
      },
    ],
    [
      COMMAND_IDS.updateDependencies,
      async (moduleNameOrItem?: string | { moduleName?: string }) => {
        const moduleName = resolveModuleName(moduleNameOrItem);
        await DependencyService.updateModules(moduleName ? [moduleName] : undefined);
        await vscode.commands.executeCommand("data7.modules.refreshView");
      },
    ],
    [
      COMMAND_IDS.removeModule,
      async (moduleNameOrItem?: string | { moduleName?: string }) => {
        const moduleName = resolveModuleName(moduleNameOrItem);
        if (!moduleName) {
          vscode.window.showWarningMessage("Nenhum módulo informado para remoção.");
          return;
        }
        await DependencyService.removeModules([moduleName]);
        await vscode.commands.executeCommand("data7.modules.refreshView");
      },
    ],
    [
      COMMAND_IDS.importModuleToRepository,
      async () => {
        await RepositoryService.importModuleToRepository();
        await DependencyService.refreshActiveProject();
        await vscode.commands.executeCommand("data7.modules.refreshView");
      },
    ],
    [
      COMMAND_IDS.bulkImportToRepository,
      async () => {
        await RepositoryService.bulkImportToRepository();
        await DependencyService.refreshActiveProject();
        await vscode.commands.executeCommand("data7.modules.refreshView");
      },
    ],
    [COMMAND_IDS.exploreRepository, () => RepositoryService.exploreRepository()],
    [
      COMMAND_IDS.publishLocal,
      async () => {
        const activeProject = ProjectService.getActiveProject();
        if (!activeProject) {
          vscode.window.showWarningMessage(
            "Nenhum projeto ativo encontrado no workspace para publicação.",
          );
          return;
        }
        const projectName = path.basename(activeProject.workspaceDir);
        try {
          const { ModuleOrchestrator } = await import("@data7/core");
          await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: `Publicando módulo '${projectName}' localmente...`,
              cancellable: false,
            },
            async () => {
              await ModuleOrchestrator.publishModuleLocally(activeProject.workspaceDir);
            },
          );
          vscode.window.showInformationMessage(
            `Módulo '${projectName}' publicado localmente com sucesso!`,
          );
          await vscode.commands.executeCommand("data7.modules.refreshView");
        } catch (err: unknown) {
          await DependencyService.handlePublishError(err, "publicar módulo localmente");
        }
      },
    ],
    [
      COMMAND_IDS.publishOnline,
      async () => {
        const activeProject = ProjectService.getActiveProject();
        if (!activeProject) {
          vscode.window.showWarningMessage(
            "Nenhum projeto ativo encontrado no workspace para publicação.",
          );
          return;
        }
        const projectName = path.basename(activeProject.workspaceDir);
        try {
          const { ModuleOrchestrator } = await import("@data7/core");
          let prUrl: string | undefined;
          await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: `Publicando módulo '${projectName}' online...`,
              cancellable: false,
            },
            async () => {
              prUrl = await ModuleOrchestrator.publishModuleOnline(
                activeProject.workspaceDir,
                (userCode, verificationUri) => {
                  vscode.window
                    .showInformationMessage(
                      `Autenticação GitHub necessária. Código: ${userCode}`,
                      "Autorizar no GitHub",
                    )
                    .then((selection) => {
                      if (selection === "Autorizar no GitHub") {
                        vscode.env.openExternal(vscode.Uri.parse(verificationUri));
                      }
                    });
                },
              );
            },
          );
          vscode.window
            .showInformationMessage(
              `Módulo '${projectName}' publicado online com sucesso!`,
              "Ver Pull Request",
            )
            .then((selection) => {
              if (selection === "Ver Pull Request" && prUrl) {
                vscode.env.openExternal(vscode.Uri.parse(prUrl));
              }
            });
          await vscode.commands.executeCommand("data7.modules.refreshView");
        } catch (err: unknown) {
          await DependencyService.handlePublishError(err, "publicar módulo online");
        }
      },
    ],
    [
      COMMAND_IDS.unpublishOnline,
      async (moduleNameOrItem?: string | { moduleName?: string }) => {
        let moduleName = resolveModuleName(moduleNameOrItem);
        if (!moduleName) {
          moduleName = await vscode.window.showInputBox({
            prompt: "Digite o nome do módulo a remover do repositório online",
            placeHolder: "ex: forms",
          });
        }
        if (!moduleName) return;

        const confirmation = await vscode.window.showWarningMessage(
          `Remover o módulo "${moduleName}" do catálogo online? Isso abrirá um Pull Request de unpublish.`,
          { modal: true },
          "Abrir PR de remoção",
        );
        if (confirmation !== "Abrir PR de remoção") return;

        try {
          const { ModuleOrchestrator } = await import("@data7/core");
          let prUrl: string | undefined;
          await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: `Solicitando remoção online do módulo '${moduleName}'...`,
              cancellable: false,
            },
            async () => {
              prUrl = await ModuleOrchestrator.unpublishModuleOnline(
                moduleName as string,
                (userCode, verificationUri) => {
                  vscode.window
                    .showInformationMessage(
                      `Autenticação GitHub necessária. Código: ${userCode}`,
                      "Autorizar no GitHub",
                    )
                    .then((selection) => {
                      if (selection === "Autorizar no GitHub") {
                        vscode.env.openExternal(vscode.Uri.parse(verificationUri));
                      }
                    });
                },
              );
            },
          );
          vscode.window
            .showInformationMessage(
              `Solicitação de remoção do módulo '${moduleName}' criada.`,
              "Ver Pull Request",
            )
            .then((selection) => {
              if (selection === "Ver Pull Request" && prUrl) {
                vscode.env.openExternal(vscode.Uri.parse(prUrl));
              }
            });
          await vscode.commands.executeCommand("data7.modules.refreshView");
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          vscode.window.showErrorMessage(`Falha ao remover módulo online: ${message}`);
        }
      },
    ],
    [
      COMMAND_IDS.connectGitHub,
      async () => {
        const getSession = vscode.authentication?.getSession;
        if (typeof getSession !== "function") {
          vscode.window.showWarningMessage(
            "Provedor de autenticação do GitHub não está disponível neste ambiente.",
          );
          return;
        }
        try {
          const session = await getSession("github", ["read:user"], { createIfNone: true });
          if (session?.accessToken) {
            const { RepositoryQueryService } = await import("@data7/core");
            RepositoryQueryService.clearRateLimitCooldown();
            RepositoryQueryService.invalidateOnlineCatalogTtl();
            vscode.window.showInformationMessage(
              `GitHub conectado (${session.account.label}). Consultas de módulos agora usam limite autenticado (5.000 req/h).`,
            );
            await vscode.commands.executeCommand("data7.modules.refreshView");
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          vscode.window.showErrorMessage(`Falha ao autenticar no GitHub: ${message}`);
        }
      },
    ],
    [
      COMMAND_IDS.refreshOnlineCatalog,
      async () => {
        try {
          const { RepositoryQueryService } = await import("@data7/core");
          let count = 0;
          await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: "Atualizando catálogo de módulos online...",
              cancellable: false,
            },
            async () => {
              const entries = await RepositoryQueryService.listOnlineModuleEntries(true);
              count = entries.length;
            },
          );
          await vscode.commands.executeCommand("data7.modules.refreshView");
          vscode.window.showInformationMessage(
            `Catálogo online atualizado (${count} módulo(s) disponível(is)).`,
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          vscode.window.showErrorMessage(`Falha ao atualizar catálogo online: ${message}`);
        }
      },
    ],
    [
      COMMAND_IDS.suggestDependencies,
      async () => {
        vscode.window.showInformationMessage(
          "A sugestão automática de dependências está temporariamente desativada na nova arquitetura.",
        );
      },
    ],

    // Linter/Fixer commands
    [COMMAND_IDS.runLinter, () => DiagnosticService.lintWorkspace(true)],
    [COMMAND_IDS.restartAnalysis, () => DiagnosticService.restartAnalysis()],
    [COMMAND_IDS.fixActiveFile, () => WorkspaceFixService.fixActiveEditor()],
    [COMMAND_IDS.fixAllWorkspace, () => WorkspaceFixService.fixAllWorkspace()],

    // Preview commands
    [COMMAND_IDS.previewTranspiledCode, () => PreviewService.showPreview(true)],
    [COMMAND_IDS.previewTranspiledCodeActive, () => PreviewService.showPreview(false)],

    // Documentation commands
    [COMMAND_IDS.generateSystemLibraryDocs, () => DocsService.generateDocs()],
    [COMMAND_IDS.injectSystemLibraryDocs, () => DocsService.injectIntoAgentsMd()],

    // MCP commands
    [COMMAND_IDS.installMcpServer, () => MCPService.installMcpServer(context)],
    [COMMAND_IDS.previewMcpClientConfig, () => MCPService.previewClientConfig(context)],

    // Utility commands
    [COMMAND_IDS.openParentFolder, () => ActivationService.openParentFolder()],
    [
      COMMAND_IDS.showOutput,
      () => {
        logger.show();
      },
    ],
  ];

  for (const [id, handler] of commands) {
    context.subscriptions.push(
      vscode.commands.registerCommand(id, handler as (...args: unknown[]) => unknown),
    );
  }
}

function resolveModuleName(
  value: string | { moduleName?: string } | undefined,
): string | undefined {
  if (typeof value === "string") return value;
  if (value && typeof value.moduleName === "string") return value.moduleName;
  return undefined;
}
