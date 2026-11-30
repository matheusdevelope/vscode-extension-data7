import "../_setup/global-hooks";
import { afterEach, describe, test } from "node:test";
import { strict as assert } from "node:assert";
import * as fs from "fs";
import * as path from "path";
import { Builder } from "../../project/builder";
import { Decompiler } from "../../project/decompiler";
import { DependencyScanner } from "../../analysis/dependency-scanner";
import { getRepoBasPath, getCoreModulesPath } from "../../infra/extension-paths";
import { withTempDir } from "../_helpers/temp-dir";
import { loadExample, loadFixture } from "../_helpers/fixtures";

/** Drops the leading `' @tag:` documentation header from a canonical example. */
function stripExampleHeader(source: string): string {
  const lines = source.split("\n");
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]?.trim() ?? "";
    if (line === "" || line.startsWith("' @") || line === "'") {
      index++;
      continue;
    }
    break;
  }
  return lines.slice(index).join("\n");
}

/** Fabricates a minimal valid Data7 project on disk inside `dir`. */
function seedProject(dir: string): { destXml: string } {
  const config = {
    Id: "{TEST-GUID-1234}",
    Nome: "TestProject",
    Descricao: "Test description",
    version: "1.0.0",
    language: "d7basic",
    targetPlatform: "Win32",
    opcoes: {
      autor: "TestAuthor",
      versao: "1.0.0",
      informacoes: "Test info",
      codEmpresa: 1,
      codFilial: 1,
      nomeUsuario: "TestUser",
      preScript: "",
      identificacaoBancoDados: "",
      minify: false,
      stripComments: false,
    },
    virtualFolders: [] as unknown[],
    Modulos: [{ Nome: "Principal", Descricao: "Modulo principal", Tipo: 0, PastaVirtual: "Root" }],
  };
  fs.writeFileSync(path.join(dir, "data7.json"), JSON.stringify(config, null, 2), "utf-8");

  fs.mkdirSync(path.join(dir, "src"));
  const principal = `
Namespace mod_principal
   Class TPrincipalClass
      Sub Main()
         ' hello world
      End Sub
   End Class
End Namespace
    `;
  fs.writeFileSync(path.join(dir, "src", "Principal.bas"), principal, "utf-8");
  return { destXml: path.join(dir, "TestProject.7Proj") };
}

