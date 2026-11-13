/**
 * Startup instructions returned in the MCP `initialize` handshake
 * (`ServerOptions.instructions`) and mirrored in `data7://idioms` /
 * `data7://meta/snapshot` so every AI agent receives them immediately.
 */
export const MCP_MODULES_GUIDANCE = [
  "## Módulos de dependência (`data7_modules/`)",
  "",
  "- Sempre busque por módulos instalados do projeto na pasta `data7_modules/` (ex.: `data7_modules/<modulo>/`).",
  "- Antes de abrir arquivos `.bas` de um módulo, leia o arquivo `README.md` (ou `readme.md`) na raiz de `data7_modules/<modulo>/`: ele é o contrato e resumo do módulo para agentes de IA.",
  "- **NUNCA edite** arquivos dentro da pasta `data7_modules/`: esses módulos são projetos isolados publicados separadamente, e qualquer alteração feita em `data7_modules/` é **descartada no próximo build** ou sincronização de dependências.",
  "- **Mantenha o `README.md` do projeto sempre sincronizado**: sempre que atualizar contratos, implementar novos recursos ou remover recursos/APIs públicas no projeto atual, atualize também o arquivo `README.md` da raiz (em inglês) para refletir exatamente a implementação real.",
].join("\n");

export const MCP_LANGUAGE_SCOPE_GUIDANCE = [
  "## Regras críticas de identificadores, escopo e idioma",
  "",
  "- **Todo código em inglês; apenas textos finais de tela em português**: escreva sempre todos os identificadores (namespaces, classes, enums, propriedades, métodos, parâmetros, variáveis), comentários técnicos e documentação (`README.md` de módulos) em **inglês**. Mantenha em **português** apenas os textos finais exibidos em tela ao usuário (títulos de formulários, labels, botões, mensagens de alerta/diálogo).",
  "- **Linguagem case-insensitive (não colidir variável com tipo)**: `field`, `Field` e `FIELD` são o mesmo identificador. **Nunca** declare variável, parâmetro ou campo com o mesmo nome de um tipo visível no escopo (declarado no arquivo, em namespaces importados via `Imports` ou na System Library). Exemplo **proibido**: `Dim field As Field = New Field()`. Use outro nome: `Dim itemField As Field = New Field()`.",
  "- **Blocos `If` e `For` NÃO fecham escopo**: `If ... End If`, `For ... Next`, `For Each ... Next`, `While ... End While`, `Select ... End Select` e `Try ... End Try` compartilham o escopo do pai (método `Sub`/`Function`, classe ou namespace). Declarar `Dim x` em dois blocos `If`/`Else` ou em dois loops `For` do mesmo método gera erro de variável redeclarada. Declare uma vez antes dos blocos ou use nomes distintos.",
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
  MCP_MODULES_GUIDANCE,
  "",
  MCP_LANGUAGE_SCOPE_GUIDANCE,
  "",
  MCP_ARCHITECTURE_GUIDANCE,
  "",
  "- Consulte `data7://idioms` antes de gerar código novo e valide arquivos `.bas` com `data7_lint_bas` / `data7_lint_project`.",
].join("\n");
