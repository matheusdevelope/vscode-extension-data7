import * as fs from "fs";
import * as path from "path";
import { DependencyScanner } from "../analysis/dependency-scanner";
import { parseBasic } from "../project/parser";
import { selectPublishableModuleSources } from "./module-source-packaging";

export const MODULE_README_FILENAME = "README.md";

export const MODULE_README_PROMPT = `Generate a single README.md at the root of this Data7 project. This file is the module contract for AI agents: consumers of the module must be able to use the API without opening every .bas file. Only open implementation files if you need to confirm a detail that is not clear from the public source.

Goal
- Describe the module itself: purpose, capabilities, namespaces, types, methods, parameters, inputs, and outputs.
- Serve as a contract shell of the real implementation, not a Data7 language tutorial.
- Do not invent APIs. Read the public .bas files and document only what actually exists.

Do NOT include (already covered by the Data7 language MCP)
- Syntax rules: Sub New / MyBase.New, Sub Free / MyBase.Free, Dispose, Dim with the same name as a type, Property Set via _setX, reserved Create/Register, Shared Function returning an object, IsValue(TEnum), nested assignment, pragma, language case-insensitivity, "one namespace per file", "call Enun with ()".
- Any section like "Data7 rules that break consumers".
- Do not teach TTObject, TTList, Enun, or VCL. Mention a language type only if it appears as a parameter or return type of this module.

Include
1. Title = module name. 2-4 sentences: what it does, what it does NOT do (belongs to the consumer), version, dependencies (data7.json).
2. Short notice: this file is the contract; do not open .bas files to use the module.
3. "Quick Start (Minimal)": a real, compilable Basic snippet showing the happy path. Comments only about the module (what each line configures).
4. "Namespace Map": table File | Namespace | Types. One namespace per file, matching the project.
5. Sections grouped by module area (not loose per file). For each public type:
   - one-sentence role
   - relevant members in a table or Basic shell (signature + in/out comment)
   - module defaults and sentinel values (-1, empty string, Selected=True, etc.)
   - what throws, what returns NULL, what is a no-op
6. Internal flows only when complex and relevant to usage: phase order, how headers are detected, what is ignored, what Selected filters, when Close writes, how the catalog resolves string->type.
7. "Extending (Consumer Project)": how to inherit/register types from this module. No UI in this core section if the module has no UI.
8. "Module Notes": 4-8 bullets covering only behavior of THIS code (list ownership, flags, persistence, canonical tests). Nothing about general language rules.

Format
- Write the README.md in English. Put type/method/file names in \`backticks\`.
- Basic shell, not copied implementation. No method bodies; at most numbered algorithm comments.
- Tables for properties. Basic blocks for constructors, methods, and Enuns.
- Document Add/Make/MakeByName if that is the API; do not explain what is a reserved keyword.
- Module string contracts (ListaOpcoes, filters, extensions) must include literal examples.
- Overridable hooks: list name and purpose, without body.
- Ignore ToString/Clone/AssignFrom/GetID/Free/Dispose unless they have special semantics in this module.
- Principal.bas and tests: mention the test entrypoint if one exists (e.g. TXxxxTests.RunAll) and what it covers. Do not document the runner.

Definition of Done
- An agent can assemble, extend, and call the module using only this README.
- Zero paragraphs explaining "how to write Data7".
- No signature that does not exist in the source.`;

export class MissingModuleReadmeError extends Error {
  public readonly suggestedPrompt = MODULE_README_PROMPT;

  constructor() {
    super(
      "Publicação abortada: é obrigatório existir um arquivo 'README.md' na raiz do projeto (no mesmo nível de 'data7.json'). Esse arquivo deve ser um resumo do módulo que será consultado pelos agentes de IA para evitar que tenham que analisar o projeto inteiro para entender o funcionamento.",
    );
    this.name = "MissingModuleReadmeError";
  }
}

export interface ValidatedPublishableSources {
  readonly srcDir: string;
  readonly publishableFiles: readonly string[];
}

/**
 * Finds a README.md file (case-insensitive) directly inside `workspaceDir`.
 * Prefers exact `README.md` if multiple casings exist on case-sensitive filesystems.
 */
export function findModuleReadmePath(workspaceDir: string): string | undefined {
  if (!fs.existsSync(workspaceDir)) return undefined;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(workspaceDir, { withFileTypes: true });
  } catch {
    return undefined;
  }

  let fallbackMatch: string | undefined;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (entry.name === MODULE_README_FILENAME) {
      return path.join(workspaceDir, entry.name);
    }
    if (fallbackMatch === undefined && entry.name.toLowerCase() === "readme.md") {
      fallbackMatch = path.join(workspaceDir, entry.name);
    }
  }
  return fallbackMatch;
}

/**
 * Ensures `README.md` exists in the module root (alongside `data7.json`) and returns its path.
 * Throws {@link MissingModuleReadmeError} when missing.
 */
export function assertModuleReadmeExists(workspaceDir: string): string {
  const readmePath = findModuleReadmePath(workspaceDir);
  if (!readmePath) {
    throw new MissingModuleReadmeError();
  }
  return readmePath;
}

/**
 * Validates that `src/` exists, contains at least one publishable `.bas` with a declared
 * `Namespace`, and passes Data7 syntax parsing.
 */
export function validatePublishableModuleSources(
  workspaceDir: string,
): ValidatedPublishableSources {
  const srcDir = path.join(workspaceDir, "src");
  if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) {
    throw new Error("A pasta 'src' é obrigatória na raiz do módulo.");
  }

  const srcFiles = DependencyScanner.getFilesRecursive(srcDir, [".bas", ".d7form"]);
  if (srcFiles.length === 0) {
    throw new Error("A pasta 'src' deve conter pelo menos um arquivo de código.");
  }

  const publishableFiles = selectPublishableModuleSources(srcFiles);
  const publishableBas = publishableFiles.filter((f) => f.toLowerCase().endsWith(".bas"));
  if (publishableBas.length === 0) {
    throw new Error(
      "A pasta 'src' deve conter pelo menos um arquivo .bas com Namespace declarado. Arquivos sem Namespace (ex.: Principal.bas de desenvolvimento) não são publicados.",
    );
  }

  for (const filePath of publishableBas) {
    const code = fs.readFileSync(filePath, "utf-8");
    const result = parseBasic(code);
    if (result.errors && result.errors.length > 0) {
      const errMsgs = result.errors.map((e) => `linha ${e.loc.line}: ${e.message}`).join("; ");
      throw new Error(`Erro de compilação/sintaxe em '${path.basename(filePath)}': ${errMsgs}`);
    }
  }

  return { srcDir, publishableFiles };
}