describe("Builder", () => {
  afterEach(() => {
    Builder.__resetBuildCacheForTests();
  });

  describe("buildProject", () => {
    test("packages data7.json + src/Principal.bas into a .7Proj XML", async () => {
      await withTempDir(async (tmp) => {
        const { destXml } = seedProject(tmp);
        const result = Builder.buildProject(tmp, destXml);
        assert.ok(fs.existsSync(destXml), "output .7Proj must exist on disk");
        assert.equal(result, destXml, "must return the output path");
      });
    });

    test("fails when two .bas files share the same basename in different folders", async () => {
      await withTempDir(async (tmp) => {
        const { destXml } = seedProject(tmp);
        const scenarios = path.join(tmp, "src", "scenarios");
        fs.mkdirSync(scenarios, { recursive: true });
        fs.writeFileSync(
          path.join(tmp, "src", "mod_entry.2.bas"),
          `Namespace mod_entry
   Sub DeadSub()
   End Sub
End Namespace
`,
          "utf-8",
        );
        fs.writeFileSync(
          path.join(scenarios, "mod_entry.2.bas"),
          `Namespace mod_entry
   Sub LiveSub()
   End Sub
End Namespace
`,
          "utf-8",
        );

        assert.throws(
          () => Builder.buildProject(tmp, destXml),
          (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.match(error.message, /Módulo duplicado "mod_entry\.2"/);
            assert.match(error.message, /mod_entry\.2\.bas/);
            return true;
          },
        );
      });
    });

    test("does not crash if virtualFolders is missing from data7.json", async () => {
      await withTempDir(async (tmp) => {
        const { destXml } = seedProject(tmp);
        const configPath = path.join(tmp, "data7.json");
        const config = JSON.parse(fs.readFileSync(configPath, "utf-8"));
        delete config.virtualFolders;
        fs.writeFileSync(configPath, JSON.stringify(config, null, 2), "utf-8");

        const result = Builder.buildProject(tmp, destXml);
        assert.ok(fs.existsSync(destXml), "output .7Proj must exist on disk");
        assert.equal(result, destXml, "must return the output path");

        // Verify that virtualFolders has been written back/initialized as an array
        const updatedConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
        assert.ok(
          Array.isArray(updatedConfig.virtualFolders),
          "virtualFolders must be initialized to an array",
        );
      });
    });

    test("does not duplicate src/Modules when metadata casing differs from disk", async () => {
      await withTempDir(async (tmp) => {
        const { destXml } = seedProject(tmp);
        const modulesDir = path.join(tmp, "src", "Modules", "helpers");
        fs.mkdirSync(modulesDir, { recursive: true });
        fs.writeFileSync(
          path.join(modulesDir, "mod_helper.bas"),
          `Namespace mod_helper
   Public Sub Help()
   End Sub
End Namespace
`,
          "utf-8",
        );

        const rootId = "{ROOT-FOLDER-ID}";
        const modulesId = "{MODULES-LOWER-ID}";
        const helpersId = "{HELPERS-LOWER-ID}";
        const configPath = path.join(tmp, "data7.json");
        const config = JSON.parse(fs.readFileSync(configPath, "utf-8")) as {
          virtualFolders: { nome: string; id: string; pastaId: string; aberta: string }[];
        };
        // Simulate metadata that still carries the lower-case spelling from an
        // earlier decompile/rename while the filesystem reports "Modules".
        config.virtualFolders = [
          { nome: "Unidades (1)", id: rootId, pastaId: "", aberta: "Sim" },
          { nome: "modules", id: modulesId, pastaId: rootId, aberta: "Nao" },
          { nome: "helpers", id: helpersId, pastaId: modulesId, aberta: "Nao" },
        ];
        fs.writeFileSync(configPath, JSON.stringify(config, null, 2), "utf-8");

        Builder.buildProject(tmp, destXml);

        const updated = JSON.parse(fs.readFileSync(configPath, "utf-8")) as {
          virtualFolders: { nome: string; id: string; pastaId: string }[];
        };
        const root = updated.virtualFolders.find(
          (f) => !f.pastaId && f.nome.startsWith("Unidades"),
        );
        assert.ok(root, "root Unidades folder must exist");

        const moduleFolders = updated.virtualFolders.filter(
          (f) => f.pastaId === root.id && /^modules$/i.test(f.nome),
        );
        assert.equal(
          moduleFolders.length,
          1,
          `expected a single Modules folder under Unidades, got ${moduleFolders
            .map((f) => f.nome)
            .join(", ")}`,
        );
        assert.equal(moduleFolders[0]?.nome, "Modules", "display name must match disk casing");

        const helpersFolders = updated.virtualFolders.filter(
          (f) => f.pastaId === moduleFolders[0]?.id && f.nome === "helpers",
        );
        assert.equal(helpersFolders.length, 1, "helpers must not be duplicated under Modules");

        // Also cover the already-duplicated metadata case (both casings present).
        const dupModulesId = "{MODULES-UPPER-ID}";
        const dupHelpersId = "{HELPERS-UPPER-ID}";
        config.virtualFolders = [
          { nome: "Unidades (1)", id: rootId, pastaId: "", aberta: "Sim" },
          { nome: "modules", id: modulesId, pastaId: rootId, aberta: "Nao" },
          { nome: "helpers", id: helpersId, pastaId: modulesId, aberta: "Nao" },
          { nome: "Modules", id: dupModulesId, pastaId: rootId, aberta: "Nao" },
          { nome: "helpers", id: dupHelpersId, pastaId: dupModulesId, aberta: "Nao" },
        ];
        fs.writeFileSync(configPath, JSON.stringify(config, null, 2), "utf-8");
        Builder.__resetBuildCacheForTests();
        Builder.buildProject(tmp, destXml);

        const cleaned = JSON.parse(fs.readFileSync(configPath, "utf-8")) as {
          virtualFolders: { nome: string; id: string; pastaId: string }[];
        };
        const cleanedRoot = cleaned.virtualFolders.find(
          (f) => !f.pastaId && f.nome.startsWith("Unidades"),
        );
        assert.ok(cleanedRoot);
        const cleanedModules = cleaned.virtualFolders.filter(
          (f) => f.pastaId === cleanedRoot.id && /^modules$/i.test(f.nome),
        );
        assert.equal(cleanedModules.length, 1, "duplicate Modules/modules entries must collapse");
      });
    });

    test("transpiles `For Each` sugar over StringList into the classic For form", async () => {
      await withTempDir(async (tmp) => {
        seedProject(tmp);
        // Overwrite Principal.bas with a body that uses the sugar over a
        // System Library type (Collections.StringList exposes `Count` and
        // `Strings(i)` so the transpiler can resolve it without any
        // workspace-defined class).
        const principal = `Imports Collections

Namespace mod_principal
   Class TPrincipalClass
      Public Sub Main()
         Dim list As StringList
         For Each item As String In list
            ' iterate strings
         Next
      End Sub
   End Class
End Namespace
`;
        fs.writeFileSync(path.join(tmp, "src", "Principal.bas"), principal, "utf-8");
        const destXml = path.join(tmp, "TestProject.7Proj");
        Builder.buildProject(tmp, destXml);

        const xml = fs.readFileSync(destXml, "utf-8");
        assert.match(xml, /For __idx0 = 0 To list\.Count - 1/);
        assert.match(xml, /Dim item As String = list\.Strings\(__idx0\)/);
        assert.doesNotMatch(xml, /For\s+Each/i);
      });
    });

    test("injects VS Code logger transport when requested", async () => {
      await withTempDir(async (tmp) => {
        seedProject(tmp);
        fs.writeFileSync(path.join(tmp, "src", "Principal.bas"), `Print("hello")`, "utf-8");

        const destXml = path.join(tmp, "TestProject.7Proj");
        const logFilePath = path.join(tmp, ".data7", "logs", "vscode-executor.log");
        Builder.buildProject(tmp, destXml, undefined, { vscodeLoggerFilePath: logFilePath });

        const xml = fs.readFileSync(destXml, "utf-8");
        assert.doesNotMatch(xml, /Imports mod_logger/);
        assert.match(xml, /mod_logger\.ConfigureVSCode/);
        assert.match(xml, /mod_logger\.Printe\(&quot;hello&quot;\)/);
      });
    });

    test("orders modules by namespace dependencies including qualified references", async () => {
      await withTempDir(async (tmp) => {
        seedProject(tmp);
        fs.writeFileSync(
          path.join(tmp, "src", "Principal.bas"),
          `Imports mod_consumer
Namespace mod_principal
   Class TPrincipalClass
      Public Sub Main()
      End Sub
   End Class
End Namespace
`,
          "utf-8",
        );

        const modulesDir = path.join(tmp, "data7_modules");
        fs.mkdirSync(modulesDir, { recursive: true });
        fs.writeFileSync(
          path.join(modulesDir, "mod_provider.bas"),
          `'@Module
Namespace mod_provider
   Class TProvider
   End Class
End Namespace
`,
          "utf-8",
        );
        fs.writeFileSync(
          path.join(modulesDir, "mod_consumer.bas"),
          `'@Module
Namespace mod_consumer
   Sub Run()
      mod_provider.TProvider
   End Sub
End Namespace
`,
          "utf-8",
        );

        const destXml = path.join(tmp, "TestProject.7Proj");
        Builder.buildProject(tmp, destXml);

        const xml = fs.readFileSync(destXml, "utf-8");
        const moduleOrder = [...xml.matchAll(/<(mod_[^>]+)>/g)].map((match) => match[1]);
        assert.ok(
          moduleOrder.indexOf("mod_provider") < moduleOrder.indexOf("mod_consumer"),
          "provider must be declared before consumer when referenced via qualified access",
        );
      });
    });

    test("monomorphizes generic modules copied into data7_modules", async () => {
      await withTempDir(async (tmp) => {
        seedProject(tmp);
        fs.writeFileSync(
          path.join(tmp, "src", "Principal.bas"),
          `Imports mod_box

Namespace mod_principal
   Class TPrincipalClass
      Public Sub Main()
         Dim box As Box<Integer> = New Box<Integer>()
      End Sub
   End Class
End Namespace
`,
          "utf-8",
        );

        const modulesDir = path.join(tmp, "data7_modules");
        fs.mkdirSync(modulesDir);
        fs.writeFileSync(
          path.join(modulesDir, "mod_box.bas"),
          `'@Module
Namespace mod_box
   Class Box<T>
      Value As T
   End Class
End Namespace
`,
          "utf-8",
        );

        const destXml = path.join(tmp, "TestProject.7Proj");
        Builder.buildProject(tmp, destXml);

        const xml = fs.readFileSync(destXml, "utf-8");
        assert.match(xml, /Class Box_Integer/);
        assert.match(xml, /Dim box As New Box_Integer\(\)/);
        assert.doesNotMatch(xml, /Class Box&lt;T&gt;/);
      });
    });

    test("recursively scans data7_modules, removes src path segment, and structures nested virtual folders", async () => {
      await withTempDir(async (tmp) => {
        seedProject(tmp);
        fs.writeFileSync(
          path.join(tmp, "src", "Principal.bas"),
          `Imports mod_nested
Namespace mod_principal
   Class TPrincipalClass
      Public Sub Main()
      End Sub
   End Class
End Namespace
`,
          "utf-8",
        );

        const modulesDir = path.join(tmp, "data7_modules");
        const subfolderDir = path.join(modulesDir, "helpers", "src", "helpers");
        fs.mkdirSync(subfolderDir, { recursive: true });
        fs.writeFileSync(
          path.join(subfolderDir, "mod_nested.bas"),
          `'@Module
Namespace mod_nested
   Public Sub Test()
   End Sub
End Namespace
`,
          "utf-8",
        );

        fs.writeFileSync(
          path.join(subfolderDir, "Principal.bas"),
          `' This is a dependency Principal.bas without namespace
Print("Hello global dependency")
`,
          "utf-8",
        );

        const destXml = path.join(tmp, "TestProject.7Proj");
        Builder.buildProject(tmp, destXml);

        const xml = fs.readFileSync(destXml, "utf-8");

        // Verify the module mod_nested was added
        assert.match(xml, /<mod_nested>/);
        assert.match(xml, /Namespace mod_nested/);

        // Verify that Principal.bas (without namespace) was NOT added
        assert.doesNotMatch(xml, /<Principal>/);
        assert.doesNotMatch(xml, /Hello global dependency/);

        // Verify that virtualFolders has data7_modules, helpers, and nested helpers folders (no 'src' folder)
        const configPath = path.join(tmp, "data7.json");
        const config = JSON.parse(fs.readFileSync(configPath, "utf-8"));
        const folders: { nome: string; id: string; pastaId: string }[] = config.virtualFolders;

        const d7ModulesFolder = folders.find((f) => f.nome === "data7_modules");
        assert.ok(d7ModulesFolder, "data7_modules virtual folder must exist");

        const helpersModuleFolder = folders.find(
          (f) => f.nome === "helpers" && f.pastaId === d7ModulesFolder.id,
        );
        assert.ok(helpersModuleFolder, "helpers module virtual folder must exist");

        // 'src' folder must not exist
        const srcFolder = folders.find((f) => f.nome === "src");
        assert.ok(!srcFolder, "src virtual folder must NOT exist");

        const nestedHelpersFolder = folders.find(
          (f) => f.nome === "helpers" && f.pastaId === helpersModuleFolder.id,
        );
        assert.ok(
          nestedHelpersFolder,
          "nested helpers folder (promoted) must exist under helpersModuleFolder",
        );
      });
    });

    test("imports mod_tlist for parameter array sugar without explicit Imports", async () => {
      await withTempDir(async (tmp) => {
        seedProject(tmp);
        fs.writeFileSync(
          path.join(tmp, "src", "Principal.bas"),
          `Imports mod_grid_builder

Dim _cols[] As mod_grid_builder.TGridColumnDef = []

Sub Main()
End Sub
`,
          "utf-8",
        );
        fs.writeFileSync(
          path.join(tmp, "src", "mod_grid_builder.bas"),
          `Namespace mod_grid_builder
   Class TGridColumnDef
   End Class
   Class TGridBuilder
      Function Columns(pColumns[] As TGridColumnDef) As TGridBuilder
         Columns = me
      End Function
   End Class
End Namespace
`,
          "utf-8",
        );

        const modulesDir = path.join(tmp, "data7_modules");
        fs.mkdirSync(modulesDir);
        fs.writeFileSync(
          path.join(modulesDir, "mod_tlist.bas"),
          `'@Module
Namespace mod_tlist
   Class TTList<T>
      Sub Push(pValue As T)
      End Sub
   End Class
End Namespace
`,
          "utf-8",
        );

        const destXml = path.join(tmp, "TestProject.7Proj");
        Builder.buildProject(tmp, destXml);

        const xml = fs.readFileSync(destXml, "utf-8");
        assert.equal((xml.match(/Imports mod_tlist/g) ?? []).length >= 2, true);
        assert.match(xml, /Dim _cols As New TTList_TGridColumnDef\(\)/);
        assert.match(xml, /Function Columns\(pColumns As TTList_TGridColumnDef\)/);
        assert.match(xml, /Class TTList_TGridColumnDef/);
      });
    });

    test("materializes TTList_T from nested array-list sugar inside another generic template", async () => {
      await withTempDir(async (tmp) => {
        seedProject(tmp);
        fs.writeFileSync(
          path.join(tmp, "src", "Principal.bas"),
          `Imports mod_grid_data

Sub Main()
   Dim data As New TGridData()
End Sub
`,
          "utf-8",
        );
        fs.writeFileSync(
          path.join(tmp, "src", "mod_grid_data.bas"),
          `Imports mod_ttmatrix
Imports mod_grid_row

Namespace mod_grid_data
   Class TGridData
      Inherits TTMatrix<TGridRow>
   End Class
End Namespace
`,
          "utf-8",
        );
        fs.writeFileSync(
          path.join(tmp, "src", "mod_grid_row.bas"),
          `Namespace mod_grid_row
   Class TGridRow
   End Class
End Namespace
`,
          "utf-8",
        );

        const modulesDir = path.join(tmp, "data7_modules");
        fs.mkdirSync(modulesDir);
        fs.writeFileSync(
          path.join(modulesDir, "mod_tlist.bas"),
          `'@Module
Namespace mod_tlist
   Class TTList<T>
      Sub Push(pValue As T)
      End Sub
   End Class
End Namespace
`,
          "utf-8",
        );
        fs.writeFileSync(
          path.join(modulesDir, "mod_ttmatrix.bas"),
          `'@Module
Imports mod_tlist

Namespace mod_ttmatrix
   Class TTMatrix<TypeRow>
      Function FilterRows() As TTList<TypeRow>
         Dim result[] As TypeRow = []
         FilterRows = result
      End Function
   End Class
End Namespace
`,
          "utf-8",
        );

        const destXml = path.join(tmp, "TestProject.7Proj");
        Builder.buildProject(tmp, destXml);

        const xml = fs.readFileSync(destXml, "utf-8");
        assert.match(xml, /Function FilterRows\(\) As TTList_TGridRow/);
        assert.match(xml, /Dim result As New TTList_TGridRow\(\)/);
        assert.match(xml, /Class TTList_TGridRow/);
      });
    });

    test("materializes distinct TTList monomorphs when TCampo exists in two namespaces", async () => {
      await withTempDir(async (tmp) => {
        seedProject(tmp);
        fs.writeFileSync(
          path.join(tmp, "src", "Principal.bas"),
          `Imports table_campo
Imports Ambient

Sub Main()
   Dim row As New TCampo()
   Dim ambientRow As New Ambient.TCampo()
   Dim ambientItems As Ambient.THolder
End Sub
`,
          "utf-8",
        );

        const modulesDir = path.join(tmp, "data7_modules");
        fs.mkdirSync(modulesDir);
        fs.writeFileSync(
          path.join(modulesDir, "mod_tlist.bas"),
          `'@Module
Namespace mod_tlist
   Class TTList<T>
      Sub Push(pValue As T)
      End Sub
   End Class
End Namespace
`,
          "utf-8",
        );
        fs.writeFileSync(
          path.join(modulesDir, "TablesTable.bas"),
          `'@Module
Imports mod_tlist

Namespace TablesTable
   MustInherit Class TTableOf<T>
      Shared Function Fetch() As TTList<T>
         Dim rows As New TTList<T>()
         rows.Push(T(raw))
         Fetch = rows
      End Function
   End Class
End Namespace
`,
          "utf-8",
        );
        fs.writeFileSync(
          path.join(modulesDir, "table_campo.bas"),
          `'@Module
Imports TablesTable

Namespace table_campo
   Class TCampo
      Inherits TTableOf<TCampo>
   End Class
End Namespace
`,
          "utf-8",
        );
        fs.writeFileSync(
          path.join(modulesDir, "mod_ambient.bas"),
          `'@Module
Imports mod_tlist

Namespace Ambient
   Class TCampo
   End Class

   Class THolder
      Function Items() As TTList<TCampo>
      End Function
   End Class
End Namespace
`,
          "utf-8",
        );

        const destXml = path.join(tmp, "TestProject.7Proj");
        Builder.buildProject(tmp, destXml);

        const xml = fs.readFileSync(destXml, "utf-8");
        assert.match(xml, /Class TTList_table_campo_TCampo/);
        assert.match(xml, /Class TTList_Ambient_TCampo/);
        assert.match(xml, /Sub Push\(pValue As table_campo\.TCampo\)/);
        assert.match(xml, /Sub Push\(pValue As Ambient\.TCampo\)/);
        assert.match(xml, /rows\.Push\(table_campo\.TCampo\(raw\)\)/);
        assert.match(xml, /Inherits TTableOf_table_campo_TCampo/);
        assert.doesNotMatch(xml, /Class TTList_TCampo\b/);
      });
    });

    test("does not import the flat monomorph TTList_TCampoValue from Cache.Find<T>", async () => {
      await withTempDir(async (tmp) => {
        seedProject(tmp);
        fs.writeFileSync(
          path.join(tmp, "src", "ambient_campo.bas"),
          `Namespace ambient_campo
   Class TCampoValue
   End Class
End Namespace
`,
          "utf-8",
        );
        fs.writeFileSync(
          path.join(tmp, "src", "ambient_campos.bas"),
          `Imports ambient_campo
Imports mod_tlist

Namespace ambient_campos
   Class TCampoList
      Inherits TTList<TCampoValue>
   End Class
End Namespace
`,
          "utf-8",
        );
        fs.writeFileSync(
          path.join(tmp, "src", "mod_ambient.bas"),
          `Imports mod_cache

Namespace Ambient
   Class TContext
   End Class

   Sub Load()
      Dim found As TObject = Cache.Find<TContext>("Ambient", "key")
   End Sub
End Namespace
`,
          "utf-8",
        );

        const modulesDir = path.join(tmp, "data7_modules");
        fs.mkdirSync(modulesDir);
        fs.writeFileSync(
          path.join(modulesDir, "mod_tlist.bas"),
          `Namespace mod_tlist
   Class TTList<T>
      Function Find(pValue As T) As T
      End Function
      Sub Push(pValue As T)
      End Sub
   End Class
End Namespace
`,
          "utf-8",
        );
        fs.writeFileSync(
          path.join(modulesDir, "mod_cache.bas"),
          `Namespace mod_cache
   Class Cache
      Shared Function Find<T>(pPool As String, pKey As String) As T
      End Function
   End Class
End Namespace
`,
          "utf-8",
        );

        const destXml = path.join(tmp, "TestProject.7Proj");
        Builder.buildProject(tmp, destXml);

        const xml = fs.readFileSync(destXml, "utf-8");
        assert.match(xml, /Class TTList_TCampoValue/);
        assert.match(xml, /Inherits TTList_TCampoValue/);
        assert.match(xml, /Cache\.Find_/);
        assert.doesNotMatch(xml, /Imports TTList_TCampoValue/);
      });
    });

    test("imports mod_tlist when enum array sugar materializes TTList_Color", async () => {
      await withTempDir(async (tmp) => {
        seedProject(tmp);
        fs.writeFileSync(
          path.join(tmp, "src", "Principal.bas"),
          `Enun Color
   Red
End Enun

Dim colors[] As Color = [Color.Red]
`,
          "utf-8",
        );

        const modulesDir = path.join(tmp, "data7_modules");
        fs.mkdirSync(modulesDir);
        fs.writeFileSync(
          path.join(modulesDir, "mod_tlist.bas"),
          `'@Module
Namespace mod_tlist
   Class TTList<T>
      Sub Push(pValue As T)
      End Sub
   End Class
End Namespace
`,
          "utf-8",
        );

        const destXml = path.join(tmp, "TestProject.7Proj");
        Builder.buildProject(tmp, destXml);

        const xml = fs.readFileSync(destXml, "utf-8");
        assert.match(xml, /Imports mod_tlist/);
        assert.match(xml, /Dim colors As New TTList_Color\(\)/);
        assert.match(xml, /colors\.Push\(Color\.Red\)/);
      });
    });

    test("builds primitive array-list operations from canonical example", async () => {
      await withTempDir(async (tmp) => {
        seedProject(tmp);
        fs.writeFileSync(
          path.join(tmp, "src", "mod_testes_array_primitivo.bas"),
          stripExampleHeader(loadExample("sugar/array-list/01-primitive-filter-map-reduce.bas")),
          "utf-8",
        );
        fs.writeFileSync(
          path.join(tmp, "src", "Principal.bas"),
          `Imports mod_testes_array_primitivo

Sub Main()
   mod_testes_array_primitivo.ExecutarTesteArrayPrimitivo()
End Sub
`,
          "utf-8",
        );

        const modulesDir = path.join(tmp, "data7_modules");
        fs.mkdirSync(modulesDir);
        fs.writeFileSync(
          path.join(modulesDir, "mod_tlist.bas"),
          `'@Module
${loadFixture("array-list/ttlist-stub.bas")}
`,
          "utf-8",
        );

        const destXml = path.join(tmp, "TestProject.7Proj");
        Builder.buildProject(tmp, destXml);

        const xml = fs.readFileSync(destXml, "utf-8");
        assert.match(xml, /Dim numeros As New TTList_Integer\(\)/);
        assert.match(xml, /numeros\.Unshift\(0\)/);
        assert.match(xml, /numeros\.Find\(HelperNumero\.FindMaiorQue4\)/);
        assert.doesNotMatch(xml, /\bpItem As T\b/);
      });
    });

    test("builds four-stage array-list chain with intermediate Map/Reduce monomorphs", async () => {
      await withTempDir(async (tmp) => {
        seedProject(tmp);
        fs.writeFileSync(
          path.join(tmp, "src", "mod_exemplo_encadeamento.bas"),
          stripExampleHeader(loadExample("sugar/array-list/03-four-stage-chain.bas")),
          "utf-8",
        );
        fs.writeFileSync(
          path.join(tmp, "src", "Principal.bas"),
          `Imports mod_exemplo_encadeamento

Sub Main()
   mod_exemplo_encadeamento.ProcessarUpgradesCG125()
End Sub
`,
          "utf-8",
        );

        const modulesDir = path.join(tmp, "data7_modules");
        fs.mkdirSync(modulesDir);
        fs.writeFileSync(
          path.join(modulesDir, "mod_tlist.bas"),
          `'@Module
${loadFixture("array-list/ttlist-stub.bas")}
`,
          "utf-8",
        );

        const destXml = path.join(tmp, "TestProject.7Proj");
        Builder.buildProject(tmp, destXml);

        const xml = fs.readFileSync(destXml, "utf-8");
        assert.match(xml, /Imports mod_tlist/);
        assert.match(xml, /Dim carrinhoPecas As New TTList_PecaMoto\(\)/);
        assert.match(xml, /Dim relatorioFinal As String/);
        assert.match(xml, /Map_OrdemServico/);
        assert.match(xml, /Map_String/);
        assert.match(xml, /Reduce_String/);
        assert.doesNotMatch(xml, /\bpItem As T\b/);
      });
    });

    test("reuses cached transpilation for unchanged files", async () => {
      await withTempDir(async (tmp) => {
        seedProject(tmp);
        fs.writeFileSync(
          path.join(tmp, "src", "helper.bas"),
          `Namespace mod_helper
   Class THelper
      Public Sub Touch()
         Print("one")
      End Sub
   End Class
End Namespace
`,
          "utf-8",
        );

        const destXml = path.join(tmp, "TestProject.7Proj");
        Builder.buildProject(tmp, destXml);

        const { SugarTranspiler } = await import("../../project/transpiler");
        const originalTranspile = SugarTranspiler.transpile;
        let transpileCalls = 0;
        SugarTranspiler.transpile = (...args: Parameters<typeof originalTranspile>) => {
          transpileCalls++;
          return originalTranspile(...args);
        };
        try {
          fs.writeFileSync(
            path.join(tmp, "src", "helper.bas"),
            `Namespace mod_helper
   Class THelper
      Public Sub Touch()
         Print("two")
      End Sub
   End Class
End Namespace
`,
            "utf-8",
          );

          Builder.buildProject(tmp, destXml);

          assert.equal(transpileCalls, 1);
        } finally {
          SugarTranspiler.transpile = originalTranspile;
        }
      });
    });

    test("does not strip comments or string content when minify is not enabled", async () => {
      await withTempDir(async (tmp) => {
        seedProject(tmp);
        fs.writeFileSync(
          path.join(tmp, "src", "Principal.bas"),
          `Namespace mod_principal
   Class TPrincipalClass
      Public Sub Main()
         Dim sql As String = "SELECT * FROM T WHERE Name = '' AND Kind = 'A'" ' keep regular comment
         Dim command As String = "$l.Prefixes.Add(""http://+:8080/"")"
      End Sub
   End Class
End Namespace
`,
          "utf-8",
        );

        const destXml = path.join(tmp, "TestProject.7Proj");
        Builder.buildProject(tmp, destXml);

        const xml = fs.readFileSync(destXml, "utf-8");
        assert.match(xml, /Name = &apos;&apos; AND Kind = &apos;A&apos;/);
        assert.match(xml, /\$l\.Prefixes\.Add\(&quot;&quot;http:\/\/\+:8080\/&quot;&quot;\)/);
        assert.match(xml, /keep regular comment/);
      });
    });

    test("applies build.prune from optimization options", async () => {
      await withTempDir(async (tmp) => {
        seedProject(tmp);
        const configPath = path.join(tmp, "data7.json");
        const config = JSON.parse(fs.readFileSync(configPath, "utf-8")) as {
          build?: unknown;
        };
        config.build = {
          optimization: {
            sourceMap: true,
            minify: {
              enabled: false,
              stripComments: false,
            },
            prune: {
              enabled: true,
              report: false,
              strategy: "principal-closure",
              alwaysInclude: [],
            },
            uglify: {
              enabled: false,
            },
          },
        };
        fs.writeFileSync(configPath, JSON.stringify(config, null, 2), "utf-8");

        fs.writeFileSync(
          path.join(tmp, "src", "Principal.bas"),
          `Imports mod_helper
Namespace mod_principal
   Class Program
      Public Sub Main()
         Dim helper As New THelper()
         helper.Touch()
      End Sub
   End Class
End Namespace
`,
          "utf-8",
        );
        fs.writeFileSync(
          path.join(tmp, "src", "helper.bas"),
          `Namespace mod_helper
   Class THelper
      Public Sub New()
      End Sub

      Public Sub Touch()
      End Sub
   End Class
End Namespace

Namespace mod_unused
   Class DeadClass
   End Class
End Namespace
`,
          "utf-8",
        );

        const destXml = path.join(tmp, "TestProject.7Proj");
        Builder.buildProject(tmp, destXml);

        const xml = fs.readFileSync(destXml, "utf-8");
        assert.match(xml, /Sub Main/);
        assert.match(xml, /Class THelper/);
        assert.match(xml, /Sub Touch/);
        assert.doesNotMatch(xml, /Namespace mod_unused/);
        assert.doesNotMatch(xml, /DeadClass/);
      });
    });

    test("prune-enabled builds do not monomorphize generics from unused dependency modules", async () => {
      await withTempDir(async (tmp) => {
        seedProject(tmp);
        const configPath = path.join(tmp, "data7.json");
        const config = JSON.parse(fs.readFileSync(configPath, "utf-8")) as {
          build?: unknown;
        };
        config.build = {
          optimization: {
            sourceMap: false,
            minify: { enabled: false, stripComments: false },
            prune: {
              enabled: true,
              report: false,
              strategy: "principal-closure",
              alwaysInclude: [],
              remove: {
                namespaces: true,
                classes: false,
                structures: false,
                enums: false,
                delegates: false,
                methods: false,
                declareMethods: false,
                fields: false,
                properties: false,
                consts: false,
                variables: false,
                unusedImports: false,
                localVariables: false,
              },
            },
            uglify: { enabled: false },
          },
        };
        fs.writeFileSync(configPath, JSON.stringify(config, null, 2), "utf-8");
        fs.writeFileSync(
          path.join(tmp, "src", "Principal.bas"),
          `Imports mod_tlist
Namespace mod_grid
   Class Program
      Public Sub Main()
         Dim xs As New TTList<Integer>()
         Print(xs.First())
      End Sub
   End Class
End Namespace
`,
          "utf-8",
        );

        const coreDir = path.join(tmp, "data7_modules", "core_modules");
        fs.mkdirSync(coreDir, { recursive: true });
        fs.writeFileSync(
          path.join(coreDir, "mod_tlist.bas"),
          `'@Module
Namespace mod_tlist
   Delegate Function TFindDel<T>(pValue As T, i As Integer, extra As Variant) As Boolean
   Class TTList<T>
      Function First() As T
         First = Null
      End Function
   End Class
End Namespace
`,
          "utf-8",
        );

        const matrixDir = path.join(tmp, "data7_modules", "mod_matrix", "src");
        fs.mkdirSync(matrixDir, { recursive: true });
        fs.writeFileSync(
          path.join(matrixDir, "mod_matrix.bas"),
          `'@Module
Namespace mod_matrix
   Class MyGridRow
   End Class

   Class MatrixHost
      Public Sub Build()
         Dim rows As New TTList<MyGridRow>()
      End Sub
   End Class
End Namespace
`,
          "utf-8",
        );
        // Real packages often ship a namespace-less Principal.bas under data7_modules
        // (demos/tests). It is indexed for generics discovery but must not become the
        // reachability seed or always-include source for the consuming project.
        fs.writeFileSync(
          path.join(matrixDir, "Principal.bas"),
          `Class MyGridCol
End Class

Sub RunDemo()
   Dim rows As New TTList<MyGridRow>()
   Dim cols[] As MyGridCol
End Sub
`,
          "utf-8",
        );

        const destXml = path.join(tmp, "TestProject.7Proj");
        Builder.buildProject(tmp, destXml);
        const xml = fs.readFileSync(destXml, "utf-8");

        assert.doesNotMatch(xml, /Namespace mod_matrix/);
        assert.doesNotMatch(xml, /MyGridRow/);
        assert.doesNotMatch(xml, /MyGridCol/);
        assert.doesNotMatch(xml, /TTList_MyGridRow/);
        assert.doesNotMatch(xml, /TTList_MyGridCol/);
        assert.doesNotMatch(xml, /TFindDel_MyGridRow/);
        assert.match(xml, /TTList_Integer/);
      });
    });

    test("prune-enabled builds still materialize TTList_LogTransport used inside logger-print runtime", async () => {
      await withTempDir(async (tmp) => {
        seedProject(tmp);
        const configPath = path.join(tmp, "data7.json");
        const config = JSON.parse(fs.readFileSync(configPath, "utf-8")) as {
          build?: unknown;
        };
        config.build = {
          optimization: {
            sourceMap: false,
            minify: { enabled: false, stripComments: false },
            prune: {
              enabled: true,
              report: false,
              strategy: "principal-closure",
              alwaysInclude: [],
              remove: {
                namespaces: true,
                classes: true,
                structures: true,
                enums: true,
                delegates: true,
                methods: true,
                declareMethods: true,
                fields: true,
                properties: true,
                consts: true,
                variables: true,
                unusedImports: true,
                localVariables: true,
              },
            },
            uglify: { enabled: false },
          },
        };
        fs.writeFileSync(configPath, JSON.stringify(config, null, 2), "utf-8");
        fs.writeFileSync(
          path.join(tmp, "src", "Principal.bas"),
          `Namespace mod_grid
   Class Program
      Public Sub Main()
         Print("hello")
      End Sub
   End Class
End Namespace
`,
          "utf-8",
        );

        const coreDir = path.join(tmp, "data7_modules", "core_modules");
        fs.mkdirSync(coreDir, { recursive: true });
        fs.writeFileSync(
          path.join(coreDir, "mod_tlist.bas"),
          `'@Module
Namespace mod_tlist
   Class TTList<T>
      Sub Push(pValue As T)
      End Sub
   End Class
End Namespace
`,
          "utf-8",
        );
        fs.writeFileSync(
          path.join(coreDir, "mod_logger.bas"),
          `'@Module
Namespace mod_logger
   Class LogTransport
   End Class
   Class LogTransportList
      Private _list As TTList<LogTransport>
      Sub New()
         me._list = New TTList<LogTransport>()
      End Sub
   End Class
   Sub Printe(pMessage As String)
      Dim transports As New LogTransportList()
   End Sub
End Namespace
`,
          "utf-8",
        );

        const destXml = path.join(tmp, "TestProject.7Proj");
        Builder.buildProject(tmp, destXml);
        const xml = fs.readFileSync(destXml, "utf-8");

        assert.match(xml, /mod_logger\.Printe/);
        assert.match(xml, /Private _list As TTList_LogTransport/);
        assert.match(xml, /Class TTList_LogTransport/);
      });
    });

    test("emits .map.json and uglify-map when sourceMap + uglify are enabled", async () => {
      await withTempDir(async (tmp) => {
        seedProject(tmp);
        const configPath = path.join(tmp, "data7.json");
        const config = JSON.parse(fs.readFileSync(configPath, "utf-8")) as {
          build?: unknown;
        };
        config.build = {
          optimization: {
            sourceMap: true,
            minify: { enabled: false, stripComments: false },
            prune: { enabled: false },
            uglify: { enabled: true },
          },
        };
        fs.writeFileSync(configPath, JSON.stringify(config, null, 2), "utf-8");
        fs.writeFileSync(
          path.join(tmp, "src", "Principal.bas"),
          `Namespace mod_app
  Class Runner
    Sub Main()
      Dim helper As New THelper()
      helper.Run()
    End Sub
  End Class
End Namespace
`,
          "utf-8",
        );
        fs.writeFileSync(
          path.join(tmp, "src", "mod_helper.bas"),
          `Namespace helpers
  Class THelper
    Sub Run()
    End Sub
  End Class
End Namespace
`,
          "utf-8",
        );

        const destXml = path.join(tmp, "TestProject.7Proj");
        Builder.buildProject(tmp, destXml);

        const mapBeside = `${destXml}.map.json`;
        const mapUnderBuild = path.join(tmp, ".data7", "build", "TestProject.7Proj.map.json");
        const uglifyBeside = path.join(tmp, "TestProject.uglify-map.json");
        assert.ok(fs.existsSync(mapBeside), "source map beside .7Proj");
        assert.ok(fs.existsSync(mapUnderBuild), "source map under .data7/build");
        assert.ok(fs.existsSync(uglifyBeside), "uglify-map beside project");

        const sourceMap = JSON.parse(fs.readFileSync(mapBeside, "utf-8")) as {
          version: number;
          segments: unknown[];
          symbols: { originalName: string; generatedName: string; kind: string }[];
        };
        assert.equal(sourceMap.version, 1);
        assert.ok(sourceMap.segments.length > 0, "segments present");
        assert.ok(
          sourceMap.symbols.some((s) => s.originalName === "THelper" || s.kind === "type"),
          "symbols include renamed types/members",
        );
        assert.ok(
          sourceMap.symbols.every((s) => s.generatedName.length > 0),
          "generated names are non-empty",
        );
      });
    });

    test("stripComments does not drop keep-name before uglify", async () => {
      await withTempDir(async (tmp) => {
        seedProject(tmp);
        const configPath = path.join(tmp, "data7.json");
        const config = JSON.parse(fs.readFileSync(configPath, "utf-8")) as {
          build?: unknown;
        };
        config.build = {
          optimization: {
            sourceMap: false,
            minify: { enabled: true, stripComments: true, collapseWhitespace: false },
            prune: { enabled: false },
            uglify: { enabled: true },
          },
        };
        fs.writeFileSync(configPath, JSON.stringify(config, null, 2), "utf-8");
        fs.writeFileSync(
          path.join(tmp, "src", "Principal.bas"),
          `Namespace mod_app
  Class Program
    Sub Main()
      ' @data7:keep-name
      Dim CodContaFinanceira As String
      Dim scratch As String
      CodContaFinanceira = scratch
    End Sub
  End Class
End Namespace
`,
          "utf-8",
        );

        const destXml = path.join(tmp, "TestProject.7Proj");
        Builder.buildProject(tmp, destXml);
        const xml = fs.readFileSync(destXml, "utf-8");
        assert.match(xml, /Dim CodContaFinanceira/);
        assert.doesNotMatch(xml, /Dim scratch/i);
        assert.doesNotMatch(xml, /@data7:keep-name/);
      });
    });
  });
});

