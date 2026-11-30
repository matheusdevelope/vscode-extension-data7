import "../_setup/global-hooks";
import * as path from "node:path";
import * as vscode from "vscode";
import { afterEach, describe, test } from "node:test";
import { strict as assert } from "node:assert";
import { WorkspaceSymbolIndexer } from "../../analysis/symbol-indexer";
import { mockTextDocuments, registerOpenDocument, resetMockWorkspace } from "../_helpers/mock-doc";

/**
 * Cross-platform path helpers. Tests must not hardcode `c:\\...` or
 * forward-slash URIs because the same suite runs on Windows developer
 * machines and on Linux GitHub Actions runners.
 *
 * - `fakeAbsPath(...segments)` produces an absolute path that is invented
 *   (never exists on disk) and uses the host OS path separator. On Windows
 *   we anchor with a drive letter; on POSIX we anchor at `/`.
 * - `fileUriFor(absPath)` reuses `vscode.Uri.file().toString()` so the URI
 *   format always matches what the indexer would produce in production.
 */
function fakeAbsPath(...segments: string[]): string {
  return process.platform === "win32"
    ? path.join("c:\\", ...segments)
    : path.join("/", ...segments);
}

function fileUriFor(absPath: string): string {
  return vscode.Uri.file(absPath).toString();
}

