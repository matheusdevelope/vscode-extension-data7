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
].join("\n");

export const MCP_SERVER_INSTRUCTIONS = [
  "Servidor MCP oficial da linguagem Data7 Basic.",
  "",
  MCP_MODULES_GUIDANCE,
  "",
  "- Consulte `data7://idioms` antes de gerar código novo e valide arquivos `.bas` com `data7_lint_bas` / `data7_lint_project`.",
].join("\n");