describe("Decompiler", () => {
  describe("decompileProject", () => {
    test("re-emits src/Principal.bas and data7.json from a built .7Proj", async () => {
      await withTempDir(async (tmp) => {
        const { destXml } = seedProject(tmp);
        Builder.buildProject(tmp, destXml);

        const dest = path.join(tmp, "decompiled");
        fs.mkdirSync(dest);
        Decompiler.decompileProject(destXml, dest);

        assert.ok(
          fs.existsSync(path.join(dest, "src", "Principal.bas")),
          "decompiled tree must contain src/Principal.bas",
        );
        assert.ok(
          fs.existsSync(path.join(dest, "data7.json")),
          "decompiled tree must contain data7.json",
        );
      });
    });

    test("extracts only namespaces marked with @Module-Imported as dependencies", async () => {
      await withTempDir(async (tmp) => {
        const xml = `<?xml version="1.0" encoding="utf-8"?>
<Projeto_Data7 _Language="Basic" _Version="1.0">
  <Opcoes>
    <Versao>1.0.0.0</Versao>
  </Opcoes>
  <Codigo>' Principal code</Codigo>
  <Pastas/>
  <Modulos>
    <mod_strings_helper>
      <Codigo>Namespace mod_strings_helper
    ' some custom logic
End Namespace</Codigo>
      <PastaID></PastaID>
      <Aberto>True</Aberto>
      <OrdemAbertura>0</OrdemAbertura>
    </mod_strings_helper>
    <mod_logger>
      <Codigo>'@Module-Imported
Namespace mod_logger
    ' some logger logic
End Namespace</Codigo>
      <PastaID></PastaID>
      <Aberto>True</Aberto>
      <OrdemAbertura>1</OrdemAbertura>
    </mod_logger>
  </Modulos>
</Projeto_Data7>`;

        const projPath = path.join(tmp, "TestProj.7Proj");
        fs.writeFileSync(projPath, xml, "utf-8");

        const dest = path.join(tmp, "decompiled");
        fs.mkdirSync(dest);

        const meta = Decompiler.decompileProject(projPath, dest);

        assert.ok(
          fs.existsSync(path.join(dest, "src", "mod_strings_helper.bas")),
          "mod_strings_helper must be decompiled to src/ because it has no @Module-Imported marker",
        );
        assert.ok(
          !fs.existsSync(path.join(dest, "src", "mod_logger.bas")),
          "mod_logger must NOT be decompiled to src/ because it has @Module-Imported marker",
        );
        assert.ok(
          fs.existsSync(path.join(dest, "data7_modules", "mod_logger.bas")),
          "mod_logger must be preserved in data7_modules/ when it is not known in the repository",
        );

        assert.ok(
          meta.dependencies?.mod_logger !== undefined,
          "mod_logger must be detected as a dependency",
        );
        assert.ok(
          meta.dependencies?.mod_strings_helper === undefined,
          "mod_strings_helper must NOT be detected as a dependency",
        );
      });
    });

    test("does not materialize known shared XML modules into data7_modules", async () => {
      await withTempDir(async (tmp) => {
        const xml = `<?xml version="1.0" encoding="utf-8"?>
<Projeto_Data7 _Language="Basic" _Version="1.0">
  <Opcoes>
    <Versao>1.0.0.0</Versao>
  </Opcoes>
  <Codigo>' Principal code</Codigo>
  <Pastas/>
  <Modulos>
    <mod_logger>
      <Codigo>'@Module
Namespace mod_logger
End Namespace</Codigo>
      <PastaID></PastaID>
      <Aberto>True</Aberto>
      <OrdemAbertura>0</OrdemAbertura>
    </mod_logger>
  </Modulos>
</Projeto_Data7>`;

        const projPath = path.join(tmp, "TestProj.7Proj");
        fs.writeFileSync(projPath, xml, "utf-8");

        const dest = path.join(tmp, "decompiled");
        fs.mkdirSync(dest);

        Decompiler.decompileProject(projPath, dest, new Set(["mod_logger"]));

        assert.equal(fs.existsSync(path.join(dest, "data7_modules", "mod_logger.bas")), false);
      });
    });
  });
});

