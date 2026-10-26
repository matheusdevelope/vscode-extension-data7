import * as path from "path";
import { parseBasic, GenericsParserPlugin } from "../project/parser";
import { SugarEngine } from "../project/sugars";
import type { Node, CompilationUnit } from "../project/ast/ast";
import { getAnalysisHost } from "./analysis-host";

export interface SharedModuleInfo {
  moduleName: string;
  sourceFilePath: string;
  isProj: boolean;
  code?: string;
  version?: string;
}

export interface ModuleReference {
  readonly name: string;
  readonly isExplicit: boolean;
  readonly loc?: {
    readonly line: number;
    readonly character: number;
  };
}

export interface StripCommentsOptions {
  /** When the comment matches, leave the line unchanged (code + comment). */
  readonly preserveComment?: (comment: string) => boolean;
}

export class DependencyScanner {
  public static collectModuleReferences(content: string): ModuleReference[] {
    try {
      const { unit } = parseBasic(content, {
        plugins: [...new SugarEngine().createParserPlugins(), new GenericsParserPlugin()],
      });
      return this.collectModuleReferencesFromUnit(unit);
    } catch {
      return [];
    }
  }

  /**
   * Collects module references from a pre-parsed AST, avoiding a redundant parse
   * when the linter pipeline already owns the compilation unit.
   */
  public static collectModuleReferencesFromUnit(unit: CompilationUnit): ModuleReference[] {
    const references: ModuleReference[] = [];
    collectImportReferences(unit, references);
    return references;
  }
  public static scanSharedModules(sharedDir: string): Map<string, SharedModuleInfo> {
    return new Map();
  }
  public static getLocalModuleNames(srcDir: string): Set<string> {
    return collectNamesFromBasFiles(srcDir, (content) => this.getDeclaredNamespaces(content));
  }
  public static getLocalTypeNames(srcDir: string): Set<string> {
    return collectNamesFromBasFiles(srcDir, (content) => this.getDeclaredTypeNames(content));
  }
  public static getLocalValueNames(srcDir: string): Set<string> {
    return collectNamesFromBasFiles(srcDir, (content) => this.getDeclaredValueNames(content));
  }
  public static hasModuleImportedMarker(content: string): boolean {
    return false;
  }
  public static getModuleMarkedNamespaces(content: string): string[] {
    return [];
  }
  public static syncDependencies(a: any, b: any, c: any, d?: any, e?: any): string[] {
    return [];
  }
  public static getFilesRecursive(dir: string, extensions: string[]): string[] {
    let results: string[] = [];
    const hostFs = getAnalysisHost().fs;
    if (!hostFs.existsSync(dir)) {
      return results;
    }
    const list = hostFs.readdirSync(dir);
    list.forEach((file) => {
      const filePath = path.join(dir, file);
      const stat = hostFs.statSync(filePath);
      if (stat.isDirectory()) {
        results = results.concat(this.getFilesRecursive(filePath, extensions));
      } else {
        const ext = path.extname(filePath).toLowerCase();
        if (extensions.includes(ext)) {
          results.push(filePath);
        }
      }
    });
    return results;
  }

  public static isIgnoredNamespace(name: string): boolean {
    const lower = name.toLowerCase();
    const ignoredNames = new Set([
      "system",
      "forms",
      "sql",
      "data7",
      "collections",
      "drawing",
      "xml",
      "excel",
      "io",
      "environment",
      "dateutils",
      "datetime",
      "math",
      "net",
      "convert",
      "application",
      "me",
      "mybase",
      "vcl",
    ]);
    return ignoredNames.has(lower);
  }

  public static stripComments(line: string, options?: StripCommentsOptions): string {
    const trimmed = line.trim();
    const trimmedLower = trimmed.toLowerCase();
    if (
      trimmedLower.startsWith("'") ||
      trimmedLower.startsWith("rem ") ||
      trimmedLower === "rem" ||
      trimmedLower.startsWith("rem\t")
    ) {
      if (options?.preserveComment?.(trimmed)) return line;
      return "";
    }

    let inString = false;
    for (let index = 0; index < line.length; index++) {
      const char = line[index] ?? "";
      if (char === '"') {
        if (inString && line[index + 1] === '"') {
          index++;
          continue;
        }
        inString = !inString;
        continue;
      }
      if (!inString && char === "'") {
        const comment = line.slice(index);
        if (options?.preserveComment?.(comment)) return line;
        return line.slice(0, index);
      }
    }
    return line;
  }

  public static getDeclaredNamespaces(content: string): string[] {
    const { unit } = parseBasic(content, {
      plugins: [...new SugarEngine().createParserPlugins(), new GenericsParserPlugin()],
    });
    return unit.members
      .filter((member) => member.kind === "NamespaceDeclaration")
      .map((member) => member.name);
  }

