import "../_setup/global-hooks";
import { describe, test, beforeEach, afterEach } from "node:test";
import { strict as assert } from "node:assert";
import * as fs from "fs";
import * as path from "path";
import { mock } from "node:test";
import { DependencySynchronizer } from "../../modules/dependency-synchronizer";
import { RepositoryQueryService } from "../../modules/repository-query-service";
import {
  basDeclaresNamespace,
  commentOutBasSource,
  normalizeImportedModuleSources,
} from "../../modules/module-source-packaging";

describe("module-source-packaging", () => {
  test("basDeclaresNamespace detects NamespaceDeclaration", () => {
    assert.equal(basDeclaresNamespace("Namespace Foo\nEnd Namespace\n"), true);
    assert.equal(basDeclaresNamespace("Dim x As Integer\n"), false);
  });

  test("commentOutBasSource prefixes every executable line", () => {
    const input = "Namespace Foo\n   Class T\n   End Class\nEnd Namespace\n";
    const commented = commentOutBasSource(input);
    assert.equal(commented, "' Namespace Foo\n'    Class T\n'    End Class\n' End Namespace\n");
    assert.equal(basDeclaresNamespace(commented), false);
  });
});

describe("normalizeImportedModuleSources", () => {
  let tempDir: string;

  beforeEach(() => {
    const baseDir = path.resolve(__dirname, "..", "..", "..", "..", "..", "scratch");
    if (!fs.existsSync(baseDir)) {
      fs.mkdirSync(baseDir, { recursive: true });
    }
    tempDir = fs.mkdtempSync(path.join(baseDir, "mod-pack-"));
  });

  afterEach(() => {
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("discards .bas without Namespace and comments Principal with Namespace", () => {
    const srcDir = path.join(tempDir, "src");
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(path.join(srcDir, "demo.bas"), 'Print("hi")\n', "utf-8");
    fs.writeFileSync(
      path.join(srcDir, "Principal.bas"),
      "Namespace ModX\n   Class T\n   End Class\nEnd Namespace\n",
      "utf-8",
    );
    fs.writeFileSync(
      path.join(srcDir, "ModX.bas"),
      "Namespace ModX\n   Class U\n   End Class\nEnd Namespace\n",
      "utf-8",
    );

    const result = normalizeImportedModuleSources(tempDir);
    assert.equal(result.discarded.length, 1);
    assert.equal(result.commentedPrincipals.length, 1);
    assert.ok(!fs.existsSync(path.join(srcDir, "demo.bas")));
    assert.ok(fs.existsSync(path.join(srcDir, "Principal.bas")));
    assert.ok(fs.existsSync(path.join(srcDir, "ModX.bas")));

    const principal = fs.readFileSync(path.join(srcDir, "Principal.bas"), "utf-8");
    assert.ok(principal.startsWith("' Namespace ModX"));
    assert.ok(!basDeclaresNamespace(principal));
  });
});

describe("DependencySynchronizer import normalization", () => {
  let tempWorkspace: string;
  let tempHomedir: string;
  let restoreMock: () => void;

  beforeEach(() => {
    const baseDir = path.resolve(__dirname, "..", "..", "..", "..", "..", "scratch");
    if (!fs.existsSync(baseDir)) {
      fs.mkdirSync(baseDir, { recursive: true });
    }
    tempWorkspace = fs.mkdtempSync(path.join(baseDir, "sync-ws-"));
    tempHomedir = fs.mkdtempSync(path.join(baseDir, "sync-home-"));

    const mockPath = path.join(tempHomedir, ".data7", "local_modules");
    fs.mkdirSync(mockPath, { recursive: true });

    const pathMock = mock.method(
      RepositoryQueryService,
      "getLocalPrivateModulesPath",
      () => mockPath,
    );
    const onlineMock = mock.method(
      RepositoryQueryService,
      "fetchOnlineModuleFiles",
      async () => null,
    );
    const extensionPaths =
      require("../../infra/extension-paths") as typeof import("../../infra/extension-paths");
    const coreMock = mock.method(extensionPaths, "getCoreModulesPath", () =>
      path.join(tempHomedir, "missing-core"),
    );

    restoreMock = () => {
      pathMock.mock.restore();
      onlineMock.mock.restore();
      coreMock.mock.restore();
    };
  });

  afterEach(() => {
    restoreMock();
    if (fs.existsSync(tempWorkspace)) {
      fs.rmSync(tempWorkspace, { recursive: true, force: true });
    }
    if (fs.existsSync(tempHomedir)) {
      fs.rmSync(tempHomedir, { recursive: true, force: true });
    }
  });

  test("sync comments Principal.bas and drops files without Namespace", async () => {
    const moduleDir = path.join(tempHomedir, ".data7", "local_modules", "mod_demo");
    const srcDir = path.join(moduleDir, "src");
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(
      path.join(moduleDir, "data7.json"),
      JSON.stringify({ nome: "mod_demo", opcoes: { versao: "1.0.0.0" } }),
    );
    fs.writeFileSync(
      path.join(srcDir, "Principal.bas"),
      "Namespace ModDemo\n   Class Entry\n   End Class\nEnd Namespace\n",
    );
    fs.writeFileSync(path.join(srcDir, "scratch.bas"), "Print(1)\n");
    fs.writeFileSync(
      path.join(srcDir, "ModDemo.bas"),
      "Namespace ModDemo\n   Class TItem\n   End Class\nEnd Namespace\n",
    );

    await DependencySynchronizer.sync(tempWorkspace, { mod_demo: "1.0.0.0" });

    const importedSrc = path.join(tempWorkspace, "data7_modules", "mod_demo", "src");
    assert.ok(!fs.existsSync(path.join(importedSrc, "scratch.bas")));
    assert.ok(fs.existsSync(path.join(importedSrc, "ModDemo.bas")));
    const principal = fs.readFileSync(path.join(importedSrc, "Principal.bas"), "utf-8");
    assert.ok(principal.trimStart().startsWith("'"));
    assert.ok(principal.includes("' Namespace ModDemo"));
  });

  test("sync copies nested data7.json dependencies of a direct module", async () => {
    const localRoot = path.join(tempHomedir, ".data7", "local_modules");

    const tablesDir = path.join(localRoot, "Tables");
    fs.mkdirSync(path.join(tablesDir, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(tablesDir, "data7.json"),
      JSON.stringify({ nome: "Tables", opcoes: { versao: "1.0.0.5" }, dependencies: {} }),
    );
    fs.writeFileSync(
      path.join(tablesDir, "src", "TablesSql.bas"),
      "Namespace TablesSql\n   Class TSql\n   End Class\nEnd Namespace\n",
    );

    const configuradorDir = path.join(localRoot, "mod_configurador");
    fs.mkdirSync(path.join(configuradorDir, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(configuradorDir, "data7.json"),
      JSON.stringify({
        nome: "mod_configurador",
        opcoes: { versao: "1.0.0.0" },
        dependencies: { Tables: "1.0.0.5" },
      }),
    );
    fs.writeFileSync(
      path.join(configuradorDir, "src", "mod_configurador.bas"),
      "Imports TablesSql\nNamespace mod_configurador\n   Class Motor\n   End Class\nEnd Namespace\n",
    );

    await DependencySynchronizer.sync(tempWorkspace, { mod_configurador: "1.0.0.0" });

    assert.ok(
      fs.existsSync(
        path.join(
          tempWorkspace,
          "data7_modules",
          "mod_configurador",
          "src",
          "mod_configurador.bas",
        ),
      ),
    );
    assert.ok(
      fs.existsSync(path.join(tempWorkspace, "data7_modules", "Tables", "src", "TablesSql.bas")),
    );
  });

  test("sync preserves root README.md for local modules", async () => {
    const moduleDir = path.join(tempHomedir, ".data7", "local_modules", "mod_local_doc");
    const srcDir = path.join(moduleDir, "src");
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(
      path.join(moduleDir, "data7.json"),
      JSON.stringify({ nome: "mod_local_doc", opcoes: { versao: "1.0.0.0" } }),
    );
    fs.writeFileSync(path.join(moduleDir, "README.md"), "# mod_local_doc\nContrato local.\n");
    fs.writeFileSync(
      path.join(srcDir, "ModLocalDoc.bas"),
      "Namespace mod_local_doc\n   Class TApi\n   End Class\nEnd Namespace\n",
    );

    await DependencySynchronizer.sync(tempWorkspace, { mod_local_doc: "1.0.0.0" });

    const importedDir = path.join(tempWorkspace, "data7_modules", "mod_local_doc");
    assert.ok(fs.existsSync(path.join(importedDir, "data7.json")));
    assert.ok(fs.existsSync(path.join(importedDir, "README.md")));
    assert.equal(
      fs.readFileSync(path.join(importedDir, "README.md"), "utf-8"),
      "# mod_local_doc\nContrato local.\n",
    );
    assert.ok(fs.existsSync(path.join(importedDir, "src", "ModLocalDoc.bas")));
  });

  test("sync imports root README.md, data7.json and src for online modules", async () => {
    const onlineFilesMock = mock.method(
      RepositoryQueryService,
      "fetchOnlineModuleFiles",
      async (moduleName: string) => {
        if (moduleName !== "mod_online_doc") return undefined;
        return [
          {
            path: "data7.json",
            content: JSON.stringify({ nome: "mod_online_doc", opcoes: { versao: "2.0.0.0" } }),
          },
          {
            path: "README.md",
            content: "# mod_online_doc\nContrato online.\n",
          },
          {
            path: "src/ModOnlineDoc.bas",
            content: "Namespace mod_online_doc\n   Class TOnlineApi\n   End Class\nEnd Namespace\n",
          },
        ];
      },
    );

    try {
      await DependencySynchronizer.sync(tempWorkspace, { mod_online_doc: "2.0.0.0" });

      const importedDir = path.join(tempWorkspace, "data7_modules", "mod_online_doc");
      assert.ok(fs.existsSync(path.join(importedDir, "data7.json")));
      assert.ok(fs.existsSync(path.join(importedDir, "README.md")));
      assert.equal(
        fs.readFileSync(path.join(importedDir, "README.md"), "utf-8"),
        "# mod_online_doc\nContrato online.\n",
      );
      assert.ok(fs.existsSync(path.join(importedDir, "src", "ModOnlineDoc.bas")));
    } finally {
      onlineFilesMock.mock.restore();
    }
  });

  test("sync copies bundled core_modules README.md into data7_modules/core_modules", async () => {
    const extensionPaths =
      require("../../infra/extension-paths") as typeof import("../../infra/extension-paths");
    const bundledCoreDir = path.resolve(__dirname, "../../../core_modules");
    const realCoreMock = mock.method(extensionPaths, "getCoreModulesPath", () => bundledCoreDir);

    try {
      const synced = await DependencySynchronizer.sync(tempWorkspace, {});
      assert.ok(synced.includes("core_modules"));

      const destCoreDir = path.join(tempWorkspace, "data7_modules", "core_modules");
      assert.ok(fs.existsSync(path.join(destCoreDir, "README.md")));
      assert.ok(fs.existsSync(path.join(destCoreDir, "mod_tobject.bas")));
      assert.ok(fs.existsSync(path.join(destCoreDir, "mod_tlist.bas")));
      assert.ok(fs.existsSync(path.join(destCoreDir, "mod_tenum.bas")));
      assert.ok(fs.existsSync(path.join(destCoreDir, "mod_logger.bas")));
      assert.ok(fs.existsSync(path.join(destCoreDir, "mod_stacktrace.bas")));
      const readmeText = fs.readFileSync(path.join(destCoreDir, "README.md"), "utf-8");
      assert.match(readmeText, /^# core_modules/m);
      assert.match(readmeText, /## Namespace Map/);
    } finally {
      realCoreMock.mock.restore();
    }
  });
});