describe("Builder — openEditorPaths", () => {
  afterEach(() => {
    Builder.__resetBuildCacheForTests();
  });

  test("marks only the listed module as Aberto when openEditorPaths is provided", async () => {
    await withTempDir(async (tmp) => {
      const { destXml } = seedProject(tmp);
      // Add two extra modules
      const modAPath = path.join(tmp, "src", "ModuloA.bas");
      const modBPath = path.join(tmp, "src", "ModuloB.bas");
      fs.writeFileSync(modAPath, "Namespace ModuloA\nEnd Namespace\n", "utf-8");
      fs.writeFileSync(modBPath, "Namespace ModuloB\nEnd Namespace\n", "utf-8");

      // Only ModuloA is "open" in the editor
      Builder.buildProject(tmp, destXml, undefined, {
        openEditorPaths: new Set([modAPath.toLowerCase()]),
      });

      const xml = fs.readFileSync(destXml, "utf-8");

      // ModuloA must be open
      const modAMatch = xml.match(/<ModuloA>([\s\S]*?)<\/ModuloA>/);
      assert.ok(modAMatch, "ModuloA block must exist in XML");
      const modAContent = modAMatch[1] ?? "";
      assert.match(modAContent, /<Aberto>true<\/Aberto>/, "ModuloA must be Aberto=true");

      // ModuloB must be closed
      const modBMatch = xml.match(/<ModuloB>([\s\S]*?)<\/ModuloB>/);
      assert.ok(modBMatch, "ModuloB block must exist in XML");
      const modBContent = modBMatch[1] ?? "";
      assert.match(modBContent, /<Aberto>false<\/Aberto>/, "ModuloB must be Aberto=false");
    });
  });

  test("defaults new modules to Aberto=false when openEditorPaths is not provided", async () => {
    await withTempDir(async (tmp) => {
      const { destXml } = seedProject(tmp);
      fs.writeFileSync(
        path.join(tmp, "src", "ModuloC.bas"),
        "Namespace ModuloC\nEnd Namespace\n",
        "utf-8",
      );

      Builder.buildProject(tmp, destXml);

      const xml = fs.readFileSync(destXml, "utf-8");
      const modCMatch = xml.match(/<ModuloC>([\s\S]*?)<\/ModuloC>/);
      assert.ok(modCMatch, "ModuloC block must exist in XML");
      const modCContent = modCMatch[1] ?? "";
      assert.match(
        modCContent,
        /<Aberto>false<\/Aberto>/,
        "new module without openEditorPaths must default to Aberto=false",
      );
    });
  });

  test("preserves saved aberto metadata when openEditorPaths is not provided", async () => {
    await withTempDir(async (tmp) => {
      const { destXml } = seedProject(tmp);
      const modDPath = path.join(tmp, "src", "ModuloD.bas");
      fs.writeFileSync(modDPath, "Namespace ModuloD\nEnd Namespace\n", "utf-8");

      // First build: pass openEditorPaths so ModuloD is marked open
      Builder.buildProject(tmp, destXml, undefined, {
        openEditorPaths: new Set([modDPath.toLowerCase()]),
      });

      // Second build: no openEditorPaths — saved metadata (aberto=true) must be preserved
      Builder.__resetBuildCacheForTests();
      Builder.buildProject(tmp, destXml);

      const xml = fs.readFileSync(destXml, "utf-8");
      const modDMatch = xml.match(/<ModuloD>([\s\S]*?)<\/ModuloD>/);
      assert.ok(modDMatch, "ModuloD block must exist in XML");
      const modDContent = modDMatch[1] ?? "";
      assert.match(
        modDContent,
        /<Aberto>true<\/Aberto>/,
        "ModuloD must remain Aberto=true from saved metadata",
      );
    });
  });
});