describe("WorkspaceSymbolIndexer", () => {
  describe("validateCache", () => {
    test("keeps files that exist on disk, prunes orphan in-memory entries", () => {
      const indexer = WorkspaceSymbolIndexer.getInstance();

      // (a) Real file on disk: use this test's own source path. Goes through
      // vscode.Uri.file() so the URI matches what the indexer emits in
      // production on the same OS.
      const realFileUri = fileUriFor(__filename);
      indexer.updateFileContent(realFileUri, "Namespace ns\nEnd Namespace");

      // (b) Phantom URI registered as "open in editor" so it is initially valid.
      const phantomUri = fileUriFor(fakeAbsPath("dummy", "non_existent_file.bas"));
      registerOpenDocument(phantomUri);
      indexer.updateFileContent(phantomUri, "Namespace ns2\nEnd Namespace");

      assert.ok(indexer.getFileSymbols(realFileUri));
      assert.ok(indexer.getFileSymbols(phantomUri));

      // Close the phantom (remove it from open documents).
      resetMockWorkspace();

      indexer.validateCache();

      assert.ok(
        indexer.getFileSymbols(realFileUri),
        "a file that exists on disk must remain cached",
      );
      assert.equal(
        indexer.getFileSymbols(phantomUri),
        undefined,
        "a phantom file that was closed must be pruned",
      );
    });
  });

  describe("resetIndex", () => {
    test("drops every indexed file so a corrupted index can be rebuilt in place", () => {
      const indexer = WorkspaceSymbolIndexer.getInstance();
      const file = fakeAbsPath("dummy_reset", "mod_reset.bas");
      const uri = fileUriFor(file);

      registerOpenDocument(uri, file);
      indexer.updateFileContent(
        uri,
        "Namespace ns_reset\n   Class TReset\n   End Class\nEnd Namespace",
      );
      assert.ok(indexer.getFileSymbols(uri), "file must be indexed before the reset");

      indexer.resetIndex();

      assert.equal(indexer.getFileSymbols(uri), undefined, "reset must evict indexed files");
      assert.equal(
        indexer.getDependentFileUris(uri).length,
        0,
        "reset must drop dependency graph edges",
      );
    });

    test("keeps virtual sugar modules reachable after the reset", () => {
      const indexer = WorkspaceSymbolIndexer.getInstance();
      const before = indexer.getFileSymbols("system://sugars/data7_collections.bas");

      indexer.resetIndex();

      const after = indexer.getFileSymbols("system://sugars/data7_collections.bas");
      assert.equal(
        after === undefined,
        before === undefined,
        "sugar utility modules must be re-seeded exactly as on construction",
      );
    });
  });

  describe("renameWorkspaceFolder / deleteWorkspaceFolder", () => {
    test("rename moves cached entries to the new folder URIs", () => {
      const indexer = WorkspaceSymbolIndexer.getInstance();
      const oldFolder = fakeAbsPath("dummy_project", "src", "modules", "mod_card");
      const file1 = fakeAbsPath("dummy_project", "src", "modules", "mod_card", "form", "card.bas");
      const file2 = fakeAbsPath("dummy_project", "src", "modules", "mod_card", "helper.bas");
      const file1Uri = fileUriFor(file1);
      const file2Uri = fileUriFor(file2);

      registerOpenDocument(file1Uri, file1);
      registerOpenDocument(file2Uri, file2);
      indexer.updateFileContent(file1Uri, "Namespace ns_card\nEnd Namespace");
      indexer.updateFileContent(file2Uri, "Namespace ns_helper\nEnd Namespace");

      assert.ok(indexer.getFileSymbols(file1Uri));
      assert.ok(indexer.getFileSymbols(file2Uri));

      const newFolder = fakeAbsPath("dummy_project", "src", "mod_card");
      const newFile1 = fakeAbsPath("dummy_project", "src", "mod_card", "form", "card.bas");
      const newFile2 = fakeAbsPath("dummy_project", "src", "mod_card", "helper.bas");
      const newFile1Uri = fileUriFor(newFile1);
      const newFile2Uri = fileUriFor(newFile2);

      // Register the new locations as "open" so isFileValid accepts them.
      resetMockWorkspace();
      registerOpenDocument(newFile1Uri, newFile1);
      registerOpenDocument(newFile2Uri, newFile2);

      indexer.renameWorkspaceFolder(oldFolder, newFolder);

      assert.equal(indexer.getFileSymbols(file1Uri), undefined, "old URI must be evicted");
      assert.ok(indexer.getFileSymbols(newFile1Uri), "new URI must be present");
    });

    test("delete removes every entry under the folder prefix", () => {
      const indexer = WorkspaceSymbolIndexer.getInstance();
      const folder = fakeAbsPath("dummy_project", "src", "mod_card");
      const file = fakeAbsPath("dummy_project", "src", "mod_card", "form", "card.bas");
      const uri = fileUriFor(file);

      registerOpenDocument(uri, file);
      indexer.updateFileContent(uri, "Namespace ns_card\nEnd Namespace");
      assert.ok(indexer.getFileSymbols(uri));

      indexer.deleteWorkspaceFolder(folder);
      assert.equal(indexer.getFileSymbols(uri), undefined);
    });
  });

  describe("findSymbolByName — workspace-first preference", () => {
    afterEach(() => {
      // Tests in this block mutate `workspaceFolders`; revert so siblings
      // see the default `undefined`.
      (vscode.workspace as unknown as { workspaceFolders: unknown }).workspaceFolders = undefined;
    });

    test("returns the workspace copy when a duplicate symbol exists outside the workspace", () => {
      const indexer = WorkspaceSymbolIndexer.getInstance();

      const workspaceDir = fakeAbsPath("dummy_project");
      const workspaceFile = fakeAbsPath("dummy_project", "data7_modules", "mod_pipeline_form.bas");
      const repoFile = fakeAbsPath(".data7_extension", "repository", "mod_pipeline_form.bas");
      const workspaceUri = fileUriFor(workspaceFile);
      const repoUri = fileUriFor(repoFile);

      registerOpenDocument(workspaceUri, workspaceFile);
      registerOpenDocument(repoUri, repoFile);

      const namespaceCode = `Namespace mod_pipeline_form
   Class TPipelineForm
   End Class
End Namespace`;
      // Cache the OUTSIDE-workspace copy first so the regression also
      // proves the preference walks every cached entry — not just the
      // first inserted one.
      indexer.updateFileContent(repoUri, namespaceCode);
      indexer.updateFileContent(workspaceUri, namespaceCode);

      (
        vscode.workspace as unknown as { workspaceFolders: vscode.WorkspaceFolder[] }
      ).workspaceFolders = [
        { uri: vscode.Uri.file(workspaceDir), name: "dummy_project", index: 0 },
      ];

      const match = indexer.findSymbolByName("TPipelineForm");
      assert.ok(match);
      assert.equal(match.fileUri, workspaceUri);
    });

    test("prefers a homonym declared in the active file over another module", () => {
      const indexer = WorkspaceSymbolIndexer.getInstance();
      const rdbmsFile = fakeAbsPath("dummy_project", "src", "mod_rdbms.bas");
      const loggerFile = fakeAbsPath("dummy_project", "src", "mod_logger.bas");
      const rdbmsUri = fileUriFor(rdbmsFile);
      const loggerUri = fileUriFor(loggerFile);
      registerOpenDocument(rdbmsUri, rdbmsFile);
      registerOpenDocument(loggerUri, loggerFile);

      indexer.updateFileContent(
        loggerUri,
        `Namespace mod_logger
   Public Function Options() As Integer
      Options = 0
   End Function
End Namespace`,
      );
      indexer.updateFileContent(
        rdbmsUri,
        `Namespace mod_rdbms
   Public Enum Options
      SqlServer = 0
      PostgreSQL = 2
   End Enum

   Class Rdbms
      Function DefaultSchema() As String
         Select Options.PostgreSQL
            Case Options.PostgreSQL
               DefaultSchema = "public"
         End Select
      End Function
   End Class
End Namespace`,
      );

      const match = indexer.findSymbolByName("Options", rdbmsUri, 8);
      assert.ok(match);
      assert.equal(match.kind, "enum");
      assert.equal(match.fileUri, rdbmsUri);

      const members = indexer.getSymbolsByContainer("Options");
      const postgreSql = members.find((member) => member.name === "PostgreSQL");
      assert.ok(postgreSql);
      assert.equal(postgreSql.kind, "enum-member");
      assert.equal(postgreSql.isConst, true);
    });

    test("falls back to the first cached match when no workspace folder is open", () => {
      const indexer = WorkspaceSymbolIndexer.getInstance();
      const orphanFile = fakeAbsPath("nowhere", "mod_x.bas");
      const orphanUri = fileUriFor(orphanFile);
      registerOpenDocument(orphanUri, orphanFile);
      indexer.updateFileContent(orphanUri, "Namespace mod_x\nEnd Namespace");

      const match = indexer.findSymbolByName("mod_x");
      assert.ok(match);
      assert.equal(match.fileUri, orphanUri);
    });
  });

  describe("stale-file pruning", () => {
    /**
     * Name resolution runs on every keystroke, so it must stay free of
     * synchronous disk I/O. Files that vanish are dropped by the watcher
     * (`AnalysisProgram.deleteFile`) or by `validateCache`, never by an
     * `fs.existsSync` inside the lookup.
     */
    test("purges symbols of a file that is neither on disk nor open, without probing disk on lookup", () => {
      const indexer = WorkspaceSymbolIndexer.getInstance();
      const staleAbs = fakeAbsPath("dummy_project", "src", "stale_file_not_existing.bas");
      const staleUri = fileUriFor(staleAbs);
      registerOpenDocument(staleUri, staleAbs);

      indexer.updateFileContent(
        staleUri,
        `
Namespace ns_stale
  Class TStaleClass
    Sub StaleMethod()
    End Sub
  End Class
End Namespace
      `,
      );

      assert.notEqual(
        indexer.getFileSymbols(staleUri),
        undefined,
        'initially cached because the file is "open"',
      );

      // Close the file.
      mockTextDocuments.length = 0;
      assert.equal(indexer.isFileValid(staleUri), false);

      assert.notEqual(
        indexer.findSymbolByName("TStaleClass"),
        undefined,
        "the hot lookup path must not pay for a disk probe per identifier",
      );

      indexer.validateCache();

      assert.equal(
        indexer.findSymbolByName("TStaleClass"),
        undefined,
        "stale symbol must be gone once the index is validated",
      );
      assert.equal(indexer.getFileSymbols(staleUri), undefined, "stale file must be purged");
    });

    test("removeFile drops the symbols immediately, as the watcher does on delete", () => {
      const indexer = WorkspaceSymbolIndexer.getInstance();
      const deletedAbs = fakeAbsPath("dummy_project", "src", "deleted_file.bas");
      const deletedUri = fileUriFor(deletedAbs);
      registerOpenDocument(deletedUri, deletedAbs);

      indexer.updateFileContent(
        deletedUri,
        `
Namespace ns_deleted
  Class TDeletedClass
  End Class
End Namespace
      `,
      );
      assert.notEqual(indexer.findSymbolByName("TDeletedClass"), undefined);

      indexer.removeFile(deletedUri);

      assert.equal(
        indexer.findSymbolByName("TDeletedClass"),
        undefined,
        "deleting a file must drop its symbols without waiting for a cache validation pass",
      );
    });
  });

  describe("O(1) search cache maps", () => {
    test("returns indexed symbols by name and by container, invalidating correctly on updates", () => {
      const indexer = WorkspaceSymbolIndexer.getInstance();
      const file = fakeAbsPath("dummy_project", "src", "search_maps.bas");
      const uri = fileUriFor(file);
      registerOpenDocument(uri, file);

      indexer.updateFileContent(
        uri,
        `
Namespace ns_search
  Class TSearchClass
    Public Sub Execute()
    End Sub
  End Class
End Namespace
        `,
      );

      // Search by name
      const nameHits = indexer.getSymbolsByName("TSearchClass");
      assert.equal(nameHits.length, 1);
      assert.equal(nameHits[0]?.name, "TSearchClass");
      assert.equal(nameHits[0]?.containerName, "ns_search");

      // Search by container
      const containerHits = indexer.getSymbolsByContainer("TSearchClass");
      assert.equal(containerHits.length, 1);
      assert.equal(containerHits[0]?.name, "Execute");
      assert.equal(containerHits[0]?.containerName, "TSearchClass");

      // Now update file to remove TSearchClass
      indexer.updateFileContent(
        uri,
        `
Namespace ns_search
  Class TOtherClass
  End Class
End Namespace
        `,
      );

      // Cache should be updated/invalidated
      const oldNameHits = indexer.getSymbolsByName("TSearchClass");
      assert.equal(oldNameHits.length, 0);

      const newNameHits = indexer.getSymbolsByName("TOtherClass");
      assert.equal(newNameHits.length, 1);
    });
  });

  describe("granular member-cache invalidation", () => {
    const classWithBody = (body: string): string => `
Namespace ns_granular
  Class TGranular
    Public Sub Run()
${body}
    End Sub
  End Class
End Namespace
    `;

    test("a body-only edit keeps member entries declared by other files", () => {
      const indexer = WorkspaceSymbolIndexer.getInstance();

      const editedPath = fakeAbsPath("dummy_granular", "edited.bas");
      const editedUri = fileUriFor(editedPath);
      registerOpenDocument(editedUri, editedPath);
      indexer.updateFileContent(editedUri, classWithBody("      Dim a As Integer"));

      const otherPath = fakeAbsPath("dummy_granular", "other.bas");
      const otherUri = fileUriFor(otherPath);

      indexer.findMemberCache.set("other-key", undefined, otherUri);
      indexer.findMemberCache.set("edited-key", undefined, editedUri);
      indexer.findClassSymbolCache.set("other-class-key", undefined, otherUri);
      indexer.findClassSymbolCache.set("edited-class-key", undefined, editedUri);

      indexer.updateFileContent(editedUri, classWithBody("      Dim a As Integer\n      a = 1"));

      assert.equal(
        indexer.findMemberCache.has("edited-key"),
        false,
        "entries declared by the edited file must be dropped",
      );
      assert.equal(
        indexer.findMemberCache.has("other-key"),
        true,
        "a body-only edit must not clear the whole workspace member cache",
      );
      assert.equal(indexer.findClassSymbolCache.has("edited-class-key"), false);
      assert.equal(indexer.findClassSymbolCache.has("other-class-key"), true);
    });

    test("an API change clears every member entry", () => {
      const indexer = WorkspaceSymbolIndexer.getInstance();

      const editedPath = fakeAbsPath("dummy_granular_api", "edited.bas");
      const editedUri = fileUriFor(editedPath);
      registerOpenDocument(editedUri, editedPath);
      indexer.updateFileContent(editedUri, classWithBody("      Dim a As Integer"));

      const otherUri = fileUriFor(fakeAbsPath("dummy_granular_api", "other.bas"));
      indexer.findMemberCache.set("other-key", undefined, otherUri);
      indexer.findClassSymbolCache.set("other-class-key", undefined, otherUri);

      indexer.updateFileContent(
        editedUri,
        `
Namespace ns_granular
  Class TGranular
    Public Sub Run()
    End Sub
    Public Sub Added()
    End Sub
  End Class
End Namespace
        `,
      );

      assert.equal(
        indexer.findMemberCache.has("other-key"),
        false,
        "an API change can reach files the dependency graph does not link, so it clears everything",
      );
      assert.equal(indexer.findClassSymbolCache.has("other-class-key"), false);
    });
  });

  describe("Enun sugar indexing", () => {
    test("indexes sugar Enun as a TEnum class with Load/GetOptions and entry factories", () => {
      const indexer = WorkspaceSymbolIndexer.createDetached();
      const uri = "file:///enun_index.bas";
      const code = `Namespace mod_demo
   Enun CardAdm
      Stone = "Stone"
      Cielo = "Cielo"
   End Enun
End Namespace`;
      indexer.updateFileContent(uri, code);

      const cardAdm = indexer.getSymbolsByName("CardAdm").find((s) => s.kind === "class");
      assert.ok(cardAdm, "Enun should be indexed as a class");
      assert.equal(cardAdm.inheritsFrom?.toLowerCase(), "mod_tenum.tenum");

      const members = indexer.getSymbolsByContainer("CardAdm");
      assert.ok(members.some((m) => m.name === "Load" && m.kind === "method"));
      assert.ok(members.some((m) => m.name === "GetOptions" && m.kind === "method"));
      assert.ok(members.some((m) => m.name === "Stone" && m.isShared));
      assert.ok(members.some((m) => m.name === "Cielo" && m.isShared));
    });

    test("keeps native Enum as kind enum without TEnum inheritance", () => {
      const indexer = WorkspaceSymbolIndexer.createDetached();
      const uri = "file:///native_enum_index.bas";
      const code = `Namespace mod_demo
   Public Enum Options
      SqlServer = 0
   End Enum
End Namespace`;
      indexer.updateFileContent(uri, code);

      const options = indexer.getSymbolsByName("Options").find((s) => s.kind === "enum");
      assert.ok(options);
      assert.equal(options.inheritsFrom, undefined);
      assert.ok(!indexer.getSymbolsByName("Options").some((s) => s.kind === "class"));
    });
  });

  describe("virtual / non-file URI isolation", () => {
    test("ignores git diff, preview and untitled URIs in indexer write paths and validation", () => {
      const indexer = WorkspaceSymbolIndexer.createDetached();
      const realUri = fileUriFor(__filename);
      const gitUri =
        "git:/c%3A/Se7e/Developer/Projects/mod_backup_system/src/forms/form_destination.bas?%7B%22path%22%3A%22c%3A%5C%5CSe7e%5C%5CDeveloper%5C%5CProjects%5C%5Cmod_backup_system%5C%5Csrc%5C%5Cforms%5C%5Cform_destination.bas%22%2C%22ref%22%3A%22~%22%7D";
      const code = `Namespace form_destination
   Class TDestinationForm
   End Class
End Namespace`;

      indexer.updateFileContent(realUri, code);
      indexer.updateFileContent(gitUri, code);
      indexer.updateFileContent("gitlens://repo/src/forms/form_destination.bas", code);
      indexer.updateFileContent("data7-preview:///src/forms/form_destination.bas", code);
      indexer.updateFileContent("untitled:Untitled-1.bas", code);
      indexer.indexFile(gitUri);

      assert.ok(indexer.getFileSymbols(realUri), "physical file: URI must be indexed");
      assert.equal(indexer.getFileSymbols(gitUri), undefined, "git: diff URI must not be indexed");
      assert.equal(
        indexer.getFileSymbols("gitlens://repo/src/forms/form_destination.bas"),
        undefined,
        "gitlens: URI must not be indexed",
      );
      assert.equal(
        indexer.getFileSymbols("data7-preview:///src/forms/form_destination.bas"),
        undefined,
        "data7-preview: URI must not be indexed",
      );
      assert.equal(
        indexer.getFileSymbols("untitled:Untitled-1.bas"),
        undefined,
        "untitled: URI must not be indexed",
      );
      assert.equal(
        indexer.isFileValid(gitUri),
        false,
        "git: URI must not be treated as a valid workspace file even when its fsPath exists",
      );

      const forms = indexer.getSymbolsByName("TDestinationForm").filter((s) => s.kind === "class");
      assert.equal(forms.length, 1, "only the physical file should declare TDestinationForm");
    });
  });
});
