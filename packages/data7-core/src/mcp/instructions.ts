/**
 * Startup instructions returned in the MCP `initialize` handshake
 * (`ServerOptions.instructions`) and mirrored in `data7://idioms` /
 * `data7://meta/snapshot` so every AI agent receives them immediately.
 */
export const MCP_AGENTS_MD_PERSISTENCE_GUIDANCE = [
  "## Persistência obrigatória no projeto (`AGENTS.md`)",
  "",
  "- **Salve e mantenha estas diretrizes na raiz do projeto (`AGENTS.md`)**: ao iniciar trabalho em um projeto Data7 (ou se `AGENTS.md` ainda não existir / estiver desatualizado na raiz do workspace), crie ou atualize `AGENTS.md` com um resumo objetivo destas regras críticas de sintaxe, runtime, arquitetura e uso de módulos Data7 — preservando quaisquer seções próprias do projeto e blocos delimitados como `<!-- data7:system-library:start -->`.",
  "- Isso garante que qualquer agente (independentemente da ferramenta ou após compactação/renovação de contexto) considere as restrições Data7 automaticamente antes de gerar ou editar código.",
].join("\n");

export const MCP_MODULES_GUIDANCE = [
  "## Módulos de dependência (`data7_modules/`) e catálogo instalável",
  "",
  "- Sempre busque por módulos já instalados do projeto na pasta `data7_modules/` (ex.: `data7_modules/<modulo>/`).",
  "- **Descoberta de módulos externos (locais e online)**: antes de reimplementar utilitários ou capacidades extras do zero, consulte os módulos compartilhados disponíveis para instalação via recurso `data7://modules/catalog` (e `data7://modules/<nome>/readme`) ou pela tool `data7_list_modules` (suporta busca por palavra-chave no nome/`README.md`, origem `local`/`online` e filtro `onlyNotInstalled`). Analise os contratos `README.md` retornados para verificar se algum módulo atende à necessidade.",
  "- **Instalação pelo agente via MCP**: caso encontre módulos úteis ainda não instalados no projeto, você pode instalá-los diretamente com a tool `data7_install_modules` (informando `modules` e, se necessário, `workspacePath`), que atualiza `data7.json#dependencies`, sincroniza `data7_modules/` e reindexa os novos tipos para `data7_lint_bas`.",
  "- Antes de abrir arquivos `.bas` de um módulo, leia o arquivo `README.md` (ou `readme.md`) na raiz de `data7_modules/<modulo>/`: ele é o contrato e resumo do módulo para agentes de IA.",
  "- **NUNCA edite** arquivos dentro da pasta `data7_modules/`: esses módulos são projetos isolados publicados separadamente, e qualquer alteração feita em `data7_modules/` é **descartada no próximo build** ou sincronização de dependências.",
  "- **Mantenha o `README.md` do projeto sempre sincronizado**: sempre que atualizar contratos, implementar novos recursos ou remover recursos/APIs públicas no projeto atual, atualize também o arquivo `README.md` da raiz (em inglês) para refletir exatamente a implementação real.",
].join("\n");

export const MCP_LANGUAGE_SCOPE_GUIDANCE = [
  "## Regras críticas de identificadores, palavras reservadas, escopo e idioma",
  "",
  "- **Todo código em inglês; apenas textos finais de tela em português**: escreva sempre todos os identificadores (namespaces, classes, enums, propriedades, métodos, parâmetros, variáveis), comentários técnicos e documentação (`README.md` de módulos) em **inglês**. Mantenha em **português** apenas os textos finais exibidos em tela ao usuário (títulos de formulários, labels, botões, mensagens de alerta/diálogo).",
  '- **Linguagem case-insensitive (não colidir com tipos, funções, Enuns ou namespaces)**: `field`, `Field` e `FIELD` são o mesmo identificador. **Nunca** declare variável, parâmetro ou campo com o mesmo nome de qualquer tipo (`Dim field As Field` é proibido), função (`contentRange` colide com `ContentRange()` → AV), `Enun` ou factory (`Dim store` colide com `TCertStoreName`/`Store` → `Free` no singleton e AV em `00000000`) ou `Namespace` (`Dim drive` colide com `GoogleDriveScopes.Drive()` / `google_drive` → "Identificador redeclarado").',
  "- **Nomes reservados proibidos em métodos/campos**: não nomeie métodos ou campos como `Create` (use `Add`), `Get` (use `Gett`, `Fetch` ou `Read`) ou `Type` (use `TypeName` ou `Kind`).",
  "- **Blocos `If`, `For`, `While`, `Select` e `Try` NÃO fecham escopo**: todos compartilham o escopo do pai (método `Sub`/`Function`, classe ou namespace). Declarar `Dim x` em dois blocos `If` ou dois loops `For` do mesmo método gera erro de variável redeclarada. Declare uma única vez no método ou use nomes distintos.",
].join("\n");