describe("Builder + Decompiler round-trip", () => {
  test("build → decompile → build preserves the Principal.bas content (idempotency)", async () => {
    await withTempDir(async (tmp) => {
      const { destXml } = seedProject(tmp);
      Builder.buildProject(tmp, destXml);

      const dest = path.join(tmp, "decompiled");
      fs.mkdirSync(dest);
      Decompiler.decompileProject(destXml, dest);

      // Re-build the decompiled tree and compare the file lists; we are not
      // diffing the XML byte-for-byte (GUIDs / timestamps vary), only proving
      // that the round-trip yields a buildable project.
      const destXml2 = path.join(tmp, "Decompiled.7Proj");
      Builder.buildProject(dest, destXml2);
      assert.ok(fs.existsSync(destXml2), "rebuilt .7Proj must exist");

      const originalSrc = fs.readFileSync(path.join(tmp, "src", "Principal.bas"), "utf-8");
      const roundTrippedSrc = fs.readFileSync(path.join(dest, "src", "Principal.bas"), "utf-8");
      assert.equal(
        roundTrippedSrc.trim(),
        originalSrc.trim(),
        "Principal.bas content must round-trip unchanged",
      );
    });
  });

  test("preserves global Print calls untouched when interceptPrintEnabled is false", async () => {
    await withTempDir(async (tmp) => {
      const { destXml } = seedProject(tmp);
      fs.writeFileSync(
        path.join(tmp, "src", "Principal.bas"),
        [
          "Namespace mod_principal",
          "  Class TPrincipalClass",
          "    Sub Main()",
          '      Dim label As String = True ? "ok" : "fail"',
          '      Print("direct output")',
          "    End Sub",
          "  End Class",
          "End Namespace",
        ].join("\n"),
        "utf-8",
      );

      Builder.buildProject(tmp, destXml, undefined, { interceptPrintEnabled: false });
      const xml = fs.readFileSync(destXml, "utf-8");
      assert.doesNotMatch(xml, /mod_logger\.Print/i);
      assert.match(xml, /Print\(&quot;direct output&quot;\)/);
      // Other sugars still run normally when only Print interception is disabled
      assert.doesNotMatch(xml, /True \? &quot;ok&quot; : &quot;fail&quot;/);
    });
  });

  test("skips ConfigureVSCode injection on F5 when interceptPrintEnabled is false so unused mod_logger stays pruned", async () => {
    await withTempDir(async (tmp) => {
      const { destXml } = seedProject(tmp);
      const loggerDir = path.join(tmp, "data7_modules", "core_modules");
      fs.mkdirSync(loggerDir, { recursive: true });
      fs.writeFileSync(
        path.join(loggerDir, "mod_logger.bas"),
        [
          "Namespace mod_logger",
          "  Public Sub ConfigureVSCode(filePath As String)",
          "  End Sub",
          "  Public Sub Printe(msg As String)",
          "  End Sub",
          "End Namespace",
        ].join("\n"),
        "utf-8",
      );
      fs.writeFileSync(
        path.join(tmp, "src", "Principal.bas"),
        [
          "Namespace mod_principal",
          "  Class TPrincipalClass",
          "    Sub Main()",
          '      Print("raw console")',
          "    End Sub",
          "  End Class",
          "End Namespace",
        ].join("\n"),
        "utf-8",
      );

      Builder.buildProject(tmp, destXml, undefined, {
        vscodeLoggerFilePath: path.join(tmp, ".data7", "logs", "vscode-executor.log"),
        interceptPrintEnabled: false,
        optimizationOverride: { prune: { enabled: true } },
      });

      const xml = fs.readFileSync(destXml, "utf-8");
      assert.doesNotMatch(xml, /mod_logger\.ConfigureVSCode/i);
      assert.doesNotMatch(xml, /<mod_logger>/i);
      assert.match(xml, /Print\(&quot;raw console&quot;\)/);
    });
  });
});