  public static getDeclaredTypeNames(content: string): string[] {
    const { unit } = parseBasic(content, {
      plugins: [...new SugarEngine().createParserPlugins(), new GenericsParserPlugin()],
    });
    const names: string[] = [];
    collectDeclaredTypeNames(unit, names);
    return names;
  }

  public static getDeclaredValueNames(content: string): string[] {
    const { unit } = parseBasic(content, {
      plugins: [...new SugarEngine().createParserPlugins(), new GenericsParserPlugin()],
    });
    const names: string[] = [];
    collectDeclaredValueNames(unit, names);
    return names;
  }
}

function collectImportReferences(node: Node | undefined, references: ModuleReference[]): void {
  if (!node) return;
  switch (node.kind) {
    case "CompilationUnit":
      for (const member of node.members) collectImportReferences(member, references);
      break;
    case "ImportsDeclaration":
      if (node.target.trim().length > 0) {
        references.push({
          name: node.target,
          isExplicit: false,
          loc: node.loc
            ? {
                line: node.loc.startLine - 1,
                character: node.loc.startChar,
              }
            : undefined,
        });
      }
      break;
    default:
      break;
  }
}

function collectNamesFromBasFiles(
  srcDir: string,
  collect: (content: string) => readonly string[],
): Set<string> {
  const names = new Set<string>();
  for (const filePath of DependencyScanner.getFilesRecursive(srcDir, [".bas", ".d7b"])) {
    try {
      const content = getAnalysisHost().fs.readFileSync(filePath);
      for (const name of collect(content)) {
        if (name.trim().length > 0) names.add(name.toLowerCase());
      }
    } catch {
      continue;
    }
  }
  return names;
}

function collectDeclaredTypeNames(node: Node | undefined, names: string[]): void {
  if (!node) return;
  switch (node.kind) {
    case "CompilationUnit":
      for (const member of node.members) collectDeclaredTypeNames(member, names);
      break;
    case "NamespaceDeclaration":
      for (const member of node.members) collectDeclaredTypeNames(member, names);
      break;
    case "ClassDeclaration":
      names.push(node.name);
      for (const member of node.members) collectDeclaredTypeNames(member, names);
      break;
    case "DelegateDeclaration":
    case "EnumDeclaration":
      names.push(node.name);
      break;
    default:
      break;
  }
}

function collectDeclaredValueNames(node: Node | undefined, names: string[]): void {
  if (!node) return;
  switch (node.kind) {
    case "CompilationUnit":
      for (const member of node.members) collectDeclaredValueNames(member, names);
      break;
    case "NamespaceDeclaration":
      for (const member of node.members) collectDeclaredValueNames(member, names);
      break;
    case "ClassDeclaration":
      for (const member of node.members) collectDeclaredValueNames(member, names);
      break;
    case "MethodDeclaration":
      names.push(node.name);
      for (const parameter of node.parameters) collectDeclaredValueNames(parameter, names);
      for (const statement of node.body) collectDeclaredValueNames(statement, names);
      break;
    case "FieldDeclaration":
    case "PropertyDeclaration":
    case "ParameterDeclaration":
    case "VariableDeclaration":
      names.push(node.name);
      break;
    case "DelegateDeclaration":
      names.push(node.name);
      break;
    case "DestructuredVariableDeclaration":
      for (const binding of node.bindings) names.push(binding.name);
      break;
    case "ForStatement":
      names.push(node.counter.name);
      for (const statement of node.body) collectDeclaredValueNames(statement, names);
      break;
    case "ForEachStatement":
      names.push(node.elementVar.name);
      for (const statement of node.body) collectDeclaredValueNames(statement, names);
      break;
    case "TryCatchStatement":
      if (node.catchVar) names.push(node.catchVar.name);
      for (const statement of node.tryBody) collectDeclaredValueNames(statement, names);
      for (const statement of node.catchBody) collectDeclaredValueNames(statement, names);
      for (const statement of node.finallyBody ?? []) collectDeclaredValueNames(statement, names);
      break;
    case "UsingStatement":
      names.push(node.resourceVar.name);
      for (const statement of node.body) collectDeclaredValueNames(statement, names);
      break;
    case "IfStatement":
      for (const statement of node.thenBranch) collectDeclaredValueNames(statement, names);
      for (const branch of node.elseIfBranches) {
        for (const statement of branch.body) collectDeclaredValueNames(statement, names);
      }
      for (const statement of node.elseBranch ?? []) collectDeclaredValueNames(statement, names);
      break;
    case "WhileStatement":
    case "Block":
    case "WithStatement":
      for (const statement of node.kind === "Block" ? node.statements : node.body) {
        collectDeclaredValueNames(statement, names);
      }
      break;
    case "SelectCaseStatement":
      for (const branch of node.cases) collectDeclaredValueNames(branch, names);
      break;
    case "SelectCaseBranch":
      for (const statement of node.body) collectDeclaredValueNames(statement, names);
      break;
    default:
      break;
  }
}