export const MCP_RUNTIME_PITFALLS_GUIDANCE = [
  "## Regras críticas de runtime Data7 (Enun, Declare, Variant/COM, Int64, strings e ownership)",
  "",
  "- **Enuns (`TEnum`) vivem em cache singleton — NUNCA dê `Free()`**: não libere instâncias/campos de `Enun`. Em `Dispose`, apenas atribua `Null` (ex.: `me.ApiVersion = Null`); nunca chame `.Free()` no campo.",
  '- **`Declare Function` (Win32) só no `Namespace`**: declarações `Private Declare Function ...` / `Public Declare ...` pertencem exclusivamente ao nível de `Namespace`, **nunca** dentro de `Class` (sintoma: `Esperado um Identificador, mas foi encontrado "Declare"`).',
  "- **`Variant`, COM e chamada de método em literal**:",
  "  - `Variant` **não usa `Assigned(...)`**: verifique com `IsEmpty(v)` / `Not IsEmpty(v)` (evita `Tipos incompativeis`) e solte atribuindo `v = Unassigned`.",
  "  - **Getter COM sem argumento não leva `()`**: use `textStream.Read`, **não** `textStream.Read()`.",
  '  - **Não chame método diretamente em literal**: `"0".ToInt64()` não compila. Atribua a uma variável primeiro (`Dim zeroText As String = "0"`, depois `zeroText.ToInt64()`).',
  "- **`Int64` vs `Long`/`Integer` (32 bits)**:",
  "  - `Long` no Data7 é **32 bits**. Nunca atribua `Integer`/`Long` em `Int64`.",
  "  - `CStr(...)` e `TTObjectPrinter.Prop(...)` passam por `Integer` (overflow em números grandes); prefira `pValue.ToString()` e `PropStr`.",
  "  - `StrToInt64Def(...)` devolve `Long` 32-bit (ex.: `5 TB` vira `0`); use `raw.ToInt64()` sobre variável `String`.",
  "- **Overloads e concatenação de strings (`&` vs `+`)**:",
  '  - Evite overloads onde `Integer` precede `String` (ex.: `HttpHeaders.Define` escolhe `Integer` para `"bytes 0-11/12"` → AV); monte a linha em uma variável `String` nomeada e use a sobrecarga segura (`headers.Load(rangeLine)`).',
  '  - Concatenar string com `+` em temporário (`"Content-Range:" + contentRange`) gera **AV no RTL**; use sempre `&` com variáveis locais.',
  "- **Ownership / `Free()` em fachadas**: nunca chame `.Free()` em um objeto cuja posse foi assumida por outro (`pOwnsStore = True`, ex.: `GoogleAuthService.Load(cfg, store)` — após `auth.Free()`, **não** chame `store.Free()`; double-free causa `Invalid pointer operation` em `MyBase.Free()`).",
].join("\n");

export const MCP_ARCHITECTURE_GUIDANCE = [
  "## Arquitetura granular, namespaces únicos e estrutura de pastas",
  "",
  "- **Um `Namespace` exclusivo por arquivo `.bas` (NUNCA repetir namespace)**: **nunca** crie mais de um arquivo `.bas` declarando o mesmo nome de `Namespace` (ex.: é **proibido** criar `arquivo1.bas` e `arquivo2.bas` declarando ambos `Namespace mod_meu_modulo`). Cada arquivo `.bas` deve ter nome exclusivo e seu próprio `Namespace` único correspondente ao arquivo (ex.: `mod_billing_invoice.bas` → `Namespace mod_billing_invoice`).",
  "- **Design granular, SOLID/DRY e OO moderna**: **evite** colocar várias classes, tipos, enums, delegates ou centenas/milhares de linhas dentro de um único arquivo/namespace. Isole cada conceito/categoria em seu próprio arquivo e `Namespace`, construindo unidades pequenas com poucas responsabilidades que são orquestradas por quem as consome. Aplique orientação a objetos, **SOLID / DRY**, **injeção de dependências**, **generics** (`<T>`), herança e **sobrescritas** (`Overridable` / `Overrides`).",
  "- **Estrutura padrão de pastas (`src/`)**: organize sempre o projeto com `src/` contendo subpastas por conceito/categoria (ex.: `domain/`, `services/`, `validators/`, `repositories/`, `forms/`), além de `tests/` e `principal.bas`:",
  "  - `src/<categoria>/...` — subpastas e unidades isoladas por conceito/responsabilidade",
  "  - `src/tests/` — testes unitários e de integração",
  "  - `src/principal.bas` — orquestrador / ponto de entrada",
].join("\n");

export const MCP_SERVER_INSTRUCTIONS = [
  "Servidor MCP oficial da linguagem Data7 Basic.",
  "",
  MCP_AGENTS_MD_PERSISTENCE_GUIDANCE,
  "",
  MCP_MODULES_GUIDANCE,
  "",
  MCP_LANGUAGE_SCOPE_GUIDANCE,
  "",
  MCP_RUNTIME_PITFALLS_GUIDANCE,
  "",
  MCP_ARCHITECTURE_GUIDANCE,
  "",
  "- Consulte `data7://idioms` antes de gerar código novo.",
  "- **Validação (`data7_lint_project` / `data7_lint_bas`) e execução F5 (`data7_run_project`)**: use `data7_lint_project` sem precisar passar conteúdo dos arquivos `.bas` — omita `files` para validar o projeto inteiro direto do disco (considerando `src/` e `data7_modules/`) ou informe apenas os caminhos reais alterados em `files` (`['src/arquivo.bas']`). Use `data7_run_project` para rodar o fluxo completo do F5 (lint + `.7Proj` de execução + `Executor.exe`) e obter `stdout`, erros de compilação do Data7 e logs do `mod_logger`.",
].join("\n");
