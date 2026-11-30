import { AnalysisProgram, isBasicSourcePath } from "@data7/core";
import type { TextDocument } from "vscode-languageserver-textdocument";

/**
 * Pushes an open/changed LSP buffer into {@link AnalysisProgram}.
 */
export function syncDocumentOpenOrChange(doc: TextDocument): void {
  if (!isBasicSourceUri(doc.uri)) return;
  AnalysisProgram.getInstance().update(doc.uri, doc.getText(), doc.version);
}

/**
 * Closes a buffer in memory but keeps the file indexed (editor tab closed).
 */
export function syncDocumentClose(uri: string): void {
  if (!isBasicSourceUri(uri)) return;
  AnalysisProgram.getInstance().closeDocument(uri);
}

/**
 * Removes a file from the analysis index (disk delete / rename away).
 */
export function syncDocumentDelete(uri: string): void {
  if (!isBasicSourceUri(uri)) return;
  AnalysisProgram.getInstance().deleteFile(uri);
}

export function isBasicSourceUri(uri: string): boolean {
  try {
    // Only physical workspace files (`file:`) and unsaved buffers (`untitled:`)
    // are valid Data7 sources. Virtual VCS/diff schemes (`git:`, `gitlens:`, …)
    // must be ignored so historical revisions never pollute the workspace index.
    const lower = uri.toLowerCase();
    if (!lower.startsWith("file:") && !lower.startsWith("untitled:")) {
      return false;
    }
    const withoutQuery = uri.split(/[?#]/, 1)[0] ?? uri;
    const pathPart = withoutQuery.includes("://")
      ? (withoutQuery.split("://")[1] ?? withoutQuery)
      : withoutQuery;
    return isBasicSourcePath(pathPart) || isBasicSourcePath(withoutQuery);
  } catch {
    return false;
  }
}
