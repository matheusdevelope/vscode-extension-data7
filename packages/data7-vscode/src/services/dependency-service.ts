import * as vscode from "vscode";
import { ProjectService } from "./project-service";
import { DiagnosticService } from "./diagnostic-service";
import {
  Builder,
  WorkspaceSymbolIndexer,
  logger,
  MissingModuleReadmeError,
  MODULE_README_PROMPT,
  ModuleOrchestrator,
  readConfiguration,
  resolveSugarOptionsFromConfiguration,
  type ModuleOperationResult,
} from "@data7/core";
import * as path from "path";
import * as fs from "fs";

export interface DependencyDetectionResult {
  synced: string[];
  missing: string[];
}

export class DependencyService {
  public static async syncProjectData7Modules(
    workspaceDir: string,
    _dependencies?: Record<string, string>,
  ): Promise<string[]> {
    const synced = await ModuleOrchestrator.syncDependencies(workspaceDir);
    await this.indexData7Modules(workspaceDir);
    return synced;
  }

  public static async detectAndSyncProjectDependencies(
    workspaceDir: string,
    opts: { silent?: boolean } = {},
  ): Promise<DependencyDetectionResult> {
    const synced = await this.syncProjectData7Modules(workspaceDir);
    if (!opts.silent && synced.length > 0) {
      vscode.window.showInformationMessage(`Módulos sincronizados: ${synced.join(", ")}`);
    }
    return { synced, missing: [] };
  }

  public static async refreshActiveProject(opts: { silent?: boolean } = {}): Promise<void> {
    // Minimal refresh without auto-syncing
    const project = ProjectService.getActiveProject();
    if (!project) return;

    try {
      await this.syncProjectData7Modules(project.workspaceDir);
      const configuration = readConfiguration();
      Builder.buildProject(project.workspaceDir, project.projectFilePath, undefined, {
        genericsEnabled: configuration.features.language.generics,
        sugarOptions: resolveSugarOptionsFromConfiguration(configuration),
        stackTraceEnabled: configuration.features.language.stackTrace,
        interceptPrintEnabled: configuration.features.language.interceptPrint,
      });
      DiagnosticService.refreshAllActive();
    } catch (err) {
      logger.error("Falha ao atualizar projeto.", err);
    }
  }

  public static scheduleWorkspaceDependencyRefresh(workspaceDir: string): void {
    // Deprecated. No auto-refresh based on typing anymore.
  }

  public static async refreshWorkspaceDependencies(
    workspaceDir: string,
  ): Promise<DependencyDetectionResult> {
    return this.detectAndSyncProjectDependencies(workspaceDir, { silent: true });
  }

  public static async installModule(moduleName?: string): Promise<void> {
    if (!moduleName) {
      moduleName = await vscode.window.showInputBox({
        prompt: "Digite o nome do módulo a ser instalado",
        placeHolder: "ex: mod_buttonedtextbox",
      });
    }
    if (!moduleName) return;

    await this.installModules([moduleName]);
  }

  public static async installModules(moduleNames: string[]): Promise<void> {
    await this.runModuleOperation(
      "Instalando módulos...",
      async (workspaceDir) => ModuleOrchestrator.installModules(workspaceDir, moduleNames),
      "instalados",
    );
  }

  public static async updateModules(moduleNames?: string[]): Promise<void> {
    await this.runModuleOperation(
      moduleNames && moduleNames.length > 0
        ? "Atualizando módulos..."
        : "Atualizando dependências...",
      async (workspaceDir) => ModuleOrchestrator.updateModules(workspaceDir, moduleNames),
      "atualizados",
    );
  }

  public static async removeModules(moduleNames: string[]): Promise<void> {
    await this.runModuleOperation(
      "Removendo módulos...",
      async (workspaceDir) => ModuleOrchestrator.removeModules(workspaceDir, moduleNames),
      "removidos",
    );
  }

  private static async runModuleOperation(
    title: string,
    operation: (workspaceDir: string) => Promise<ModuleOperationResult>,
    doneLabel: string,
  ): Promise<void> {
    const project = ProjectService.getActiveProject();
    if (!project) {
      vscode.window.showWarningMessage("Nenhum projeto ativo. Abra um projeto Data7 primeiro.");
      return;
    }

    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title,
        cancellable: false,
      },
      async () => {
        try {
          const result = await operation(project.workspaceDir);
          const changed = [...result.installed, ...result.updated, ...result.removed];
          if (changed.length > 0) {
            vscode.window.showInformationMessage(`Módulos ${doneLabel}: ${changed.join(", ")}`);
          } else if (result.synced.length > 0) {
            vscode.window.showInformationMessage(
              `Módulos sincronizados: ${result.synced.join(", ")}`,
            );
          } else {
            vscode.window.showInformationMessage("Nenhum módulo precisou ser alterado.");
          }
          if (result.missing.length > 0) {
            vscode.window.showWarningMessage(
              `Módulos não encontrados: ${result.missing.join(", ")}`,
            );
          }
          await this.refreshActiveProject();
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          vscode.window.showErrorMessage(`Falha ao gerenciar módulos: ${message}`);
        }
      },
    );
  }

  public static async updateDependencies(): Promise<void> {
    await this.updateModules();
  }

  public static async publishModule(): Promise<void> {
    const project = ProjectService.getActiveProject();
    if (!project) {
      vscode.window.showWarningMessage("Nenhum projeto ativo.");
      return;
    }

    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: "Publicando módulo localmente...",
        cancellable: false,
      },
      async () => {
        try {
          await ModuleOrchestrator.publishModuleLocally(project.workspaceDir);
          vscode.window.showInformationMessage("Módulo publicado localmente com sucesso!");
        } catch (err: unknown) {
          await this.handlePublishError(err, "publicar módulo");
        }
      },
    );
  }

  /**
   * Presents module publish errors, offering clipboard/editor actions for the suggested
   * README.md prompt when the failure is a missing root README.md.
   */
  public static async handlePublishError(err: unknown, contextLabel: string): Promise<void> {
    if (err instanceof MissingModuleReadmeError) {
      const choice = await vscode.window.showErrorMessage(
        err.message,
        {
          modal: true,
          detail:
            "Crie um arquivo README.md na raiz do módulo (no mesmo nível de data7.json). Use os botões abaixo para copiar ou abrir o prompt sugerido.",
        },
        "Copiar Prompt",
        "Abrir Prompt",
      );
      if (choice === "Copiar Prompt") {
        await vscode.env.clipboard.writeText(MODULE_README_PROMPT);
        vscode.window.showInformationMessage(
          "Prompt para geração do README.md copiado para a área de transferência.",
        );
      } else if (choice === "Abrir Prompt") {
        const doc = await vscode.workspace.openTextDocument({
          content: MODULE_README_PROMPT,
          language: "markdown",
        });
        await vscode.window.showTextDocument(doc);
      }
      return;
    }

    const message = err instanceof Error ? err.message : String(err);
    vscode.window.showErrorMessage(`Falha ao ${contextLabel}: ${message}`);
  }

  private static async indexData7Modules(workspaceDir: string): Promise<void> {
    const data7ModulesDir = path.join(workspaceDir, "data7_modules");
    if (fs.existsSync(data7ModulesDir)) {
      await WorkspaceSymbolIndexer.getInstance().indexDirectory(data7ModulesDir);
    }
  }
}
