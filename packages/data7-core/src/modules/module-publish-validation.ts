import * as fs from "fs";
import * as path from "path";
import { DependencyScanner } from "../analysis/dependency-scanner";
import { parseBasic } from "../project/parser";
import { selectPublishableModuleSources } from "./module-source-packaging";

export const MODULE_README_FILENAME = "README.md";

export const MODULE_README_PROMPT = `Gere um único README.md na raiz deste projeto Data7. O arquivo é o contrato do módulo para agentes de IA: quem consome o módulo deve conseguir usar a API sem abrir cada .bas. Só abra implementação se precisar confirmar um detalhe que não está no fonte público.

Objetivo
- Descrever o módulo em si: finalidade, recursos, namespaces, tipos, métodos, parâmetros, o que entra, o que sai.
- Ser uma casca da implementação real, não um tutorial da linguagem Data7.
- Não inventar API. Leia os .bas públicos e documente só o que existe.

Não incluir (o MCP da linguagem Data7 já cobre)
- Regras de sintaxe: Sub New / MyBase.New, Sub Free / MyBase.Free, Dispose, Dim com o mesmo nome do tipo, Property Set via _setX, Create/Register reservados, Shared Function devolvendo objeto, IsValue(TEnum), atribuição aninhada, pragma, case-insensitive da linguagem, “um namespace por arquivo”, “chame Enun com ()”.
- Seção do tipo “Regras Data7 que quebram o consumidor”.
- Não ensinar TTObject, TTList, Enun ou VCL. Mencione um tipo da linguagem só se for parâmetro/retorno deste módulo.

Incluir
1. Título = nome do módulo. 2–4 frases: o que faz, o que NÃO faz (fica no consumidor), versão, dependências (data7.json).
2. Aviso curto: este arquivo é o contrato; não abrir os .bas para usar.
3. “Como usar (mínimo)”: um bloco Basic real, compilável, com o happy path. Comentários só do módulo (o que cada linha configura).
4. “Mapa de namespaces”: tabela Arquivo | Namespace | Tipos. Um namespace por arquivo, como no projeto.
5. Seções por área do módulo (não por arquivo solto). Para cada tipo público:
   - papel em uma frase
   - membros relevantes em tabela ou casca Basic (assinatura + comentário in/out)
   - defaults e valores sentinela do módulo (-1, string vazia, Selected=True, etc.)
   - o que lança, o que devolve NULL, o que é no-op
6. Fluxos internos só quando forem complexos e afetarem o uso: ordem das fases, como o header é achado, o que é ignorado, o que Selected filtra, quando Close grava, como o catálogo resolve string→tipo.
7. “Extensão (projeto consumidor)”: como herdar/registrar tipos deste módulo. Sem UI neste core, se o módulo não tiver UI.
8. “Notas do módulo”: 4–8 bullets só de comportamento DESTE código (posse de listas, flags, persistência, testes canônicos). Nada de linguagem.

Forma
- Português. Nomes de tipo/método/arquivo em \`backticks\`.
- Casca Basic, não implementação copiada. Sem corpos de método; no máximo comentários numerados do algoritmo.
- Tabelas para propriedades. Blocos Basic para construtores, métodos e Enuns.
- Documente Add/Make/MakeByName se for essa a API; não diga o que é palavra reservada.
- Contratos de string do módulo (ListaOpcoes, filtros, extensões) entram com exemplo literal.
- Hooks Overridable: liste o nome e a finalidade, sem o corpo.
- Ignore ToString/Clone/AssignFrom/GetID/Free/Dispose salvo se tiverem semântica especial neste módulo.
- Principal.bas e testes: cite o entrypoint de teste se existir (ex. TXxxxTests.RunAll) e o que ele cobre. Não documente o runner.

Critério de pronto
- Um agente consegue montar, estender e chamar o módulo só com este README.
- Zero parágrafos de “como se escreve Data7”.
- Nenhuma assinatura que não exista no fonte.`;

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
