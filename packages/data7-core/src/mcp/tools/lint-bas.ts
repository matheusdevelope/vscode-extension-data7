/**
 * Tool `data7_lint_bas` — runs the production `DiagnosticsLinter`
 * against a real `.bas` file on disk (`filePath`) or an inline snippet (`code`)
 * with full workspace and `data7_modules/` symbol context.
 */
import * as path from "node:path";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { DiagnosticsLinter } from "../../diagnostics/diagnostics";
import type { WorkspaceSymbolIndexer } from "../../analysis/symbol-indexer";
import { getAnalysisHost } from "../../analysis/analysis-host";
import { lintWorkspaceProject } from "../../workspace/workspace-linter";
import { setInlineDocument } from "../runtime/workspace-loader";
import { resolveWorkspaceDir } from "../utils/modules-catalog";

interface SerialDiagnostic {
  readonly code: unknown;
  readonly message: string;
  readonly severity: number;
  readonly range: {
    readonly start: { line: number; character: number };
    readonly end: { line: number; character: number };
  };
  readonly data?: unknown;
}

interface InlineDoc {
  uri: { scheme: string; toString(): string; fsPath: string };
  languageId: string;
  lineCount: number;
  getText(range?: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  }): string;
  lineAt(i: number): {
    text: string;
    range: {
      start: { line: number; character: number };
      end: { line: number; character: number };
    };
  };
  getWordRangeAtPosition(pos: { line: number; character: number }):
    | {
        start: { line: number; character: number };
        end: { line: number; character: number };
      }
    | undefined;
}

function buildInlineDoc(uri: string, text: string): InlineDoc {
  const lines = text.split(/\r?\n/);
  const scheme = uri.includes(":") ? (uri.split(":", 1)[0] ?? "file") : "file";
  return {
    uri: {
      scheme,
      toString: () => uri,
      fsPath: uri.replace("file:///", "").replace(/\//g, "\\"),
    },
    languageId: "d7basic",
    lineCount: lines.length,
    getText: (range) => {
      if (!range) return text;
      const line = lines[range.start.line] ?? "";
      return line.substring(range.start.character, range.end.character);
    },
    lineAt: (i) => ({
      text: lines[i] ?? "",
      range: {
        start: { line: i, character: 0 },
        end: { line: i, character: (lines[i] ?? "").length },
      },
    }),
    getWordRangeAtPosition: (pos) => {
      const line = lines[pos.line] ?? "";
      const re = /[A-Za-z_]\w*/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(line)) !== null) {
        if (pos.character >= m.index && pos.character <= m.index + m[0].length) {
          return {
            start: { line: pos.line, character: m.index },
            end: { line: pos.line, character: m.index + m[0].length },
          };
        }
      }
      return undefined;
    },
  };
}

function serialise(
  diagnostics: readonly {
    range: unknown;
    message: string;
    severity: number;
    code?: unknown;
    data?: unknown;
  }[],
): SerialDiagnostic[] {
  return diagnostics.map((d) => {
    const range = d.range as {
      start: { line: number; character: number };
      end: { line: number; character: number };
    };
    return {
      code: d.code,
      message: d.message,
      severity: d.severity,
      range: { start: range.start, end: range.end },
      data: d.data,
    };
  });
}

export interface LintToolDeps {
  readonly getIndexer: () => WorkspaceSymbolIndexer;
  readonly getWorkspacePath?: () => string | undefined;
}

export function registerLintBas(server: McpServer, deps: LintToolDeps): void {
  server.registerTool(
    "data7_lint_bas",
    {
      title: "Rodar o linter Data7 em arquivo real ou trecho de código",
      description:
        "Aplica o DiagnosticsLinter (mesmo do editor) sobre um arquivo `.bas` real em disco (`filePath`, considerando `src/` e `data7_modules/`) ou sobre um trecho inline (`code`), devolvendo diagnósticos com code, message, severity e range.",
      inputSchema: {
        filePath: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Caminho do arquivo `.bas`/`.d7b` em disco (relativo ao workspace ou absoluto). Preferível ao envio de `code` para evitar passar conteúdo grande.",
          ),
        workspacePath: z
          .string()
          .optional()
          .describe("Raiz opcional do projeto Data7 quando `filePath` for relativo."),
        code: z
          .string()
          .min(1)
          .optional()
          .describe("Conteúdo `.bas` inline (opcional quando `filePath` é informado)."),
        uri: z
          .string()
          .optional()
          .describe("URI opcional quando usando `code`. Se ausente, usa `file:///__inline__.bas`."),
      },
    },
    async (args) => {
      if (!args.filePath && !args.code) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { error: "Informe `filePath` (caminho real do arquivo) ou `code`." },
                null,
                2,
              ),
            },
          ],
        };
      }

      if (args.filePath) {
        const workspacePath = resolveWorkspaceDir(args.workspacePath, deps.getWorkspacePath?.());
        const linted = await lintWorkspaceProject({
          workspacePath,
          files:
            args.code !== undefined
              ? [{ path: args.filePath, content: args.code }]
              : [args.filePath],
          indexer: deps.getIndexer(),
          includeUnusedCode: false,
        });

        if (linted.missingFiles.length > 0 && args.code === undefined) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    error: `Arquivo não encontrado: '${args.filePath}'.`,
                    workspacePath: linted.workspacePath,
                  },
                  null,
                  2,
                ),
              },
            ],
          };
        }

        const firstEntry = Object.entries(linted.byFile)[0];
        const diagnostics = firstEntry ? firstEntry[1] : [];
        const resolvedPath =
          workspacePath && !path.isAbsolute(args.filePath)
            ? path.resolve(workspacePath, args.filePath)
            : path.resolve(args.filePath);

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  filePath: firstEntry?.[0] ?? args.filePath,
                  resolvedPath,
                  workspacePath: linted.workspacePath,
                  count: diagnostics.length,
                  diagnostics,
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      const code = args.code ?? "";
      const indexer = deps.getIndexer();
      const uri = args.uri ?? "file:///__inline__.bas";
      setInlineDocument(indexer, code, uri);
      const doc = buildInlineDoc(uri, code);
      const host = getAnalysisHost();
      host.setOpenDocuments?.([{ uri, version: 1, getText: () => code }]);
      let diagnostics: SerialDiagnostic[] = [];
      try {
        const raw = DiagnosticsLinter.runAdvancedDiagnostics(
          doc as unknown as Parameters<typeof DiagnosticsLinter.runAdvancedDiagnostics>[0],
          indexer,
        );
        diagnostics = serialise(raw);
      } finally {
        host.setOpenDocuments?.([]);
      }

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                uri,
                count: diagnostics.length,
                diagnostics,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );
}
