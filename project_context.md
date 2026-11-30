# Contexto e Arquitetura do Projeto: vscode-extension-data7

O monomorfizador de generics deve tratar cadeias fluentes de forma geral: qualquer metodo generico que retorne outra classe generica concreta deve enfileirar a classe retornada para que os metodos genericos dela tambem sejam materializados. Metodo generico em classe nao generica (`Shared Function Find<T>` em `Cache`) tambem materializa: chamada no nome da classe (`Cache.Find<Forms.Form>`, ou no tipo derivado `TTestPedido.Exists<TTestPedido>`) vira overload concreto na classe que declara o metodo, inclusive quando o uso esta em outro arquivo. O flat name do metodo guarda o namespace do argumento (`Find<Forms.Form>` → `Find_Forms_Form`, `Find<MeusForms.Form>` → `Find_MeusForms_Form`) para nao colidir tipos homonimos. `Find<TSample>` (sem namespace) continua `Find_TSample`. Monomorfos de classe (`TTList_Product`) seguem omitindo qualificador unico. O cast `T(obj, )` mantem a virgula final. Essa regra nao e exclusiva de `TTList`, e usos com type parameters ainda abertos (`T`, `TOut`, `TAcc`) nao podem gerar instancias concretas, inclusive quando aparecem em comentarios/strings, linhas opacas ou simbolos sinteticos do indexador.

Membros `Private` permanecem restritos a classe declarante, mesmo quando o compilador legado aceita acessos externos por erro. `private-member-access` deve destacar o token exato do membro acessado, inclusive em cadeias longas, e o autocomplete so deve listar membros privados dentro da classe que os declara. `redundant-terminal-exit` cobre `Exit Sub`/`Exit Function`/`Exit Property` e `Return` vazio no fim efetivo de uma rotina ou bloco terminal, oferecendo remocao sem reutilizar `missing-return-value`.

- O linter de `return-unrecommended` ignora blocos de propriedade (`Property Get`), visto que o compilador nativo do Data7 não suporta a palavra-chave `Exit Property` e exige o uso de `Return` para retorno de propriedades. Consequentemente, nenhum diagnóstico de aviso de `Return` é emitido em propriedades e nenhum QuickFix correspondente é oferecido. Em `Shared Function` dentro de `Try`/`Catch`, `Return` também é permitido (não emite `return-unrecommended`) porque o compilador nativo tem um bug ao atribuir o retorno ao nome da função nesse contexto.

O provider de Code Actions deve recuperar diagnosticos da colecao `vscode.languages.getDiagnostics(document.uri)` quando o VS Code chamar `provideCodeActions` com `context.diagnostics` vazio, filtrando pelo range solicitado. Isso garante Quick Fixes a partir do painel Problems e de chamadas de range. `shared-return-global-function` possui Quick Fix especifico para introduzir uma temporaria, atribuir nela a chamada global e retornar a partir dessa variavel em `Shared Function`.

Imports desconhecidos devem passar pela validacao de modulos e emitir `module-not-found`/`module-not-declared`. O warning `unused-import` so deve ser emitido para namespaces ou classes resolvidos pelo `WorkspaceSymbolIndexer` ou pela System Library, evitando tratar modulo ausente como import nao utilizado. Adicionalmente, o linter detecta e acusa erros de referências circulares entre namespaces (`circular-import`), impedindo que um namespace importe a si mesmo ou forme ciclos com outros namespaces importados, embora o acesso qualificado a membros desses namespaces sem import explícito continue sendo válido para evitar referências circulares.

`D7AstContext.getMemberAccessContext()` deve filtrar candidatos pelo range da expressao antes de escolher o membro pelo nome. Linhas densas como `a.Target & b.Target.ToString()` nao podem resolver Definition/Completion do primeiro `Target` usando o receiver da segunda cadeia.

`TypeResolver.findInnermostClassSymbol()` e a selecao canonica de classe ativa para `Me`/`MyBase`. Ela deve ignorar classes sinteticas de generics e, quando houver ranges sobrepostos no indexador, escolher a declaracao textual mais interna para preservar campos homonimos como `BaseEnum._value` e `TEnum._value`. Quando houver classes com o mesmo nome em arquivos diferentes, como uma copia em `data7_modules/` e outra em `src/`, a resolucao contextual deve usar a identidade do `SymbolInfo` ativo e o `fileUri`, nao apenas o nome simples da classe. Quando uma classe herda um template instanciado (`Inherits TTList<TTesteItem>`), o walker de membros substitui o parametro genérico nos metodos herdados (`Take`/`Last` retornam `TTesteItem`, nao o `T` aberto do template) — mesmo preferindo o template aberto em vez do monomorfo sintetico.

Toda `Class` deve declarar pelo menos um construtor `Sub New`; `Structure` continua isenta. O diagnostico `missing-mybase-new` cobre dois casos: ausencia total de construtor (`action: "create-constructor"`) e construtor sem chamada a `MyBase.New()` (`action: "insert-mybase-new"`). O Quick Fix correspondente deve criar `Sub New()` sem parametros com `MyBase.New()` no **topo** da classe (logo apos a linha `Class`) ou inserir a chamada no construtor existente. `missing-mybase-free` continua inserindo `Sub Free()` antes do `End Class`.

Os diagnosticos estruturais de ciclo de vida (`missing-mybase-new` e `missing-mybase-free`) se aplicam somente a `Class`. `Structure` e estatica implicitamente no Data7 Basic e nao deve receber exigencia de construtor, destrutor, `MyBase.New()` ou `MyBase.Free()`.

No escopo local, variaveis declaradas por `Catch` pertencem ao bloco de captura e podem repetir nomes como `ex` em outros `Try/Catch` do mesmo metodo. O analisador de fluxo tambem aceita o padrao legado `Exit Sub` dentro de `Function` como saida antecipada com retorno padrao, sem emitir `missing-return-value`. `chained-global-function-assignment` deve ser emitido apenas quando o RHS da atribuicao e diretamente uma cadeia iniciada por funcao global; quando essa cadeia aparece como operando de expressao composta, como `DateTime() - DateTime().EncodeTime(...)`, nao ha diagnostico.

A execucao de projeto via F5 deve usar `data7.json#opcoes` como fonte de verdade para `identificacaoBancoDados`, `codEmpresa`, `codFilial` e `nomeUsuario`. Antes de executar, o servico reutiliza a validacao de conexao do projeto; se o ID ja e valido no `data7.json`, nenhum prompt adicional deve aparecer. A configuracao global `data7.databaseConnectionId` existe apenas como fallback para execucao direta de um `.7Proj` sem contexto de projeto decomposto.

Antes de iniciar o Executor no F5, a extensão reexecuta o pipeline de diagnosticos do projeto ativo **sem descartar** o cache quente do editor (AST/semântico). A execução é cancelada se houver qualquer erro de parser/linter restante. Avisos e hints `unused-code` nao bloqueiam. Quando a execução for cancelada, os diagnosticos publicados devem permanecer navegaveis e o painel Problems deve ser aberto automaticamente. Chamadas qualificadas contra namespaces ou tipos conhecidos tambem fazem parte dessa validação: `Namespace.Metodo()` deve emitir `unknown-member` quando o metodo nao estiver declarado no container, como em `console.clear()` quando o namespace `console` nao possui `clear`. O empacotamento aborta se o transpiler emitir Basic nativo que o parser sem plugins nao aceita; nao relinta semanticamente a saida materializada.

Logs produzidos por execucoes do projeto pertencem ao canal dedicado `Data7 Logs`, separado do logger interno `Data7` da extensao. Esse canal nao deve ser limpo nem descartado automaticamente entre execucoes; apenas o usuario deve limpar seu conteudo.

Para melhorar o desempenho da IDE e do linter, a extensão implementa:

1. Um cache global de membros resolvidos por tipo (`allMembersForTypeCache` no `WorkspaceSymbolIndexer`) que acelera em $O(1)$ a análise de expressões e atribuições no linter.
2. Uma comparação inteligente de alteração de namespaces (`updateFileContentFromParsed` no indexador) para quebrar o loop infinito de re-entrada do linter, invalidando o cache de dependentes apenas se os namespaces de fato mudarem.
3. Um grafo reverso de dependências (`WorkspaceDependencyGraph`) que mapeia namespace → arquivo declarador e namespace → importadores, permitindo hot-reload: ao editar o arquivo A, apenas A e os arquivos que importam seus namespaces são re-lintados.
4. Debounce por documento (250 ms) no `DiagnosticService` para `onDidChangeTextDocument`, com contador de geração que descarta execuções obsoletas; `onDidSave` dispara refresh imediato com propagação a dependentes do grafo de `Imports` (`Principal.bas` espalha para todos os `.bas`); `fixActiveFile` força também a reavaliação de arquivos que ainda têm Problems. O overlay `unused-code` (reachability de projeto) é debounceado em 1500 ms. O comando **Rodar Linter no Projeto** limpa Problems e invalida caches de check antes de republicar (sem reparse síncrono prévio de todo o projeto). O F5 (`lintWorkspaceForRun`) **não** faz esse flush.
5. A exclusão da pasta gerenciada `data7_modules/` do FileSystemWatcher do VS Code para evitar auto-invalidações concorrentes.
6. Um cache compartilhado de parse em `LanguageProcessor.getOrParse`, usado por diagnostics, hover, completion, definition, references, rename, semantic tokens e quick fixes. Providers nao devem reparsear texto por conta propria quando esse cache atende ao caso; escritas feitas por correcoes devem chamar `LanguageProcessor.invalidate(uri)` para forcar uma leitura consistente na proxima interacao. Leitura UTF-8 do AnalysisHost e o lexer descartam o BOM (`U+FEFF`) no início do `.bas`: `fs.readFileSync(..., "utf-8")` o preserva e `document.getText()` do VS Code não — sem isso o lint de workspace trata `Imports` como identificador (`unknown-symbol`) e o parser emite `expected-token`, erros que somem ao abrir o arquivo.
7. `SemanticLintCache` reutiliza o resultado completo de `runAdvancedDiagnostics` quando o conteudo do arquivo e as revisoes dos namespaces importados nao mudaram; o indexador ignora `updateFileContentFromParsed` quando o hash do conteudo e identico e invalida caches de membros apenas para tipos declarados no arquivo alterado.
8. `DeclarationLintCache` armazena diagnosticos por corpo de metodo/propriedade (hash do corpo + fingerprint de dependencias cross-file via `buildLintDependencyFingerprint`). O `DiagnosticsASTWalker` reutiliza entradas em cache hit e pula rules e walk da subarvore; invalidacao acompanha `SemanticLintCache` e dependentes do grafo de imports.
9. **Cold-path:** `LintUnitIndex` (prepasse unico para imports/unused/arrays), `LocalScopeIndex` (escopos locais por linha sem re-walk do AST), `FileLineContextIndex` (metodo/classe/propriedade por linha), cache de tipo de identificador por linha+nome, e `hasVariableInScope` para checagens de presenca sem substituicao generica redundante.
10. Caches de membros no `TypeResolver`/`WorkspaceSymbolIndexer` (`findClassSymbolCache`, `ownMembersForClassCache`, `inheritedMembersForClassCache`, `allMembersForTypeCache`) e filtro de `supportedNodeKinds` nas rules reduzem trabalho repetido no cold path do walker. O passe de generics do linter reusa a `CompilationUnit` já parseada.
11. `LintPipelineProfiler` para medir estágios do pipeline (parse, index-update, module-refs, advanced-lint, cache semântico, TypeResolver, publish, dependent-propagation). Habilitar com `DATA7_LINT_PROFILE=1` na extensão ou rodar `npm run lint:benchmark -w @data7/core` apontando `DATA7_BENCHMARK_WORKSPACE` para um projeto real (85 arquivos em `Modules/demo`: cold ~34s sequencial / ~32s lotes async / ~13s worker threads (8 cores) / ~109ms warm). `BuildPipelineProfiler` cobre o empacotamento (`npm run build:benchmark -w @data7/core`). O prune usa índices por chave/namespace/classe, fila O(1) e `ReachabilityResultCache` (live-set + índice) para o hot build não refazer `computeLiveSet`.
12. `lint-type-resolution-cache` consolida caches de MemberAccess, retorno de invocação, callables não qualificados e índices de escopo por `CompilationUnit`, invalidados em `LanguageProcessor.invalidate`, updates do indexador e dependentes do grafo. `lint-workspace-runner` + `lint-worker-pool` permitem varredura cold multi-core via snapshot (`exportLintSnapshot`); `resolveLintBatchConcurrency` ajusta lotes na extensão (`DATA7_LINT_CONCURRENCY`). O comando **Rodar Linter no Projeto** e `lintWorkspaceOnStartup` usam worker threads para arquivos fechados quando `DATA7_LINT_USE_WORKERS` ≠ `0`.
13. **Orquestração live:** lint debounced aguarda `markWorkspaceIndexReady()`; save dispara lint imediato com propagação coalescida a dependentes (lotes paralelos, sem re-disparo por arquivo na varredura completa); `fixActiveEditor`/`autoFixOnSave` suprimem refresh duplicado; fechar aba preserva diagnósticos de workspace lint; FSW não reindexa `.bas` com buffer sujo. Apenas URIs físicas `file:` (`isWorkspaceFileUri`) podem entrar no `WorkspaceSymbolIndexer` e no `AnalysisCache` (módulos virtuais `system://` são semeados apenas internamente): documentos virtuais de diff (`git:`, `gitlens:`, `data7-preview:`, `untitled:`) recebem snapshots locais no `AnalysisProgram`/`D7AstContext` para providers sem nunca poluir o índice global nem disparar falsos `duplicate-declaration`.

O pacote VSIX deve ser montado a partir de `packages/data7-vscode` como artefato fechado: o prepublish compila `@data7/core`, empacota `src/extension.ts` em `out/extension.js` com `esbuild`, gera `out/lint-worker.js` (worker thread do lint paralelo de workspace) e copia para staging apenas `docs/`, `core_modules/`, `out/lint-worker.js`, `out/mcp/server.bundled.js`, README, CHANGELOG e LICENSE. O comando de pacote usa `vsce package --no-dependencies` para evitar que symlinks/junctions de workspaces (`node_modules/@data7/*`) façam o VSIX incluir o monorepo inteiro ou artefatos antigos.

`Forms.Grid` usa indices **0-based** em `Cells` / `Col` / `Row` / `ColWidth` / `HideColumn` (nao 1-based). `ColCount` conta so colunas nao ocultas (`AllColCount` inclui ocultas; `VisibleColCount` e a viewport). `PermiteMarcarExclusao` cria uma coluna oculta extra no fim e deve ser a ultima operacao de estrutura. Delegates nativos: `TCanEditCellEvent` e `(Sender, ARow, ACol, ByRef CanEdit)` (linha, depois coluna); `TDblClickCellEvent` e `(pSender, pRow, pCol)` (linha, depois coluna); `TCellValidateEvent` tem `ByRef AValue` e `ByRef AValid`. `Forms.GridConfigs` inclui as flags booleanas legadas usadas para configurar linhas, sizing/moving, selecao e cliques de cabecalho do Grid. `Collections.TStrings` expoe `Item(Integer) As String` como indexed-property default, entao `TStringList` e descendentes aceitam acesso direto `lista[i]` e a forma com parenteses `lista(i)` no linter. Campos de instancia cujo nome coincide com um tipo da System Library (ex.: `Dim grid As Grid`) tem prioridade sobre o acesso estatico ao tipo. Identificadores que nomeiam um namespace (ex.: `migracoes.migrar`) nao sao sombreado por campos privados homonimos em outros modulos e nao emitem `missing-import` do container do campo; MemberAccess a tipos aninhados preserva o container qualificado (`pesquisaPadrao.Pesquisa` vs `modeloPesquisa.Pesquisa`). `StringList`/`TStringList`/`TStrings` sao tratados como familia compativel em APIs como `IO.File.GetFiles` e `Net.TFTP.List`. Casts `Tipo(expr)` usam lookup de classe (nao qualquer simbolo homonimo). A keyword `Global` e permitida como nome de Property.

O parser/linter aceita propriedades indexadas com multiplos argumentos em colchetes, como `Grid.Cells[0, 1]`. Essa forma e resolvida pela aridade e tipos da propriedade indexada, equivalente ao acesso com parenteses, e nao deve emitir erro sintatico ou `unknown-member`. Argumentos complexos tambem sao aceitos, como `Grid.Cells[1, (Grid.Row + 1_)]`; nesse caso, se `_` foi usado como marcador de continuacao sem uma quebra de linha efetiva, o linter emite `line-continuation-without-break` e o Quick Fix remove apenas o marcador. Metodos e funcoes nao aceitam colchetes; alem de properties indexadas, apenas arrays e matrizes nativas podem usar `[]`.

O resolvedor de tipos considera variaveis declaradas no escopo superior como globais de projeto, com prioridade para `Principal.bas`; isso cobre usos legados como `_usuario.CodEmpresa` e `_modeloOperacaoConciliacao.CodCadastroOperadora` em outros arquivos. A escolha de overloads usa aridade e compatibilidade dos tipos dos argumentos, evitando selecionar o primeiro overload por quantidade de parametros quando os tipos diferem. O cache de resolucao de chamadas nao qualificadas inclui a posicao da chamada no arquivo e os tipos dos argumentos quando disponiveis, para que multiplas invocacoes do mesmo nome na mesma linha (ex.: `EnumToInt(TFileMode.Open()), EnumToInt(TFileAccess.Read())`) nao compartilhem o overload errado. Tipos primitivos correlacionados (`Char`/`String`, `Integer`/`Long`, etc.) sao aceitos como compativeis pelo linter; enums distintos que herdam de `TEnum` nao sao intercambiaveis.

Chamadas sem receiver sao resolvidas por escopo antes de cair em simbolos globais: classe ativa, arquivo atual, **mesmo Namespace em outros arquivos do projeto** (sem exigir `Imports`), namespaces importados, System Library e, por ultimo, simbolos sem container. Isso evita falsos `unknown-symbol`/`sub-used-as-function` quando uma `Sub`/`Function` vive em outro `.bas` do mesmo Namespace parcial, e evita falsos `sub-used-as-function` quando uma `Function` importada tem o mesmo nome de uma `Sub` em outro modulo. Acessos por receiver (`obj.Membro`) devem resolver membros a partir do simbolo concreto do tipo de `obj` no arquivo/escopo ativo; hover, autocomplete e linter nao devem usar um simbolo global homonimo de outro tipo como fallback quando o membro nao existe no receiver. A indexacao de expressoes `Variant` e `String` e permitida pelo linter para refletir o comportamento aceito pelo compilador Data7. `Net`, `TFTP`, `ftBinary` e `ftASCII` pertencem a System Library e nao devem promover `module-not-found`. Se uma variavel e tipada com um tipo inexistente ou inacessivel, o acesso a seus membros tambem deve gerar `unknown-member`, alem do `unknown-type` na declaracao. A excecao explicita e a diretiva de comentario `' data7:external-type <Tipo>`: em escopo de linha, bloco (`scope=block`) ou arquivo (`scope=file`), ela aceita tipos nativos/externos que nao estao indexados e trata variaveis declaradas com esses tipos como `Variant` para membro, hover e definicao.

Em listas de argumentos multiline, linhas compostas apenas por comentario sao trivia e nao podem ser tratadas como expressao pelo parser, linter ou formatter. Parametros e variaveis tipados como delegates sao callables: `pRegra(...)` deve validar aridade/tipos contra o delegate e retornar o tipo declarado pelo delegate, inclusive quando a chamada aparece dentro de classes genericas e cadeias fluentes como `ConectorDeAPI<T>.Parse<TOut>(...).Construir()`. Declaracoes locais dentro de lambdas de nivel de arquivo nao alimentam analise de uso da rotina externa. Se uma chamada sem receiver existir apenas em namespace nao importado, o linter deve emitir `missing-import`; o fallback global nao pode aceitar implicitamente funcoes declaradas em outro modulo.

> **Contrato vigente de modularização:** consulte [`docs/sugar-architecture.md`](./docs/sugar-architecture.md) e [`AGENTS.md`](./AGENTS.md). O transpiler é apenas fachada/orquestração; cada sugar deve ser isolado em `src/project/sugars/plugins/<id>/`, com parser, transformação, diagnósticos, tipos e utilitários próprios. `SugarEngine` é a única autoridade de ativação, e sintaxe de sugar desabilitado deve ser preservada sem perda.

Este documento consolida o contexto de negócio, regras conceituais, objetivos, arquitetura de software e definições técnicas da extensão VS Code para a linguagem/plataforma do ERP Data7. Ele serve como a **única fonte de verdade conceitual e arquitetural** da extensão para guiar desenvolvimentos futuros.

> **Especificação da linguagem-alvo**: a referência sistemática do Data7 Basic — sintaxe, tipos, classes, generics, açúcares, limitações, diagnostic codes — vive em [`docs/linguagem-basic/`](./docs/linguagem-basic/README.md). Esse documento (`project_context.md`) cobre arquitetura **da extensão**; aquela pasta cobre a linguagem para a qual transpilamos.

---

Os Quick Fixes de `return-unrecommended` usam a linha atual do documento: um `Return` fora de condicional vira apenas atribuicao ao alvo do metodo/propriedade, enquanto retornos em condicionais tambem recebem o `Exit` correspondente. Em `Return` multilinha com continuacao (`+_`), o fix substitui o span inteiro da expressao (nao so a primeira linha) e reaproveita o texto-fonte original — preservando `()`/`CHAR(13)` e evitando linhas orfas de continuacao. Dentro de `Catch`, Function/Property preservam `Return`; quando o retorno por atribuicao e usado ali, `return-assignment-in-catch` emite warning e oferece troca para `Return`. Em `Shared Function`, atribuição ao nome da função em qualquer ramo de `Try`/`Catch` emite `shared-return-assignment-in-try` (bug do compilador nativo) e oferece `Return <expr>` ou temporária + atribuição depois do `End Try`. O Quick Fix de `missing-mybase-free` insere `MyBase.Free()` imediatamente antes de `End Sub`, preservando todas as liberacoes de recursos anteriores. O Quick Fix de `missing-then` insere a palavra-chave no fim da expressão, antes dos espaços de alinhamento e do comentário inline, e deduplica diagnósticos equivalentes durante correções em massa.

Quick Fixes especificos devem ser listados antes das supressoes. Supressoes geradas pela extensao usam comentario proprio na linha anterior (`' data7:disable-next-line <code>`) para manter o codigo original intacto e marcar a linha exata do diagnostico; a sintaxe antiga `disable-line` continua aceita pelo parser de supressao para compatibilidade. `unreachable-declaration` deve emitir um diagnostico por bloco estaticamente inalcançavel e oferecer correcao para comentar o bloco inteiro. Para `finally-block-unsupported`, blocos `Finally` vazios sao removidos diretamente; blocos com conteudo continuam usando o fluxo de encapsular `Catch` com `If Assigned`.

Os diagnosticos de linguagem do demo `teste_arrays` cobrem recuperacao local de member access incompleto (`incomplete-member-access`), fechamento ausente de bloco (`unterminated-block`), regras endurecidas da linguagem nativa (`typed-const-unsupported`, `invalid-shared-member`, `redundant-public-modifier`, `loose-value-statement`, `invalid-declaration`, `incomplete-property-body`) e supersets de heranca usados somente pela extensao (`abstract-instantiation`, `sealed-inheritance`, `mustoverride-not-implemented`, `invalid-class-modifier-combination`). Member access terminado em `.` sem continuacao explicita `_` deve gerar erro local e nao consumir comentario/proxima linha; `unknown-member` com membro vazio nao deve ser emitido. `Overrides` deve vir em declaracao completa (`Sub`, `Function` ou `Property`) e apontar para membro herdado `Overridable` ou `MustOverride`; caso contrario, o linter emite `invalid-declaration`. Quick fixes de `redundant-public-modifier` e `unused-code` sao unitarios e explicitos; `unused-declaration` nao entra em autofix em massa/save/build. Campos `Private Shared` permanecem aceitos para estado estatico interno, especialmente no padrao `TEnum`; `Shared` publico/default em campo e `Shared` em propriedade/delegate/classe/estrutura sao erro. Campos tipados como delegate entram na resolucao como callables: chamadas `OnExecute(...)` validam a assinatura do delegate, atribuicoes de lambda ao campo exigem parametros exatos e hover/completion/semantic tokens mostram a assinatura callable. Completion, hover, definition, semantic tokens, references e rename devem ignorar invocacoes iniciadas dentro de comentarios ou strings por meio do helper compartilhado `isPositionInCommentOrString`.

Os recursos opcionais da extensão são agrupados em `data7.features`: `language.generics` e `language.sugars` controlam as extensões de linguagem; `diagnostics.enabled` controla o linter e `diagnostics.lintWorkspaceOnStartup` controla somente a varredura inicial (os comandos manuais permanecem disponíveis quando o linter está ativo); `workspace` controla detecção de `.7proj` e instalação automática do MCP; `save` controla auto-fix e auto-format; `build.autoFixBeforeBuild` habilita opcionalmente o auto-fix incremental antes de build, execução e abertura no Developer Studio; `preview.enabled` controla a prévia transpilada. O auto-fix pré-build fica desligado por padrão para preservar a responsividade de projetos grandes; o comando explícito de correção continua percorrendo o workspace inteiro. Desativar generics impede monomorfização, diagnósticos e símbolos sintéticos, mas a sintaxe continua sendo parseada para preservar o código durante a serialização.

O parser estrutural preserva arrays nativos de tamanho fixo do PaxCompiler/Data7 Basic em declarações de campo e variáveis locais, como `Private _containers(10) As Container` e `Dim _matrix(10, 5) As Integer`. Essa sintaxe é tratada como recurso nativo da linguagem-alvo, separada do sugar de listas `[]`, e o serializer reemite as dimensões antes do `As`.

O sugar `array-list` materializa `Dim itens[] As T` e parâmetros `pItens[] As T` como `TTList_T` e expande operacoes funcionais sobre listas conhecidas (`map`, `filter`, `find`, `findIndex`, `some`, `every`, `reduce`, `forEach`) antes da serializacao. Indexacao em lista conhecida aceita tanto `lista[i]` quanto a forma VB `lista(i)` — ambas baixam para `GetItem`/`SetItem` (TTList nao expoe indexer padrao por parenteses); o mesmo vale para campos sugar no receptor (`obj.Lista(i)` → `obj.Lista.GetItem(i)`). Declaracao sem inicializador (`Dim x[] As T`, `Fields[] As T`) nao recebe `New` automatico. Atribuicoes `lista = []` / `lista = [a, b]` e `Dim x[] As T = []` a um destino TTList (Dim, campo, ou o nome da Function cujo retorno e `TTList<T>`/`TTList_*`) materializam `New TTList_T()` e `Push` por elemento. `Return []` no mesmo contexto vira `Return New TTList_T()`. O linter tipa `lista(i)` como o elemento `T`, nao como a lista. O transpile injeta `Imports mod_tlist` automaticamente quando o sugar materializa `TTList_*`. Lambdas usam somente sintaxe VB-like (`Function(...) expr`, `Function(...) ... End Function`, `Sub(...) ... End Sub`); a sintaxe legada `=>` nao e suportada. O parser aceita lambdas como argumentos de chamadas em linhas separadas, inclusive em invocacoes genericas como `Reduce<Double>(Function(...) ... End Function, 0.0)`, e aceita cadeias multiline entre chamadas somente com continuacao explicita `_` apos o ponto (`lista._`, `Filter(...)._`, `Map(...)._`). Em blocos `Function` lambda, `Return` e a forma de devolucao de valor e nao deve emitir `return-unrecommended`; retorno por atribuicao ao nome da rotina nao e suportado porque a lambda nao possui nome. O linter cruza a lambda com o delegate esperado e emite `lambda-signature-mismatch` quando kind, parametros ou retorno nao batem; ao atribuir uma lambda diretamente a um campo delegate, a quantidade de parametros deve ser exata. O corpo da lambda continua sendo validado normalmente, incluindo tipos de argumentos em chamadas como `handler.Execute(valor, indice)`, mas nao entra no fluxo de `dead-code` do metodo externo. Referencias de metodo passadas para parametros delegate tambem sao comparadas pela assinatura esperada, inclusive quando o tipo do parametro ja esta materializado como `TFindDel_Integer`, em vez de comparar o retorno do metodo diretamente com o tipo do delegate. O suporte geral a lambda e independente do `array-list`: lambdas que nao sao consumidas pelo loop inline sao materializadas como metodos gerados na classe atual ou na helper `__Data7LambdaHost`; o metodo gerado deve copiar a assinatura do delegate esperado, adicionando parametros omitidos na lambda fonte e substituindo genericos (`T`, `TOut`, `TAcc`) pelo tipo concreto do receiver/metodo materializado. Quando a lambda anota um parametro com tipo qualificado (`ns.Tipo`), essa grafia e preservada no helper gerado — mesmo que a assinatura do delegate monomorfizado traga so o nome simples — para o `.bas` materializado compilar sem `Imports` do namespace. Dentro de `Function` lambda materializada, cada `Return expr` deve ser convertido para `Dim __retN As <tipo> = expr`, atribuicao ao nome da funcao gerada e `Exit Function`; a restricao de usar `Return` continua valendo somente no fonte da lambda. Helpers de lambdas globais declaradas dentro de `Namespace` devem ser emitidos dentro do mesmo namespace para preservar acesso a variaveis de escopo de modulo; helpers globais fora de namespace tambem devem ser preservados quando o wrapper sintatico `Sub __syntheticMethod` for removido. Quando uma `Function` retorna `TTList_*`, `Return lista.map(...)` e `Return lista.filter(...)` sao baixados para uma variavel temporaria, loop `For` e `Return` dessa temporaria. `TTList.Map<TOut>` deve inferir `TOut` pelo retorno da lambda quando nao for explicito, enquanto `Reduce<TAcc>` tambem respeita argumentos genericos explicitos e aceita `extra As Variant` apos o valor inicial. Cadeias materializadas como `Filter(...).Map_*(...).Reduce_*` devem propagar o tipo da lista intermediaria para que a lambda do `Reduce` receba a assinatura completa do delegate, e `Every` deve negar comparacoes como `Not (<comparacao>)` para preservar a precedencia do compilador Data7. O monomorfizador deve materializar metodos genericos membros dentro do tipo concreto do receiver, por exemplo `TTList_Integer.Map_String` e `TTList_Integer.Reduce_Double`, inclusive quando a chamada esta em outro modulo e o template esta em `data7_modules`. Com `array-list` habilitado, o linter trata `TTList<T>` e `TTList_*` como tipos runtime do sugar e nao exige `Imports mod_tlist` no fonte, pois o transpiler injeta esse import na saida materializada.

O pipeline de build mantém snapshots persistentes em `.data7/build-cache/` e pula o empacotamento quando as entradas (`src/`, `data7_modules/`, `data7.json`, opções de transpile/logger) e o `.7Proj` de saída continuam idênticos. Em rebuilds incrementais, o `Builder` reutiliza resultados de transpile por arquivo quando o conteúdo e a assinatura pública global não mudaram. O basename de cada `.bas` (exceto `Principal`) deve ser único em todo o projeto — é a chave da tag no `.7Proj` e de `modulesMetadata`; colisões em pastas diferentes falham o build em vez de sobrescrever o código. Namespaces parciais usam basenames distintos com o mesmo `Namespace`. A execução via F5 usa uma saída dedicada em `.data7/run/*.run.7Proj` para que a variante com logger não sobrescreva o `.7Proj` standard aberto pelo Developer Studio. O `Builder` inicializa as propriedades `virtualFolders` e `modulesMetadata` como vazias caso estejam ausentes no `data7.json` lido do workspace, garantindo estabilidade e evitando erros de tipo (`TypeError`) na compilação de projetos que não possuem estas propriedades declaradas. O empacotamento de dependências (`data7_modules/`) é feito de maneira recursiva: o `Builder` varre todas as subpastas físicas à procura de arquivos `.bas`, mapeando suas localizações físicas para a estrutura de pastas virtuais do `.7Proj` (atualizando o `data7.json` de saída e o XML final), garantindo que arquivos aninhados sejam devidamente compilados e referenciados. Durante o mapeamento das dependências, caso exista uma pasta física `src` dentro de qualquer módulo em `data7_modules`, o nível `src` é removido e todas as subpastas e arquivos abaixo dele são promovidos um nível na estrutura virtual do projeto final. Unidades de dependência sem declaração explícita de `Namespace` (incluindo `Principal.bas` de sub-módulos) são filtradas e ignoradas durante o empacotamento, impedindo que conflitem com o escopo global do projeto principal. O mapa de pastas virtuais é case-insensitive: no Windows, src/Modules e uma entrada legada modules no data7.json colapsam na mesma pasta (o ome segue a caixa do disco), evitando árvores duplicadas no XML. Antes de serializar `<Modulos>`, o `Builder` ordena as unidades por dependência de namespace via AST (`module-dependency-order.ts`): considera `Imports`, tipos qualificados (`mod_foo.TBar`) e chamadas qualificadas (`mod_foo.Printe`), priorizando usos em declaração sobre `Imports` quando há ciclos, para que o compilador nativo encontre cada namespace já declarado acima no XML.

O contrato de otimizacao vive em `data7.json#build.optimization`: `minify.enabled`, `minify.stripComments`, `minify.collapseWhitespace` (default `false`), `prune.enabled`/`prune.report`/`prune.alwaysInclude`/`prune.remove.*`, `uglify.enabled` e `sourceMap`. Locais do script de Principal (incl. Dim no corpo de For, que nao abre escopo proprio) nao reutilizam o nome curto de um namespace — Data7 e case-insensitive (`Dim c` colide com `Namespace c`). `Sub`/`Function` no root da unidade (ex.: `Sub Demo1` em `Principal.bas`) compartilham esse escopo de arquivo: `Dim _form` no script e `_form` no corpo do Sub recebem o mesmo nome curto (locais internos do Sub nao reutilizam esse nome). Chamadas nuas a membros de usuario que colidem com a System Library (`Clear()` em `StackTrace.Clean`) acompanham o rename da declaracao; `StringList.Clear` qualificado permanece. Casts `Namespace.Tipo(...)` (unwrap `TTList<T>`) usam o rename do tipo mesmo quando existe membro homonimo (`Campo`). O passe `prune` (estrategia `principal-closure`) roda apos a transpilacao e remove declaracoes inalcancaveis a partir de `Principal.bas`/`Main` — namespaces, classes, structures, enums, delegates, methods, declare methods, fields, properties, consts, variables de namespace e `Imports` nao usados — cada unidade controlada por `prune.remove.*` (default `true`). `Me`/`MyBase` em classe do Principal sem Namespace (string vazia) ainda seguem a cadeia de heranca (`me.SizeWidth` em `TDemoForm` → `TFormsForm`). Com `prune.enabled`, a descoberta de instanciações genericas no pre-transpile tambem se limita ao closure de namespaces vivos (evita monomorphs orfaos em `mod_tlist` vindos de dependencias podadas), mais os namespaces de runtime dos sugars (`mod_logger` via `logger-print`, que só aparece no fonte depois de `Print` → `mod_logger.Printe`). Com `prune.remove.localVariables` (default `true`), apos a poda por declaracao o build ainda remove `Dim`/`Const` locais sem uso e sem efeito colateral dentro de metodos/propriedades (ignora corpos com `OpaqueStatement`; nao remove binders de `Using`/`For`/`ForEach`/`Catch`). Seeds incluem `Main`, statements top-level de entrada em `Principal` (nao todo `Dim`/`Const`/`Function` so por existir), `@data7:keep*`/`entrypoint`/`external-api` e `alwaysInclude`. Globais do Principal so entram quando referenciados (`app.Run()` mantem `Dim app`; `GlobalDeadClass`/`deadApp`/`deadConst` caem). O Principal expoe apenas declaracoes top-level sem `ownerClass` aos outros modulos — membros de classes locais do Principal nao sao puxados por seeds nao qualificados (ex.: `.Free()`). Cadeias como `….Take().Value.AsString` propagam o membro pelo tipo de resultado do predecessor **ja vivo** (`Value` → `TTValue` → `AsString`), inclusive quando o namespace do tipo nao esta em `Imports` do caller — sem varrer todos os `Take`/`Data`/`Format`/`Item` do projeto (evita falso keep de `Ambient`/`mod_printer`/`HttpResponseData`/`ImageFormat`). Receivers locais (`Using _form As New TFormCard` / `Dim x As T` / parametros) resolvem `receiver.Member` pelo tipo declarado e pela cadeia `Inherits` (ex.: `_form.Show()` mantem `TFormBase.Show`). Chamadas qualificadas (`t.Free()`, `TTabela.Fetch()`) nao marcam homonimos em outros tipos importados — `Catalogo.AcessosDllBpl` / `TAcessoDllBpl` caem se ninguem no closure as invoca. Identificadores sem qualificador (`Fetch = …`, `GetID = …`) so consideram membros da classe atual e declaracoes de nivel de namespace, nao `Fetch`/`nome` de todas as tabelas em `Imports`. `me.Registro.GetID()` / `receiver.Member` tambem nao seguem campos homonimos de irmas monomorfizadas (`Entidade_TAgenteTarefa.Registro` nao fica vivo so porque `Entidade_TCampo.GetID` usa `Registro`). Membros de leading-dot em `With New TTObjectPrinter` / `With me.BuildLogger(...)` (` .Prop()`, `.Text`, `.Close()`) resolvem no tipo do alvo do `With`, nao como identificadores soltos da classe envolvente. Chamadas `Namespace.Type.SharedMember` (ex.: `mod_card_stone.CardGroupersStone.GetOptions()`) resolvem o membro no tipo pelo nome quando o tipo ja foi semeado (ex.: via `Namespace.Type`), independentemente de `Imports` do namespace do tipo. Atribuicoes de evento (`Me.Handler`) e `Me`/`MyBase` preservam membros referenciados, inclusive helpers `Protected` herdados via cadeia `Inherits` em outro namespace. Membros `Overrides` em subclasses vivas sao mantidos quando o membro virtual correspondente na ancestralidade tambem esta vivo (despacho polimorfico). Quando um overload fica vivo, todos os siblings com a mesma chave sao analisados (assinaturas/corpos) para nao orphanar tipos (`FindDel`) nem helpers so referenciados em outra sobrecarga. `unusedImports` so remove `Imports` de namespaces do projeto mortos — imports de system library (`Collections`, `IO`, …) permanecem. Pipeline: prune → uglify agressivo (nomes curtos) → minify textual. `minify.stripComments` nao come `@data7:keep*`/`keep-name`/`entrypoint`/`external-api` antes do rename: o minify e o ultimo passe (e, se minify rodar antes, `preserveKeepDirectives` mantem essas linhas). Com `sourceMap` (default `true`), o Builder grava `<projeto>.7Proj.map.json` (segmentos linha gerada→original compostos pelos passes, mais `symbols` do uglify) ao lado do `.7Proj` e em `.data7/build/`; com uglify tambem emite `<projeto>.uglify-map.json`. No VS Code, providers de Hover/Definition no idioma `data7project` leem esse mapa: F12 e hover em linhas dentro de `<Codigo>` abrem o `.bas` original e demangleiam nomes uglificados. Membros que colidem com a System Library (ex.: `Touch`) sao renomeados quando o receiver e tipo de usuario; em tipos de sistema o nome nativo permanece. Tipos nativos **qualificados** (`SQL.TField`, `SQL.TFDParam`) nao compartilham o indice com classes de usuario homonimas (`TField`): `pSrc.AsInteger` permanece `AsInteger`. `@data7:keep-name` / `@data7:external-api` (comentario na linha imediatamente anterior, ou na mesma linha) tambem pinna `Dim`/`Const` locais do script e de metodos, alem de namespaces/tipos/membros. `Main`/`New`/`Free` / `Declare Lib` permanecem. `opcoes.minify` e `opcoes.stripComments` permanecem como compatibilidade legada. As opcoes de otimizacao fazem parte da chave do snapshot de build. Novos projetos e decompilacoes recebem o bloco completo via `createDefaultProjectMetadata()`.

As configuracoes globais da extensao (Executor, features, sugars, exclude, diagnosticSeverity) deixam de viver em `settings.json` e passam para `extension-settings.json` no armazenamento global, editadas pelo comando `data7.settings.open` (webview). A flag dedicada `features.language.interceptPrint` (default `true`) controla a reescrita global de `Print(...)` para `mod_logger` (`logger-print`), e `resolveSugarOptionsFromConfiguration()` sincroniza `features.language.*` + `sugars.*` em `BuildService` (Build, F5, DevStudio), `ProjectBuildService` e `PreviewService`. Na primeira ativacao, valores legados de `data7.*` no Settings UI sao migrados automaticamente.

Quando o VS Code nao preserva `Diagnostic.data`, o Quick Fix de `return-unrecommended` recupera o alvo e o contexto condicional pela estrutura do documento; ele nao depende de texto localizado da mensagem.

## 1. Objetivos do Projeto

As correções automáticas de sintaxe/estilo reutilizam o mesmo contrato de `source.fixAll.data7` no save, no comando `data7.linter.fixAllWorkspace` e, quando `data7.features.build.autoFixBeforeBuild` está ativo, no pipeline de build/execução. O caminho pré-build mantém fingerprints por workspace e só reavalia arquivos `.bas` alterados desde a última passagem; ele não é habilitado por padrão. O comando `data7.linter.fixAllWorkspace` resolve dinamicamente a primeira correção rápida (Quick Fix) aplicável a cada diagnóstico do projeto (ignorando ações de supressão), gera bulk fixes a partir de correções unitárias determinísticas e sempre percorre o projeto completo. Após o batch, o serviço **limpa toda a coleção Problems**, invalida caches de parse/check, reindexa os arquivos a partir do disco (e regrava `.data7/analysis-cache.json`) e **reanalisa** o conjunto — assim entradas stale e erros em dependentes não permanecem quando o fonte já foi corrigido. Cada escrita do batch também atualiza o `WorkspaceSymbolIndexer` (o pipeline evita eventos de documento). Alterações externas em `.bas` (watcher) agendam refresh debounceado apenas para arquivos que já tinham Problems publicados, sem relintar a árvore inteira. `DiagnosticCollection` reutiliza a Uri canônica no set/delete para evitar órfãos por casing no Windows.

O linter live acompanha arquivos físicos locais com esquema `file` que estejam abertos no editor, **somente em workspaces de projeto Data7 completo** (pasta aberta com `data7.json` na raiz). Fora desse contexto — por exemplo o monorepo da extensão ou um `.bas` avulso — o suporte básico de idioma (highlight, providers) pode ativar ao abrir o arquivo, mas indexação do workspace, linter e análise de dependências não rodam. Na ativação de um projeto Data7 a extensão agenda a indexação **depois** de `activate()` retornar (sem `withProgress` na ativação — esse padrão pode deixar o indicador preso no Extension Host). O progresso aparece na status bar; um timeout de 60s libera o linter mesmo se o scan falhar. Só então sincroniza `data7_modules/` (para não competir com o scan recursivo) e reanalisa os `.bas` já abertos. Em alterações/saves atualiza o arquivo correspondente, e ao fechar ou excluir o arquivo remove seus diagnósticos live da aba Problemas. A análise do workspace inteiro (`data7.linter.run`) limpa Problems, invalida caches e reindexa antes de republicar; no startup, quando `data7.features.diagnostics.lintWorkspaceOnStartup` está habilitado, o mesmo caminho fresco é usado. Diagnósticos de arquivos fechados permanecem no painel Problems até nova análise, limpeza explícita ou alteração/remoção do arquivo. Ao concluir, o comando manual exibe uma notificação informativa com o resumo dos diagnósticos e botões para executar correções em massa ou reiniciar a análise.

O gerenciamento de dependências no Data7 agora é totalmente explícito, assemelhando-se ao modelo do NPM. A varredura automática (auto-discovery) baseada na tag `@Module` e a sincronização em background baseada nos namespaces utilizados (`DependencyScanner`) foram removidas. As dependências devem ser explicitamente listadas no arquivo `data7.json` sob o campo `dependencies`.
O novo **ModuleOrchestrator** / **PackageManager** é responsável por listar, instalar, atualizar, remover e publicar módulos. O fluxo deve seguir o modelo do NPM: comandos aceitam um ou mais módulos, atualizam `data7.json#dependencies` com a versão resolvida, e então sincronizam `data7_modules/` como materialização local do manifesto **e** das `dependencies` dos módulos já copiados (transitivas; `mod_configurador` traz `Tables`). A sincronização sempre espelha também `core_modules/` em `data7_modules/core_modules`, independentemente de `data7.json#dependencies`, porque esses módulos são runtime obrigatório dos sugars e recursos comuns da linguagem. Projetos publicáveis podem declarar `data7.json#module.name` como nome canônico do pacote; esse nome é usado para publicação e para impedir self-install no projeto ativo. O catálogo é separado entre repositório local (`~/.data7/local_modules`) e repositório online (GitHub), com preferência de instalação pelo local quando ambos existirem. A sidebar do Gerenciador de Módulos consome esse catálogo, mostra módulos disponíveis/instalados/atualizáveis em seções local e online, e oferece checkboxes e botões para instalar, atualizar ou remover em lote. A publicação online deve fazer pré-checagem pública antes de autenticar no GitHub: se o módulo já existe sem alteração real, bloqueia; se há alteração com versão menor ou igual à publicada, exige bump de versão. O construtor encarrega-se de adicionar a tag `@Module-Imported` aos arquivos em `data7_modules/` para diferenciar dependências externas do código do usuário residente em `src/` durante o processo de build e decompilação.
Na mesma coleta AST, acessos abreviados de `With` representados como `.Membro` nao produzem referencia de modulo: o alvo vazio gerado pelo parser e descartado antes de alimentar diagnostics. O `WithScopeIndex` mapeia cada linha ao stack de expressoes `With` ativas (incluindo blocos aninhados) para resolver tipo de `.Membro`, autocomplete apos `.`, hover/definition e o fallback do linter que trata `Print .Text` como `Print(.Text)` sem parenteses.

Classes e namespaces da System Library tambem devem encerrar a validacao de modulo implicito: `TFile.Exists(...)`, `TPath.GetTempPath(...)` e `File.ExtractName(...)` sao chamadas estaticas nativas, nao dependencias de repositorio. `System.IOUtils.TFile`, `System.IOUtils.TPath` e o alias qualificado `IO.File.ZipFile` estao modelados como simbolos de sistema para manter hover, autocomplete e linter no mesmo caminho de resolucao.

Os primitivos da System Library incluem a cobertura do manual `Funcoes Projetos Basic.txt`: `Boolean`, `SmallInt`, `ShortInt`, `Word`, `Cardinal`, `Integer`, `Int64`, `Single`, `Double`, `Extended`, `Currency`, `TDateTime`, `String`, `AnsiString`, `AnsiChar` e `WideChar`. Essa cobertura vive em `src/system-library/Primitives/official-basic-functions.ts` e deve permanecer sincronizada pelo teste `basic-functions-coverage.test.ts` quando o arquivo oficial estiver disponivel localmente.

Os diagnostics devem reconhecer imports transitivos de modulos utilizados, promocoes numericas sem perda e APIs globais legadas registradas na System Library, como `dateUtils.toStringFormat(...)`.

Quick Fixes devem normalizar o codigo do diagnostico recebido do VS Code antes do despacho, pois ele pode ser uma string ou um objeto com a propriedade `value`. Adicionalmente, devem prever fallbacks robustos por payload tipado, AST ou tokens do documento caso o payload `data` seja omitido pelo VS Code.

O objetivo principal desta extensão é fornecer suporte completo de desenvolvimento (Language Server Features) no VS Code para desenvolvedores do ERP Data7, editando arquivos de script `.bas` (Data7 Basic) e manipulando arquivos de projeto `.7proj` (formatados em XML).

A extensão provê recursos avançados de:

- Indexação e busca de símbolos no Workspace.
- Autocompetação de código inteligente (IntelliSense) com auto-importação.
- Validação estática de regras de importação e escopos (Advanced Diagnostics/Linter).
- A resolução de símbolos do linter deve consultar o `WorkspaceSymbolIndexer` com o `contextFileUri` atual para respeitar `Imports` ativos antes de concluir que um identificador está ausente ou que um `Imports` não foi usado.
- Instanciações `New Tipo` sem `()` são aceitas pelo parser para compatibilidade, mas o linter as rebaixa para o warning `object-creation-parentheses-missing`, com Quick Fix para inserir os parênteses vazios.
- Navegação de código (Hover previews, Go to Definition, Signature Help).
- Formatação de código.
- Compilação e empacotamento (`Builder`) e descompilação (`Decompiler`) de projetos ERP.

A árvore de fontes e o arquivo `.7proj` seguem um fluxo manual: use os comandos de decompor e compilar/rebuildar quando quiser propagar alterações. Não há sincronização automática, evitando concorrência entre gravações.

---

## 2. Definições Técnicas e Conceituais

### 2.1. Arquivos `.bas` e `.7proj`

- **`.bas`**: Arquivos de script contendo a codificação em Data7 Basic. Podem declarar namespaces, classes, estruturas, métodos, variáveis locais, atributos globais e declarações `Declare Sub` / `Declare Function` de DLLs (estruturalmente analisadas em `MethodDeclaration` com metadados DLL).
- **`.7proj`**: Arquivo XML de projeto estruturado que contém metadados, formulários e todos os scripts `.bas` agregados do projeto do ERP.

Os módulos core são sincronizados para `data7_modules/core_modules/` junto com o projeto em ativação, criação/decomposição, build, F5 e abertura no DevStudio. Essa pasta é espelhada a partir dos arquivos embarcados na extensão e reindexada após a cópia, garantindo que `mod_tlist`, `mod_tenum`, `mod_tobject`, `mod_logger` e `mod_stacktrace` estejam disponíveis para linter, transpiler e Builder. O logging desse runtime é centralizado em `mod_logger`; o stack trace instrumentado usa o namespace `StackTrace` (`mod_stacktrace`); `TEnum` deriva de `TTObject` para uso seguro em listas, e a serialização de valores trata `TDateTime`, `TTObject` e objetos nativos pelo seu tipo concreto. O módulo legado `mod_console` não faz parte desse conjunto.

### 2.7. Açúcares sintáticos transpilados

A linguagem nativa do ERP é limitada (`For` clássico apenas, sem string interpolation, sem condicional inline). A extensão adiciona **açúcares opcionais expandidos pelo `Builder` antes da serialização do `.7proj`**. O `.bas` em `src/` permanece com o açúcar; só o XML final recebe a forma nativa.

A arquitetura distingue dois tipos de transformação em `src/project/transpiler.ts`:

- **`InlineTransform`**: rewriters intra-linha (token-level) que rodam ANTES do registry. Use para açúcares que aparecem em qualquer coluna (ex.: string interpolation).
- **`SugarRule`**: rules linha-por-linha que produzem expansões multi-linha. Use para açúcares "header" como `For Each ... In ... Next`.
- O parser estrutural normaliza as duas formas equivalentes de ramificação condicional: `ElseIf <cond> Then` e `Else If <cond> Then`.
- O serializer preserva statements estruturados em condicionais inline, incluindo `Throw New Exception(...)`; a inferência de concatenação consulta os tipos declarados na AST e no catálogo de símbolos antes de aplicar conversões.

**Açúcares Complexos e Namespaces Utilitários**:
Todo açúcar complexo que necessita de utilitários comuns a mais de uma materialização deve colocá-los em um namespace específico (ex: `core_sugars_list` contendo `CoreSugarBaseList`). Quando a implementação concreta já existe em um módulo compartilhado, o sugar a importa diretamente.

- O sugar materializa a lógica final/classe específica no local declarado (ex: a classe `Color` gerada pelo sugar `Enun Color` herda de `TEnum`, importado de `mod_tenum`). A forma `Enum Color` é enum nativa do compilador e deve ser preservada.
- O transpiler injeta automaticamente o respectivo `Imports <namespace>` no topo do arquivo que utiliza o sugar. Em `Principal.bas` script (só `Dim`/chamadas, sem `Sub`/`Class`), os `Imports` já declarados ficam fora do wrap sintético e comentários com `Tipo<T>` não disparam uma segunda injeção.
- A base utilitária e as dependências entre sugars (ex: `enum` dependendo de `list`) são registradas no `SugarRegistry` (`src/project/sugar-registry.ts`).
- Durante o build, as dependências são resolvidas transitivamente e os módulos utilitários virtuais correspondentes são gerados, indexados (para passar no linter estrito) e injetados na compilação final sob o XML do `.7proj`.
- Para evitar erros de linter e navegação no editor, esses módulos virtuais também são pré-indexados automaticamente pelo `WorkspaceSymbolIndexer` em runtime.

Açúcares atualmente suportados:

#### `For Each <var>[ As <Tipo>] In <expr> ... Next` (enumerable)

- Para qualificar como iterável, o tipo de `<expr>` deve expor `Count` **ou** `Length` como `Integer` + um acessor inteiro (precedência `Items` > `GetItem` > `Take` > `Item` > `Strings` > `Objects`). `TTList<T>` qualifica via `Length` + `GetItem`/`Take` (o `Item As TTObject` herdado de `TTComposerList` não prevalece); `Collections.StringList` via `Count` + `Strings`.
- A expansão emite `For __idxN = 0 To <src>.<Count|Length> - 1` + um `Dim` sintético do elemento, materializando `__srcN` se `<expr>` for complexa.
- Literais de array `[...]` usam tipagem contextual do LHS/parâmetro quando o destino é `TTList<T>` (ou `Dim x[] As T`): elementos compatíveis com `T` (incluindo subclasses) tipam o literal como a lista esperada, em vez de `TTList<Variant>`.
- Detector pure em `src/analysis/enumerable-detector.ts`, consumido pelo transpilador E pelo linter.

#### `For Each <var>[ As Integer] In <start>..<end>` (range)

- Açúcar para `For <var> = <start> To <end>`. Resolução puramente sintática (não consulta tipos).
- Registry-ordered ANTES do generic For Each para evitar que `0..N` seja interpretado como tipo enumerável.
- O `As Integer` explícito é aceito para documentação, mas o `For` nativo não tem binding tipado.

#### `$"Hello {name}, idade {age}"` (string interpolation)

- Expandido para `"Hello " & (name) & ", idade " & (age)` usando `&` (operador Basic canônico).
- Chaves escapadas via `{{` / `}}`. Strings regulares `"..."` e comentários `'...` são preservados verbatim.
- Diagnóstico `invalid-interpolation` (warning) quando malformado: `unterminated-string`, `unterminated-brace`, ou `empty-expression`.
- Parser puro em `src/utils/interpolation.ts` — única fonte de verdade compartilhada por `transpiler.ts` (build) e `diagnostics.ts` (linter live).

#### `cond ? a : b` (ternary em RHS de assignment)

- Expandido para o bloco multi-linha `If cond Then / target = a / Else / target = b / End If` — o Data7 não tem função condicional inline (`IIf`/`Choose`/`Switch` ausentes na System Library), então a forma idiomática nativa é o bloco. Confirmado nos exemplos oficiais de `docs/Documentação Data7/Global/TJSONObject/TJSONObject.Has.html`.
- **Apenas no RHS de assignment** é suportado: `Dim x [As T] = c ? a : b`, `x = c ? a : b`, `obj.prop = c ? a : b`. Qualquer outro contexto (`Print c ? a : b`, `Return c ? a : b`, dentro de chamada de método) emite `ternary-context-unsupported` (warning) e a linha permanece intacta — esses casos requerem refator manual porque a expansão multi-linha mudaria a estrutura visível do código.
- O `Dim`, quando presente, é emitido **separadamente** do bloco `If/Then/Else` para que ambas as branches consigam atribuir ao mesmo target. Comentários inline trailing são reatachados ao `If` header.
- Parser puro em `src/utils/ternary.ts` (`findTopLevelTernary`) — respeita strings `"..."`, interpoladas `$"..."`, comentários `'...` e profundidade de parênteses; encontra a `?`/`:` outermost correta mesmo em ternários aninhados.

#### `??` / `??=` / `||=` / `&&=` (logical assignment + null coalescing)

- `Dim x = a ?? b` expande para `Dim x / If a = NULL Then x = b Else x = a / End If`. LHS complexa é materializada em `__srcN`. Diagnostic: `null-coalesce-context-unsupported` quando o `??` aparece fora de assignment RHS.
- `x ??= y` / `x ||= y` / `x &&= y` expandem para `If <cond> Then x = y / End If` com o teste apropriado (`x = NULL`, `Not x`, `x`).

#### `?.` (optional chaining)

- `Dim x = obj?.Prop` → `Dim x / If obj <> NULL Then x = obj.Prop / End If`. Surfaces suportadas: assignment RHS e chamada-statement (`obj?.Free()`).
- Diagnostics: `optional-chain-context-unsupported`, `optional-chain-too-deep` (cap em 3 tokens).
- Parser em `src/utils/optional-chain.ts`.

#### `Numeric separator` (`1_000_000`)

- InlineTransform que remove `_` entre dígitos em literais numéricos (Integer e Double). Preserva identificadores `__src0` e strings `"a_b"`.

#### `New T() With { .X = v, .Y = w }` (object initializer)

- `Dim p = New T() With { .X = 1 }` → `Dim p = New T() / With p / .X = 1 / End With`. Splitting de inicializador respeita strings + parens.

#### `Using x As New T(args) / ... / End Using` (multi-line)

- Expandido para `Dim x = New T(args) / Try / body / Finally / x.Free() / End Try`. Multi-line rule consome até o `End Using`.
- Diagnostic: `using-non-disposable` quando o tipo não expõe `Free`/`Dispose` na cadeia.

#### `Dim x As New T` (auto-new sem `()`)

- Açúcar para a forma idiomática `Dim x As New T()`. Também colapsa `Dim x As T = New T()` (e variações com qualificação/`casing` equivalentes) de volta para `As New T()`. Quando o tipo declarado e o tipo construído diferem de fato (`Dim x As Base = New Derived()`), a forma explícita é preservada.
- **Exceção — fields de classe:** o compilador Data7 rejeita `As New` em campos (`Esperado um Identificador, mas foi encontrado "New"`). Fields continuam emitidos como `Private _x As T = New T()`.
- Funciona com tipos monomorfizados pelo generics-pass (`Dim list As New TList<Product>` vira `Dim list As New TList_Product()`).
- Diagnostic: `auto-new-non-default-ctor` — também para `New T(args)` quando nenhum construtor **declarado no tipo** (`Sub New` ou `Create` de instância na System Library) aceita os argumentos. `Exception.Create` aceita `String` (e o overload vazio); `New Exception(msg, inner)` é erro. Construtores herdados (`TObject.Create`) não entram nessa checagem.

#### `Class T<T>` + `Delegate <T>` + `Sub Foo<T>` (generics — dois pipelines)

- **Pipeline default (textual)**: pre-pass em `src/project/generics-pass.ts` que detecta declarações `Class TList<T>`, `Delegate Function Pred<T>(...)`, free functions `Sub Foo<T>` no nível do namespace, e usos `T<X>` (incluindo invocações `obj.Foo<Product>(item)`) no código. Remove os templates do output e injeta uma cópia concreta por instanciação (`TList_Product`, `TList_Integer`). A substituição de `T` no corpo usa `src/utils/bas-tokenizer.ts` (lexical-aware), então variáveis locais chamadas `T`, comentários e literais são preservados.
- **Pipeline AST opcional**: ativado por `data7.experimental.useAstGenerics`, dirigido por `src/project/generics-driver.ts`: `parser → GenericsMonomorphizer → serializer`. Os componentes vivem em `src/project/parser/` (lexer + parser + serializer) e `src/project/generics-monomorphizer/` (AST nodes + clone + registry + monomorphizer + warnings). O driver mapeia `MonomorphizationWarning` para `GenericsPassWarning` para que o output do linter e do builder fique idêntico.
- **Contexto global de templates**: o Builder, o preview, o linter e o `WorkspaceSymbolIndexer` coletam templates genéricos declarados em todo o workspace, não apenas no arquivo atual. Um uso `TTList<Produto>` em `teste.bas` pode solicitar que o arquivo que declara `TTList<T>` materialize `TTList_Produto`; o arquivo consumidor apenas reescreve a referência para o nome plano.
- **Templates externos são conhecidos, não donos da materialização local**: ao transpilar um arquivo consumidor, templates vindos de outro arquivo são usados para validar aridade e reescrever `Foo<Bar>` para `Foo_Bar`, mas não geram classes/delegates naquele arquivo. A materialização concreta acontece somente no arquivo que declara o template real.
- **Imports de monomorfo**: o build injeta `Imports` só do namespace que declara o template (`mod_tlist` para `TTList_TCampoValue`). O nome plano da classe não é namespace. Chamada de método genérico (`Cache.Find<T>`) não gera `Imports`, mesmo quando um membro sintético homônimo (`TTList_TCampoValue.Find`) aparece primeiro no índice.
- **Pedidos abertos são ignorados na coleta inicial**: usos que ainda dependem de parâmetro genérico aberto (`TTList<T>`, `Map<K>`) não entram sozinhos na fila global. Isso evita classes inválidas como `TTList_T`. Quando o template que os contém é instanciado com argumentos concretos (`TTMatrix<TGridCol, TGridRow, Variant>`), o Builder fecha os usos internos (`TTList<TypeRow>` / `Dim result[] As TypeRow`) e pede a materialização cruzada (`TTList_TGridRow` em `mod_tlist`). Sem esse fechamento, o arquivo do template reescreve o nome plano mas o dono do `TTList` nunca emite a classe.
- **Argumentos de tipo homônimos**: `TCampo` em `Ambient` e `table_campo` não compartilham `TTList_TCampo`. A fila de instanciação identifica o pedido pelo nome qualificado; se o mesmo simples existir em mais de um namespace, o flat name inclui o qualifier (`TTList_table_campo_TCampo`, `TTList_Ambient_TCampo`). Tipos únicos continuam `TTList_Product` mesmo quando o pedido traz `mod_product.Product`.
- Suporta generics aninhados (`TList<TList<Integer>>` → `TList_TList_Integer`).
- **Metaprogramação em templates genéricos**: o parser preserva diretivas `<# IF ... THEN #>`, `<# ElseIf ... Then #>` (também `<# Else If ... Then #>`), `<# ELSE #>` e `<# END IF #>` como statements opacos (também como membros de classe), e o monomorfizador AST as avalia depois da substituição dos argumentos concretos. A cadeia é exclusiva (primeiro ramo verdadeiro vence). Expressões suportadas: `TypeSystem.InheritsFrom(T, "Base")` (tipo ou descendente), `TypeSystem.IsType(T, "MemoTextBox")` (tipo concreto, sem herança), `TypeSystem.IsKind(T, "Delegate"|"Class"|"Structure"|"Primitive"|"Enum"|"Unknown")`, e atalhos `TypeSystem.IsDelegate(T)` / `IsClass(T)` / `IsStructure(T)` / `IsPrimitive(T)` / `IsEnum(T)`, combináveis com `And` / `Or` / `Not` / parênteses. Exemplo:

```basic
<# IF NOT TypeSystem.InheritsFrom(T, "TTObject") THEN #>
Class TTItem_<T>
   Inherits TTObject
   Value As <T>
End Class
<# END IF #>

<# IF TypeSystem.IsDelegate(T) THEN #>
' caminho específico para argumento Delegate
<# ELSE #>
' Class / Primitive / etc.
<# END IF #>

<# IF NOT TypeSystem.IsType(T, "MemoTextBox") THEN #>
Property CharCase As TCharacterCasing
<# END IF #>

<# IF TypeSystem.IsType(T, "CheckBox") THEN #>
Label = "check"
<# ElseIf TypeSystem.InheritsFrom(T, "TcxCustomTextEdit") THEN #>
Label = "text"
<# ELSE #>
Label = "other"
<# END IF #>
```

- **Uso de wrappers condicionado em build-time**: templates podem usar metaprogramação para gerar caminhos diferentes para objetos e primitivos. Para `T` descendente de `TTObject`, `Wrap`/`Unwrap` podem operar diretamente sobre o objeto; para tipos primitivos ou `Variant`, o template pode materializar `TTItem_<T>`. Com `IsKind`/`IsDelegate`, o template também pode ramificar quando o argumento concreto é um `Delegate`. `IsType(T, "MemoTextBox")` ramifica só pelo tipo final, sem incluir subclasses. Essa decisão é tomada no build/preview, removendo verificações runtime repetidas como `TValue(...).IsObject`. `InheritsFrom` resolve o argumento concreto pelo nome **qualificado** (`mod_tfield.TField`); um homônimo da System Library (`SQL.TField`) não pode sequestrar essa classificação.
- **Semântica de constraints**: parâmetros sem constraint explícita permanecem abertos (`<T>` resolve como `T`, não como `TObject`). Apenas `T As Foo` define a restrição usada pelo linter, hover e resolução de herança.
- **Serialização canônica de saída**: a materialização remove `Public` redundante de campos e properties, preserva os demais modificadores e mantém a sintaxe nativa `TypeOf obj Is Tipo` / `TypeOf(obj) Is Tipo` após substituição genérica.
- O linter live (`src/diagnostics/diagnostics.ts`) chama `analyzeGenericsPass` com templates externos do workspace para emitir os 6 warnings de generics no editor sem rodar o Builder: `unknown-template`, `generic-arity-mismatch`, `duplicate-template`, `class-generic-method-unsupported`, `flat-name-collision`, `instantiation-limit-exceeded`.
- IntelliSense design-time: `WorkspaceSymbolIndexer.updateFileContent` detecta templates e usos genéricos no arquivo atual e no contexto do workspace, injeta cópias monomórficas planas (`TList_Product`) no índice de símbolos quando necessário e marca esses símbolos como sintéticos para não conflitar com declarações reais. O `TypeResolver` normaliza `TList<Product>` → `TList_Product` e também consegue resolver membros diretamente do template externo quando a cópia sintética ainda não existe no cache local; hover, completion e signature-help mostram `Add(pValue As Product)` corretamente.
- Preview: `D7PreviewContentProvider` reindexa o arquivo renderizado e os documentos `.bas` abertos antes de transpilar. O `PreviewService` dispara atualização para os previews abertos quando qualquer fonte `.bas` muda, garantindo que novos usos genéricos em outro namespace materializem imediatamente no preview do template, sem reload da janela.
- Detalhes do pipeline: [docs/linguagem-basic/07-generics.md](docs/linguagem-basic/07-generics.md).

#### `Dim { Nome, Idade } = pessoa` / `Dim [a, b] = lista` (destructuring)

- Object: cada binding vira um `Dim` independente. Suporta rename (`{ Nome As n }`) e default (`{ Nome As n = "x" }`).
- Array: cada binding vira `Dim x = lista.Item(i)` indexado pela posição. Rest binding (`[first, ...rest]`) emite um loop For que coleta a cauda em uma `StringList` nova.
- Parser puro em `src/utils/destructure-parser.ts`.

#### `Enun X / V = "..." / End Enun` (multi-line)

- Expandido para a classe específica do Enum que herda de `TEnum` (do namespace `mod_tenum`). A base herda de `TTObject`, preservando identidade, cópia e descarte para uso seguro em `TTList`. A classe gerada expõe Initialize lazy (`If TEnum._IsCached("<Enum>", "<primeiroItem>") Then Exit Sub`), Shared Function por valor, três overloads de `Load` (por instância, `Integer` e `String` via `X(TEnum._GetCache(...))`) e `GetOptions` — sem construtor local (usa o da base) e sem campo `_Initialized`. Valores numéricos de entrada são encapsulados em String (`23` → `"23"`).
- O **indexador** materializa a mesma superfície na análise (sem expandir a AST do lint), com base `mod_tenum.TEnum` para não conflitar com o homônimo legado `mod_enum.TEnum`, de modo que `AsString`/`IsValue`/`Load`/`GetOptions` resolvam em código que ainda usa a sintaxe `Enun`.
- `Enun` é a palavra-chave do sugar; `Public Enum Options ... End Enum` e `Enum Options ... End Enum` são sintaxe nativa e passam intactos para o compilador.
- O linter ignora `missing-mybase-new` e `missing-mybase-free` para classes que herdam de `TEnum`.

#### `Return If cond Then a Else b`

- Expandido para `If cond Then Return a / Return b`. Early return inline em uma linha.

#### `|>` (pipe operator)

- InlineTransform: `data |> Trim |> UCase` vira `UCase(Trim(data))`. Operação só no RHS de assignments para evitar reescrever `Dim` corretamente.

#### `sql$"SELECT * FROM {tabela}"` (tagged templates)

- InlineTransform: `tag$"texto {expr}"` vira `tag.Build("texto ", (expr), "")`. Estende a interpolação para gerar uma chamada de método em vez de concatenação.

#### `Type X = Y` (type alias)

- Apagado pelo Builder; o linter o trata como o tipo aliasado.

#### `stack-trace` (`StackTrace.Push` / `Pop` + Try no Principal)

- Opt-in por projeto (`data7.json#stackTrace.enabled`, default `false`) e kill-switch da extensão (`features.language.stackTrace`, default `true`). Os dois precisam estar ligados; o sugar também respeita `features.language.sugars` / `sugars.disabledIds`.
- Roda por último no pipeline (depois de `logger-print`). Injeta `StackTrace.Push(nome, arquivo, linha)` no início de cada `Method` e `Property Get/Set`, `StackTrace.Pop` antes de `Return` / `Exit Function|Sub|Property` (não `Exit For/Do/While`) e no fim do método se ele não terminar num exit.
- Depois da instrumentação, o `src/Principal.bas` **sempre** envolve o conteúdo após os `Imports` em `Try` / `Catch ex As Exception` / `Finally` — inclusive arquivos só com `Dim` e chamadas (sem `Sub`/`Class`) e mesmo quando já existe um `Try` no entrypoint. O `Catch` emite `mod_logger.Printe(StackTrace.Report(ex))`, `StackTrace.Clean()` e um `Throw` nu (relança a exceção para interromper o fluxo quando não há tratamento adequado); o `Finally` emite `StackTrace.Clean()`. Classes, métodos, namespaces e enums ficam fora do `Try`. As chamadas usam nome qualificado (`StackTrace.Push`, `mod_logger.Printe`); o sugar **não** injeta `Imports StackTrace`. O catch emite `mod_logger.Printe` direto porque o sugar roda depois de `logger-print` e um `Print` nativo não seria reescrito.
- No F5 (`locationMode: source`) o `Push` usa o caminho absoluto do `.bas` e a linha original (clicável no VS Code). No build final / DevStudio (`generated`) usa só o nome da unidade empacotada (`Principal.bas`, `mod_tlist.bas`) e a linha gerada após prune/minify/uglify.
- Aplica-se a **todos** os módulos, inclusive `core_modules` (`mod_logger`, `mod_tlist`, …). **Não** instrumenta o próprio runtime (`Namespace StackTrace` / `mod_stacktrace.bas`): `Push` dentro de `Push` geraria recursão infinita.

#### Invariante de round-trip

Como o passo de transpilação é destrutivo, `build → decompile → build` continua válido **apenas para fontes nativas**. Arquivos sugarados, ao serem build → decompilados, retornam em forma nativa expandida — comportamento intencional documentado em `data7_domain.mdc`.

### 2.2. Módulos e Namespaces

- Um arquivo `.bas` é agrupado sob uma declaração `Namespace nome_do_namespace`.
- Módulos compartilhados são marcados com a tag `@Module` nos comentários e são importados no repositório exclusivo. Eles não contêm a tag `@Module-Imported`.
- Classes de domínio em módulos compartilhados que podem participar de coleções devem herdar de `TTObject` e implementar construtor de cópia, `Assign`, `Clone`, `ToString` e `Dispose`; a lista passa a ser responsável por disparar seu ciclo de descarte.

### 2.3. Principal.bas

- Arquivo de entrada principal de cada projeto. Declarações e tipos definidos na unidade principal (`Principal.bas`) são injetados no contexto global da aplicação e são visíveis em todos os arquivos sem a necessidade de comandos `Imports`.
- Em módulos publicados/importados, `Principal.bas` é só entrypoint de desenvolvimento do pacote isolado: não é publicado sem `Namespace`, e na importação para `data7_modules/` qualquer `Principal.bas` remanescente é comentado por completo.

### 2.4. Repositório Privado de Módulos Compartilhados

- Pasta de armazenamento exclusiva e isolada da extensão (normalmente sob a área de `globalStoragePath` da extensão ou fallback `~/.data7_extension/repository`).
- Guarda os arquivos `.bas` copiados/descompilados de módulos compartilhados que são referenciados em múltiplos projetos.
- O `RepositoryService` gerencia a importação de módulos externos para dentro desta pasta particular. Toda escrita passa por `safeJoinInside` (`src/utils/path-safety.ts`) para impedir path-traversal a partir de nomes de módulo controlados por XML.

### 2.4.1. Catálogo e Publicação de Módulos

- Publicação local/online só inclui `.bas` com `Namespace` declarado; `Principal.bas` de desenvolvimento do módulo (sem Namespace) não entra no pacote. Na sincronização para `data7_modules/`, arquivos sem Namespace são descartados e `Principal.bas` remanescente é comentado por completo (entrypoint só no módulo isolado).
- O `ModuleOrchestrator` é o gerenciador de módulos estilo npm: `install`, `update` e `remove` aceitam um ou mais módulos, atualizam `data7.json#dependencies` e sincronizam `data7_modules/` com as dependências diretas e as transitivas dos módulos copiados.
- O catálogo online é derivado de releases do repositório GitHub de módulos. Só são listados/instalados módulos com tag válida no formato `<modulo>-v<versao>`.
- `RepositoryQueryService` mantém cache do catálogo online e a sidebar revalida em intervalo longo para evitar rate limit da API do GitHub.
- Projetos publicáveis podem declarar `data7.json#module.name` como nome canônico; o mesmo nome bloqueia instalação do próprio módulo no projeto ativo.
- Publicação online compara o conteúdo local com a release publicada antes da autenticação GitHub. Republicação sem alteração é bloqueada, e alteração exige versão maior.
- O clone Git do fork usa um diretório temporário único por operação (em vez da pasta fixa `~/.data7/temp_clone`). A pasta legado é removida em melhor esforço; um `EPERM` no Windows não bloqueia a próxima publicação/unpublish.
- O manifesto publicado recebe `module.publisher` com o login GitHub autenticado. O unpublish online só é permitido para esse publisher ou para o dono do repositório de módulos e abre um PR removendo `modules/<modulo>`.

### 2.6. Pasta `data7_modules/`

- Subpasta opcional dentro do workspace do projeto (irmã de `src/`) onde a extensão copia as cópias locais dos módulos compartilhados que foram declarados como dependência em `data7.json#dependencies`.
- Sincronizada automaticamente por `DependencyScanner.syncDependencies` (lendo do repositório privado) e empacotada pelo `Builder` dentro de uma `<Pasta>` virtual com o mesmo nome no `.7Proj` resultante.
- Adicionada ao `.gitignore` do projeto por `ProjectService.protectProjectFolder` — não deve ser versionada.

### 2.5. Biblioteca Nativa do Sistema (`System Library`)

- Conjunto de classes, funções e namespaces nativos do próprio ERP (ex: `Forms.Form`, `Drawing.TCanvas`, `SQL.Connection`, `Collections.StringList`, `Data7.Report`).
- Estruturada fisicamente na pasta `src/system-library/` dividida por pastas de namespaces correspondentes.
- Classes globais nativas como `THTTP`, `TJSONObject` e `TJSONArray` pertencem à raiz global (`Globals/`) e não exigem comandos de `Imports`.
- A pasta `src/system-library/types.ts` define a lista estrita de containerNames permitidos (`SystemContainer`) para mitigar erros tipográficos na biblioteca. Quando uma nova classe/alias é adicionada, primeiro estenda essa união e só depois adicione o símbolo.
- O módulo `src/system-library/symbol-helpers.ts` fornece os helpers `buildClassSymbols`, `buildNamespaceSymbols`, `defineEnum`, `buildGlobalFunctions`, `param()`, as constantes `SYSTEM_RANGE`/`SYSTEM_URI` e a `UNSUP_NOTE`. Arquivos novos do system-library devem usar esses helpers em vez de repetir o boilerplate de `range`, `fileUri`, `isShared`, `isPrivate`, etc. — tipos enumerados em particular devem usar `defineEnum({ name, containerName?, description, values: [[nome, descrição], ...] })` em vez de chamadas soltas de `buildEnumVal` ou helpers locais.
- Itens marcados `Suportado=Não` nas planilhas de levantamento da pasta `docs/Documentação Data7/` viram `isUnsupported: true` na entrada `SystemSymbolInfo`. O linter emite o diagnóstico `unsupported-member` quando esses membros forem referenciados em `.bas` (ver § 4.4). O override de membros herdados marcados `Não` (ex.: `Caption`/`Color`/`OnGesture` em `Data7.Report`) é feito declarando o mesmo nome no container filho com `isUnsupported: true` — o mesmo padrão usado em `Forms/Grid.ts`.

#### Fontes de levantamento (`docs/Documentação Data7/`)

- Cada subpasta corresponde a um namespace e pode conter **HTML** (documentação textual extraída do article-base do ERP) e/ou um arquivo `instrução.txt` (também aceito como `instrução.cpp` por legado).
- O `instrução.txt` lista, em formato CSV, todo o autocomplete oficial de uma classe ou namespace no formato `Categoria,Nome,Tipo / Assinatura[,Valor],Suportado`. Quando presente, é a fonte canônica para popular a definição em `src/system-library/`.
- O teste `src/test/system-library/instrucao-coverage.test.ts` confronta cada linha da planilha com `SYSTEM_SYMBOLS` em CI: membros marcados `Sim` devem ser resolvíveis pelo container alvo ou pela cadeia de herança; membros exclusivamente marcados `Não` devem ter alguma definição com `isUnsupported: true`.

---

## 3. Paradigmas de Desenvolvimento e Princípios de Código

A extensão segue estritamente o paradigma de **Orientação a Objetos (OOP)** e adere aos princípios **SOLID** e **DRY** (Don't Repeat Yourself):

- **Single Responsibility (SRP)**: Cada classe tem uma responsabilidade focada e bem definida (ex: `DiagnosticsLinter` para validação, `SymbolParser` para análise de sintaxe de símbolos, `CodeFormatter` para formatação de código).
- **DRY**: Funções utilitárias redundantes de comentários, caminhos ou conversões foram consolidadas como métodos estáticos ou de instância em classes auxiliares especializadas (ex: `DependencyScanner.stripComments`).
- **TypeScript Strict Safety**: Utilização de tipos estritos, uniões e interfaces para validação de fluxos e prevenção de erros em tempo de compilação. O `tsconfig.json` ativa tanto `strict: true` quanto `noUncheckedIndexedAccess: true` — todo acesso indexado (`arr[i]`, `record[k]`, capture group `match[N]`) é tipado `T | undefined` e exige guarda (`??` default, early-return, ou destructuring + `assert.ok` em testes). Convenções detalhadas vivem em `typescript.mdc`.
- **AST-First Analysis (AST-First)**: Todo o processamento de linguagem, validação estática de código (como diagnósticos/linter) e análise de generics devem ser baseados exclusivamente no parser e na AST central da linguagem (`CompilationUnit`/`LanguageProcessor` e subclasses de `ASTWalker`), em vez de análise baseada em regex sobre texto bruto. Análise via regex é estritamente proibida para inferir estruturas gramaticais, variáveis, tipos ou fluxo de controle. Diretivas de comentário (ex: `' data7:disable-line`) são a única exceção permitida para escaneamento de texto bruto.

---

## 4. Regras de Negócio e Lógica dos Componentes

### 4.1. Resolução de Escopo e Linter (Advanced Diagnostics)

O linter realiza validação semântica em duas etapas:

1. **Regra de Visibilidade**:
   - Resolução local: Contexto do Método -> Classe -> Namespace Ativo.
   - Resolução global: Tipos primitivos (`String`, `Integer`, etc.), classes globais (`THTTP`, `TObject`, `TJSONObject`, `TJSONArray`) e declarações presentes na unidade `Principal.bas`.
   - Se o tipo referenciado não pertencer ao escopo local ou global, ele **deve** pertencer a um módulo cujo namespace foi explicitamente importado através de um comando `Imports NomeDoNamespace` no cabeçalho do arquivo, ou ser invocado via notação qualificada direta (`ModuloNamespace.TipoClasse`).
   - Caso contrário, o linter reportará um erro `missing-import` de falta de importação.
2. **Auto-Importação no Autocomplete**:
   - Ao acionar autocomplete (Ctrl + Espaço) sobre um tipo ausente do arquivo, o provedor exibe os namespaces correspondentes. Ao selecionar um item, a extensão insere automaticamente o comando `Imports Namespace` no topo do arquivo `.bas`.
3. **Ações Rápidas (Quick Fixes)**:
   - Se o linter reportar um erro `missing-import`, a extensão sugere correções rápidas (Code Actions) para incluir a declaração `Imports` necessária.
   - O linter anexa um payload estruturado (`MissingImportPayload`) em `Diagnostic.data` com o namespace a importar; o `code-actions.ts` lê o payload em vez de fazer regex sobre a mensagem localizada.

### 4.4. Códigos canônicos de diagnóstico (`src/diagnostics/diagnostic-codes.ts`)

Reservados em `kebab-case` e usados como valor de `Diagnostic.code`. Adições novas devem ser documentadas aqui antes de qualquer uso no código. Cada código tem um payload tipado opcional (`MissingImportPayload`, `UnusedImportPayload`, `ModuleNotFoundPayload`, `ModuleNotDeclaredPayload`, `UnknownMemberPayload`) anexado a `Diagnostic.data` para que o `D7BasicCodeActionProvider` aplique correções sem reparsear a mensagem.

**Regras Fundamentais para Diagnósticos e Quickfixes:**

1. **Supressão via Comentário**: Todo diagnóstico gerado pela extensão deve fornecer uma opção para desabilitar o aviso/erro por meio de comentários, tanto localmente na linha afetada (`' data7:disable-line <code>`) quanto de forma global para todo o arquivo (`' data7:disable <code>`).
2. **Correção em Massa (Bulk Quickfixes)**: Qualquer diagnóstico que declare uma correção rápida (Quickfix) do tipo texto ou comando deve possuir também uma opção correspondente para ser aplicada em massa em todas as ocorrências daquele mesmo problema no arquivo ativo (ex: "Importar todas as dependências em falta neste arquivo", "Remover todos os imports duplicados/não utilizados neste arquivo").
3. **Inferência Ativa de Soluções**: Ao desenhar ou implementar um novo código de diagnóstico, o agente responsável deve tentar inferir uma correção algorítmica/sintática e consultar o usuário sobre sua inclusão na forma de um novo Quickfix.

- `missing-import` — um tipo referenciado pertence a um namespace ausente da seção `Imports` do arquivo.
- `unused-import` — uma diretiva `Imports` conhecida pelo workspace ou pela System Library não é referenciada pelo restante do arquivo.
- `duplicate-import` — a mesma diretiva `Imports` foi declarada mais de uma vez no cabeçalho.
- `module-not-found` — um namespace referenciado por `Imports` ou nome qualificado não existe nem no workspace, nem no repositório privado, nem na System Library.
- `module-not-declared` — um módulo existe no repositório privado mas não foi adicionado a `data7.json#dependencies`.
- `unknown-member` — um acesso `obj.X` ou `Me.X` referencia um membro inexistente no tipo resolvido. O payload pode incluir até 3 sugestões "Você quis dizer…?" calculadas por Levenshtein.
- `private-member-access` — um acesso `obj.X` referencia um membro `Private` declarado fora da classe atual.
- `event-signature-mismatch` — um handler atribuído a `obj.OnXxx` tem aridade incompatível com a do delegate declarado pela propriedade (ex.: `TNotifyEvent` espera 1 parâmetro). Cópia de evento (`me._nativeOnChange = me._control.OnChange`) não é tratada como handler e não usa um `Sub OnChange` homônimo de outro namespace.
- `unsupported-member` — o membro acessado em `obj.X` ou `Me.X` está declarado na System Library, mas marcado com `isUnsupported=true` porque o compilador Data7 não traduz aquele membro do autocomplete original (TMS/DevExpress). Emite _Warning_ (não _Error_) para que o usuário possa avaliar a substituição sem bloquear o build local.
- `not-enumerable` — o operando à direita de `In` em `For Each <var>[ As <Tipo>] In <expr>` resolve para um tipo que não expõe `Count`/`Length` mais um acessor inteiro. O `Builder` deixaria a linha intacta no `.7proj` (gerando erro em runtime do executor), por isso emitimos _Warning_ no editor com o payload `NotEnumerablePayload` (`{ code, typeName }`).
- `unknown-suppression-code` — uma diretiva `' data7:disable-line <code>` ou `disable-next-line <code>` referencia um código que não existe em `DiagnosticCodes` (typo ou código removido). Emite _Warning_ com payload `UnknownSuppressionCodePayload` (`{ code, suppressedCode }`) — a diretiva permanece no arquivo, mas o usuário descobre que está silenciando nada.
- `invalid-interpolation` — uma string interpolada `$"..."` está malformada (`unterminated-string` / `unterminated-brace` / `empty-expression`). O parser para na primeira falha, preserva o resto da linha, e emite _Warning_ com payload `InvalidInterpolationPayload` (`{ code, reason }`). O Builder seguirá a mesma análise via `src/utils/interpolation.ts` — diagnóstico no editor e falha no build são sempre coerentes.
- `ternary-context-unsupported` — um ternário `cond ? a : b` foi usado fora do RHS de um assignment (em `Print`, `Return`, argumento de chamada, etc.). O transpilador só consegue expandir o ternário para o bloco multi-linha `If/Then/Else/End If` quando o target da atribuição é claro; outros contextos exigiriam restruturação do código circundante. Emite _Warning_ com payload `TernaryContextUnsupportedPayload` (`{ code, context }`).
- `unknown-template` — um uso genérico `Foo<Bar>` referencia um nome `Foo` que não corresponde a nenhum template `Class T<T>` / `Delegate <T>` / `Sub Foo<T>` declarado no projeto. Emite _Warning_ — o build vai falhar no compilador nativo porque a sintaxe `<...>` nunca é removida.
- `generic-arity-mismatch` — `Foo<A, B>` foi escrito mas o template `Foo<T>` declara aridade diferente. Emite _Warning_.
- `duplicate-template` — o mesmo nome de template (`Class TList<T>`) foi declarado mais de uma vez no projeto; a monomorfização escolhe arbitrariamente uma das versões. Emite _Warning_.
- `class-generic-method-unsupported` — histórico: o pipeline textual não reescrevia método genérico dentro de classe. O monomorfizador AST e o linter passam a tratar `Sub Foo<T>` / `Shared Function Exists<T As TTable>` em classe; o código permanece no enum para warnings de build antigos. Emite _Warning_ só quando a engine AST estiver com o guard legado ligado.
- `flat-name-collision` — dois templates diferentes produziriam o mesmo flat name após monomorfização (ex.: `Sub Foo<T>` + `Sub Foo_Integer` declarado manualmente). Emite _Warning_.
- `instantiation-limit-exceeded` — o pipeline gerou ≥ 10.000 instanciações monomórficas distintas (geralmente um caso de recursão infinita como `TList<TList<TList<...>>>`). A expansão aborta para evitar explosão de memória. Emite _Warning_.
- `generic-constraint-violated` — o argumento de tipo não é o constraint nem um subtipo (`TList<Integer>` com `T As TEnum`, ou `Exists<Integer>` com `T As TTable`). Emite _Error_.
- `duplicate-declaration` — um identificador foi declarado mais de uma vez no mesmo escopo ou conflita com uma declaração em outro escopo público e acessível (membro da classe, tipo do namespace, namespaces importados ou globais do sistema). Globais de `Principal.bas` não conflitam consigo mesmos (comparação de arquivo via `isSameFileUri`, não pela string da URI). Em classes, `Shared` e instância compartilham a mesma tabela de nomes: campo/propriedade e método com o mesmo nome colidem; overloads de método são aceitos quando a sequência de tipos dos parâmetros difere **ou** a aridade genérica difere (`Exists(pWhere)` vs `Exists<T As TTable>(pWhere)`). Assinatura idêntica (mesmos parâmetros e mesma aridade genérica) → _Error_. O tipo de retorno pode divergir entre overloads (ex.: `First() As T` e `First(n) As TTList<T>`). Emite _Error_.
- `instance-member-access-on-type` — tentativa de acessar um membro não estático/shared diretamente no tipo (classe/estrutura). Shared da classe base é válido no nome do tipo derivado (`TTestPedido.Exists<TTestPedido>(...)` resolve o `Shared Function Exists<T>` de `TTable`). Emite _Error_.
- `sub-used-as-function` — um método `Sub` (ou procedimento sem retorno) foi usado em uma expressão ou atribuição que espera um valor. Emite _Error_.
- `unknown-symbol` — referência a um símbolo (variável, constante, método) inexistente no escopo atual. Membros de instância de classe usados sem qualificação no escopo global do arquivo (fora de métodos) também são reportados. Emite _Error_.
- `loose-type-statement` — declaração de nome de tipo solto/avulso sozinho em uma linha de código. Emite _Error_.
- `call-parentheses-mismatch` — chamada de método/procedimento violando as regras estritas de parênteses (por exemplo, chamar funções com parâmetros ou subs com >1 parâmetro sem parênteses). Também emite _Warning_ opcional para chamadas finais sem argumentos escritas sem `()`, com Quick Fix determinístico para inserir os parênteses. Emite _Error_ para violações obrigatórias (incluindo mismatch de aridade/assinatura). **Mismatch de aridade não leva Quick Fix** — o payload de edição só existe para os casos de parênteses ausentes / estilo sem `()`.
- `chained-global-function-assignment` — atribuição direta a partir de cadeia iniciada por função global, como `x = CreateObj().Value()`, que o compilador Data7 pode rejeitar. Emite _Warning_ recomendando armazenar o retorno da função em variável temporária antes de acessar membros.
- `declaration-parentheses-mismatch` — declaração de método/procedimento sem parâmetros que omite os parênteses. Emite _Warning_.
- `incomplete-property-body` — uma `Property` foi declarada sem o bloco de acessores exigido (`Get`/`Set` e `End Property`). Data7 não suporta auto-properties de linha única (`Property Nome As String`). Emite _Error_ com payload `IncompletePropertyBodyPayload` (`{ code, propertyName }`).
- `missing-return-type` — uma `Function` ou `Property` omitiu o tipo de retorno (`As <Tipo>`). Emite _Error_.
- `declare-name-parentheses` — instrução `Declare` com `()` imediatamente após o nome (`Declare Function Foo() Lib ...`). Emite _Error_; parâmetros de DLL devem ficar depois de `Lib`/`Alias`, e o Quick Fix remove os parênteses indevidos do nome.
- `missing-mybase-free` — uma classe não possui o método `Sub Free()` ou o método `Sub Free()` não invoca `MyBase.Free()`. Emite _Warning_.
- `function-read-self` — tentativa de ler o valor de retorno usando o nome da própria função dentro de seu escopo. Emite _Error_.
- `invalid-assignment-target` — atribuição de valor a um destino inválido (como atribuir ao nome de outra função que não seja a função/método ou propriedade ativa no escopo atual). Emite _Error_.
- `missing-return-value` — a função pode retornar ou sair sem que um valor de retorno tenha sido definido em todas as ramificações de controle. Emite _Warning_.
- `inline-if-then` — a sintaxe 'If ... Then' inline não é recomendada. Emite _Warning_ sugerindo a conversão para formato de bloco com 'End If'.
- `auto-new-non-default-ctor` — `Dim x As New T` quando o tipo não tem construtor zero-arg, ou `New T(args)` cuja aridade/tipos não casam com o construtor declarado no tipo (`Sub New` no workspace ou `Create`/`New` de instância na System Library). `Exception.Create` aceita uma `String` (e o overload vazio); o padrão C# `New Exception(msg, inner)` é _Error_. Construtores herdados (`TObject.Create`) não participam da checagem quando o tipo declara o seu. Sem Quick Fix (a correção é ajustar os argumentos).
- `namespace-shadow` — uma variável, campo, parâmetro, propriedade ou variável de laço/`Catch`/`Using` reutiliza o identificador de um namespace do workspace ou da System Library (`Dim sql As String` vs `SQL`). O compilador nativo é case-insensitive e passa a resolver `SQL.Command` como membro da local. Emite _Error_ com payload `NamespaceShadowPayload` (`{ code, name, namespaceName, source, declarationKind }`). Sem Quick Fix automático (o nome correto depende do domínio); a correção é renomear o identificador. Suprimível via `' data7:disable-line namespace-shadow`.
- `shared-return-assignment-in-try` — uma `Shared Function` atribui o retorno ao próprio nome (`ExecSqlWithTx = expr`) dentro de `Try`/`Catch`/`Finally`. O compilador nativo trata esse retorno de forma incorreta. Emite _Warning_ com payload `SharedReturnAssignmentInTryPayload` (`{ code, line, startChar, endChar, expressionText, functionName, tempName, tempType, tryStartLine, tryEndLine }`). Quick Fix preferido: trocar por `Return <expr>`. Alternativa: `Dim _result` antes do `Try`, atribuir na linha e `FunctionName = _result` depois do `End Try`. Funções de instância no `Try` não disparam este código (`return-assignment-in-catch` continua só no `Catch`). `Return` nesse contexto não emite `return-unrecommended`. Suprimível via `' data7:disable-line shared-return-assignment-in-try`.
- `qualified-private-shared-access` — um campo ou método `Private Shared` é acessado com o nome da classe (`TTable._tplReady`) de dentro da própria classe. O compilador nativo só aceita o identificador simples (`_tplReady`). Emite _Error_ com payload `QualifiedPrivateSharedAccessPayload` (`{ code, line, startChar, endChar, className, memberName }`). Membros públicos (`TTable.IsReady()`) continuam válidos com nome qualificado. Quick Fix: remover o prefixo da classe (e bulk no arquivo). Suprimível via `' data7:disable-line qualified-private-shared-access`.
- `null-on-variant` — `NULL` foi atribuído a, ou comparado com, um `Variant` (`If pValue = Null`, `pValue = Null`, `Dim v As Variant = NULL`, argumento `As Variant`). Variant aceita primitivos e `TDateTime` (e objetos como escape hatch) mas nunca `NULL` — o vazio de Variant é `Unassigned`. `NULL` é o sentinela de objeto. Emite _Error_ com payload `NullOnVariantPayload` (`{ code, line, startChar, endChar, usage }`). Quick Fix: substituir `NULL` por `Unassigned` (e bulk no arquivo). Suprimível via `' data7:disable-line null-on-variant`.
- `unused-code` — declaração (classe, método, campo, etc.) sem uso a partir de `Principal`/`Main`, diretivas `@data7:keep*` ou `build.optimization.prune.alwaysInclude`. Usa o motor `analysis/declaration-reachability` (mesmo do prune); as flags `prune.remove.*` controlam quais kinds são reportados. Emite _Hint_ com `DiagnosticTag.Unnecessary` (fade no editor) e payload `UnusedCodePayload`. `Sub New` / `Sub Free` acompanham a classe viva. Suprimível via `' data7:disable-line unused-code`.
- `unreachable-declaration` — código que não pode executar porque o fluxo já retornou/`Exit`/`Throw`, ou porque um condicional constante é sempre falso. Emite _Warning_ (com fade Unnecessary quando aplicável) e payload `UnreachableDeclarationPayload` (`{ code, startLine, endLine }`). Distinto de `unused-code` (declarações nunca referenciadas no grafo do projeto).

Cada código com Quick Fix associado no `D7BasicCodeActionProvider` também oferece opções genéricas de **supressão de diagnóstico** via comentário para a linha atual (`' data7:disable-line <code>`) ou para todo o arquivo (`' data7:disable <code>`). Além disso, ações rápidas que alteram código suportam **correções em massa (Bulk Quickfixes)** aplicáveis a todas as ocorrências daquele mesmo erro no arquivo (ex: "Importar todas as dependências ausentes no arquivo").

Os Quick Fixes disponíveis são:

- `missing-import` → "Importar X" (e bulk "Importar todos em falta")
- `unused-import` / `duplicate-import` → "Remover Imports X" (e bulk "Remover todos os imports duplicados ou não utilizados")
- `module-not-declared` / `module-not-found` → "Instalar módulo X…" (dispara `data7.installModule`, e bulk "Instalar módulos ausentes")
- `unknown-member` → até 3 ações "Você quis dizer Y?" que substituem o nome no lugar (e bulk correspondente).
- `unsupported-member` → sem Quick Fix direto para substituição semântica (pois depende do contexto), mas oferece bulk para comentar todas as linhas ou suprimir os avisos no arquivo.
- `not-enumerable` → sem Quick Fix (a substituição depende da forma de iteração que o usuário pretende — converter para `For i = 0 To ... - 1` ou mudar o tipo do operando). Apenas o warning é exibido.
- `unknown-suppression-code` → sem Quick Fix. Apenas o warning é exibido.
- `invalid-interpolation` → sem Quick Fix. Apenas o warning é exibido.
- `ternary-context-unsupported` → sem Quick Fix. Apenas o warning é exibido.
- `call-parentheses-mismatch` → "Adicionar parenteses '()' na chamada" apenas para chamadas finais sem argumentos (ou wrap de argumentos sem `()`), com bulk gerado automaticamente a partir das correcoes unitarias deterministicamente editaveis. Mismatch de aridade/assinatura **não** oferece esse Quick Fix.
- `unreachable-declaration` → "Comentar bloco inalcançável" (e bulk no arquivo).
- `unused-code` → "Remover declaração não usada" (e bulk "Remover todas as declarações não usadas (projeto) neste arquivo").
- `chained-global-function-assignment` → sem Quick Fix. Apenas o warning é exibido porque a correcao exige introduzir uma variavel temporaria com tipo/escopo escolhido pelo usuario.
- `return-assignment-in-catch` → "Substituir atribuição de retorno por Return" (e bulk no arquivo).
- `shared-return-assignment-in-try` → "Substituir atribuição de retorno por Return" (preferido, e bulk no arquivo) ou "Atribuir a uma temporária e retornar após o End Try".
- `qualified-private-shared-access` → "Acessar \"X\" sem o nome da classe" (e bulk no arquivo).
- `null-on-variant` → "Substituir NULL por Unassigned" (e bulk no arquivo).
- `unknown-template`, `generic-arity-mismatch`, `duplicate-template`, `class-generic-method-unsupported`, `flat-name-collision`, `instantiation-limit-exceeded`, `duplicate-declaration` → sem Quick Fix (correções dependem da estrutura do template/uso; o usuário ajusta manualmente).

### 4.2. Compilação (`Builder`)

- Executa a concatenação e validação do projeto `.bas` empacotando-o no arquivo XML final `.7proj`.
- Remove comentários excedentes, realiza escape de caracteres especiais XML (`&`, `<`, `>`, etc.) e gera GUIDs exclusivos de projeto.
- Antes do strip/minify, aplica `SugarTranspiler.transpile` em cada `.bas` (Principal, módulos de `src/` e dependências em `data7_modules/`), expandindo a sintaxe `For Each ... In ... Next` em `For __idx = 0 To <src>.Count - 1` + um `Dim` sintético do elemento. Tipos inválidos (sem `Count`+indexador) ficam intactos no XML final e geram um `logger.warn` rastreável no OutputChannel `Data7`. O round-trip Builder ↔ Decompiler permanece idempotente para fontes nativas; para fontes sugaradas o `Decompiler` devolve a forma expandida. Arquivo script (sem `Sub`/`Class`) não reempacota `Imports` já presentes: o wrap `__syntheticMethod` deixa as diretivas no topo da unidade, e usos genéricos só em comentário não geram `Imports` extra.

### 4.3. Descompilação (`Decompiler`)

- Realiza o inverso do Builder: lê o XML de um arquivo `.7proj` e gera a árvore de arquivos individuais `.bas` na estrutura física do projeto.

---

## 5. Estrutura do Diretório de Código (Src)

> A organização interna do `src/` segue **capability-oriented folders** (Pattern B, mirroring `microsoft/vscode-python`) com uma fatia de **domain folder** para o tooling de projeto (Pattern C, mirroring `microsoft/vscode-pull-request-github`). Cada pasta abaixo representa uma camada no grafo de dependências (do leaf para o topo: `util`/`system-library` → `infra` → `analysis` → `diagnostics`/`project` → `providers`/`services` → `extension`). As fences são enforced em `eslint.config.mjs` (`no-restricted-imports` por folder) e documentadas em `.cursor/rules/governance.mdc` § "Architectural enforcement".

### 5.1. Entry point (`src/extension.ts` + `src/commands.ts`)

- `src/extension.ts`: orquestrador da ativação. `activate()` chama, nesta ordem, `initLogger(context)`, `RepositoryService.initialize(context)`, `registerWorkspaceListeners(context)`, `registerCommands(context)`, `registerLanguageProviders(context)`, e os bootstrap de `DiagnosticService` / `ActivationService`. Não exporta lógica de negócio. Eventos de rename/delete apenas mantêm o índice; não recompilam o `.7proj` automaticamente.
- `src/commands.ts`: declara `registerCommands(context)` — uma única tabela `Array<[CommandId, handler]>` mapeada para `vscode.commands.registerCommand`. Consome `COMMAND_IDS` de `infra/constants` para manter typos fora do escopo do compilador.
- `src/providers/registration.ts`: declara `registerLanguageProviders(context)` — todos os 13 `vscode.languages.register*Provider` em um único arquivo, único lugar do projeto que importa todos os providers ao mesmo tempo (exceção arquitetural explícita em `eslint.config.mjs`).

### 5.2. Infraestrutura compartilhada (`src/infra/`)

Leaf da árvore de dependências. Não importa nada de outras pastas de `src/`.

- `src/infra/logger.ts`: `OutputChannel` único `"Data7"` consumido por toda a extensão. Substitui qualquer `console.*` em código de produção.
- `src/infra/configuration.ts`: Snapshot tipado das chaves `data7.*` declaradas em `package.json#contributes.configuration`. Exporta também `resolveDiagnosticSeverity` (que aplica overrides do usuário) e `isExcluded` (que respeita `data7.exclude`).
- `src/infra/constants.ts`: Constantes canônicas compartilhadas — `CONFIG_NAMESPACE` (`"data7"`), `DIAGNOSTIC_SOURCE` (`"data7"`), `PROJECT_CONFIG_FILENAME` (`"data7.json"`), `LANGUAGE_IDS` (`d7basic`, `data7project`) e `COMMAND_IDS` (todos os 15 IDs `data7.*` contribuídos pelo `package.json`). Importadas como `import { LANGUAGE_IDS, COMMAND_IDS } from "../infra/constants"` em todos os call sites — typos em IDs falham na compilação em vez de virarem dead code.
- `src/infra/extension-paths.ts`: Single source of truth para paths persistentes da extensão. Expõe `getRepoBasPath()` consumido tanto por `services/repository-service` (dono da escrita) quanto por `analysis/module-resolver` (consumidor read-only). `initializeExtensionPaths(context)` é chamado em `extension.ts#activate`. Fallback para `~/.data7_extension/repository` quando rodado fora do extension host (testes).

### 5.3. Análise estática (`src/analysis/`)

Módulos puros (sem registro de provider) consumidos por providers, diagnostics e services.

- `src/analysis/symbol-indexer.ts`: Indexador de arquivos `.bas` em segundo plano para o Workspace e parser de símbolos (`SymbolParser`, `WorkspaceSymbolIndexer`). Expõe `getAllFileSymbols()` para providers de busca workspace-wide (Reference, Rename). Acumula o delta de cada arquivo em um `FileChangeSet` (`recordChange` / `takeChangeSet` / `restoreChangeSet`) que só é fechado quando a propagação o consome, e invalida caches em duas camadas: edição de corpo derruba apenas as entradas do arquivo editado; mudança de API ou de namespace limpa tudo. As instanciações planas de genéricos (`TList_Integer`) são reexpandidas sob demanda quando o template chega ao índice depois do uso.
- `src/analysis/dependency-scanner.ts`: Analisador estático de dependências de Imports (`DependencyScanner`). Dono canônico de `stripComments`.
- `src/analysis/type-resolver.ts`: Resolução compartilhada de tipo de variável, classe qualificada e membros herdados (`TypeResolver`). Único módulo onde providers e linter consultam o catálogo de símbolos. `ClassResolutionContext` (arquivo ativo, namespace e `Imports`) orienta `findClassSymbol` quando há homônimos workspace/`core_modules`. `findParentClassSymbol` resolve `Inherits` não qualificado usando namespace local e `Imports` do arquivo declarante antes de homônimos da System Library; `findClassSymbol` prefere classes workspace válidas quando o nome simples colide com tipos nativos (ex.: `Control` workspace vs `TEditLink.Control`). `findMember` cacheia apenas por identidade da classe resolvida, não por nome simples ambíguo. Arrays nativos `Dim campo(n) As T` suportam indexação com parênteses `campo(i)`, invocação encadeada de delegates `campo(i)(args)` e membro `.Length`. `areDelegateSignaturesCompatible` aceita delegates com mesma lista de parâmetros mesmo quando os nomes dos tipos delegate diferem (`FindDelegate` vs `FindDel`). Subclasses workspace são aceitas onde o parâmetro declara o tipo base (`TEnum` → `BaseItem`).
- `src/analysis/analysis-host.ts`: Fronteira de ambiente (`AnalysisHost`) — documentos abertos, pastas do workspace, `fs` (sync + async) e log. `installAnalysisHost` / `getAnalysisHost`; implementações `createVscodeAnalysisHost` (extension host), `createNodeAnalysisHost` (CLI/MCP/testes) e `createLspAnalysisHost` em `packages/data7-lsp`.
- `packages/data7-lsp/`: Language Server Protocol (`@data7/lsp`). Processo stdio que reinstala o `AnalysisHost`, indexa o workspace e publica diagnósticos. Ativado pela extensão quando `features.diagnostics.useLanguageServer` é `true` (default `false`). Com a flag ligada, o Language Client é o **único** publicador do painel Problems (`diagnosticCollectionName: data7-lsp`); o `DiagnosticService` local não grava na collection `data7` (evita entradas duplicadas ao abrir um arquivo após lint de workspace). Ver `docs/rfcs/LSP-001-language-server.md`.
- `src/analysis/analysis-program.ts`: Orquestrador incremental (`AnalysisProgram`) que mantém um `FileSnapshot` **imutável** por arquivo (conteúdo, versão, hash, AST, bind e último check). Recebe ou herda o `AnalysisHost` ativo. `update` é o único ponto de entrada de edição; `closeDocument` libera memória mantendo o arquivo indexado, `deleteFile` o remove do índice e `renameFile` faz a troca atômica. Resultados de check são publicados atomicamente (guarda de versão + hash), nunca escritos no snapshot em uso, e o consumidor é avisado por `onCheckCompleted`.
- `src/analysis/check-scheduler.ts`: Fila de prioridade (`active` > `visible` > `open` > `dependent` > `transitive` > `background`) com driver de idle. Processa fatias de ~15 ms, cede o event loop entre elas, é interrompida por digitação, tem capacidade máxima com despejo do nível mais baixo e reenfileira trabalho cancelado.
- `src/analysis/file-snapshot.ts`: Contrato do `FileSnapshot` e da `AnalysisPriority`.
- `src/analysis/member-cache.ts`: Cache de resolução de membros que sabe qual arquivo declarou cada entrada, permitindo invalidar só o arquivo editado quando a mudança não altera API.
- `src/analysis/workspace-dependency-graph.ts`: Grafo reverso namespace → arquivos. Suporta múltiplos declarantes do mesmo namespace e expõe `getTransitiveDependents` para propagação completa de lint.
- `src/analysis/declaration-reachability/parse-cache.ts`: Memoização dos parses da análise de alcançabilidade, que roda sobre o projeto inteiro em cada ciclo de `unused-code`.
- `src/analysis/module-resolver.ts`: `resolveNamespaceFile(indexer, namespace)` — resolve `Imports MyModule` → caminho do `.bas` que declara o namespace. Procura primeiro no workspace (via indexer), depois no repositório privado (via `infra/extension-paths`). Consumido por `providers/document-link-provider`.

### 5.4. Linter e diagnósticos (`src/diagnostics/`)

- `src/diagnostics/diagnostics.ts`: Fachada do `DiagnosticsLinter` e walker AST de contexto. O walker implementa `RuleContext`, mantém escopos/estado ativo e executa uma pipeline única de rules; novas validações semânticas devem viver em `src/diagnostics/rules/`, não no orquestrador.
- `src/diagnostics/rules/`: Rules especializadas para imports, membros/chamadas, tipos/atribuições, fluxo/declarations, arrays/indexadores e ciclo de vida (`MyBase.New`/`MyBase.Free`). Cada rule recebe o mesmo `RuleContext` e emite os payloads canônicos para Quick Fixes.
- `src/diagnostics/diagnostic-codes.ts`: Tabela canônica dos `DiagnosticCode` e payloads tipados consumidos por Problems, Quick Fixes, exemplos e MCP.

### 5.5. Tooling de projeto (`src/project/`)

- `src/project/builder.ts` e `src/project/decompiler.ts`: Compilador e descompilador de projetos.
- `src/project/project-metadata.ts`: Tipos compartilhados (`ProjectMetadata`, `VirtualFolder`, `ModuleMetadata`) consumidos por `builder` e `decompiler`.

### 5.6. Language Server Providers (`src/providers/` — 13 arquivos)

- `src/providers/completion-provider.ts`: Autocompletação (`D7BasicCompletionProvider`). Reexporta `TypeResolver` apenas para compatibilidade retroativa.
- `src/providers/hover-provider.ts`: Visualização rápida de assinaturas e preview de declarações (`D7BasicHoverProvider`).
- `src/providers/signature-provider.ts`: Dicas de parâmetros de chamadas de métodos (`D7BasicSignatureHelpProvider`).
- `src/providers/definition-provider.ts`: Navegação Go to Definition (`D7BasicDefinitionProvider`).
- `src/providers/document-symbol-provider.ts`: Hierarquia Namespace > Class > Method usada pelo Outline, breadcrumbs e sticky-scroll (`D7BasicDocumentSymbolProvider`).
- `src/providers/workspace-symbol-provider.ts`: Busca de símbolos por workspace para `Ctrl+T` (`D7BasicWorkspaceSymbolProvider`).
- `src/providers/folding-provider.ts`: Folding semântico de `Namespace`/`Class`/`Sub`/`Function`/`If`/`For`/`While`/`Try`/`#Region`/`Imports` (`D7BasicFoldingRangeProvider`).
- `src/providers/reference-provider.ts`: Find All References com varredura whole-word em todo o workspace (`D7BasicReferenceProvider`).
- `src/providers/rename-provider.ts`: Rename Symbol limitado a classes, structures, namespaces, methods, delegates e Declare Sub/Function (`D7BasicRenameProvider`).
- `src/providers/document-link-provider.ts`: Torna `Imports MyModule` clicável (`Ctrl+click`) para abrir o arquivo do módulo (`D7BasicDocumentLinkProvider`). Delega 100% da resolução para `analysis/module-resolver.ts` — não importa `services/`.
- `src/providers/registration.ts`: `registerLanguageProviders(context)` agrupando os 13 `vscode.languages.register*Provider`. Único arquivo da pasta autorizado pelo override `data7/providers-registration-exception` a importar todos os providers ao mesmo tempo.
- `src/providers/formatter.ts`: Embelezamento de código (`D7BasicFormattingProvider`, `CodeFormatter`). O formatter combina pilha de blocos com contexto lexical de expressão para preservar indentação de chamadas/cadeias multiline, lambdas VB-like em argumentos, arrays literais, continuation `_` e linhas terminadas em `.`, sem depender de diagnósticos para decidir a formatação. Antes de indentar, uma fase lexical normaliza lambdas de bloco coladas a chamadas (`Metodo(Sub(...)` / `Metodo( Sub(...)`) para a forma canonica multiline, evitando que um `End Sub`/`End Function` interno feche o metodo externo por engano.
- `src/providers/code-actions.ts`: Quick Fixes para todos os 9 códigos de diagnóstico + Source actions (`source.organizeImports` e `source.fixAll.data7`) (`D7BasicCodeActionProvider`). Importa apenas os tipos canônicos de `src/diagnostics/diagnostic-codes.ts`.
- `src/providers/semantic-tokens-provider.ts`: Coloração semântica (classe/namespace/método/propriedade/evento/variável) baseada nos símbolos resolvidos (`D7BasicSemanticTokensProvider` + `D7BasicSemanticTokensLegend`).

### 5.7. Camada de Serviços (`src/services/`)

- `activation-service.ts` — orquestração de ativação: bootstrap de workspace, status-bar dinâmico (nome do projeto + contagem de deps + erros), detecção/notificação de `.7Proj` ao abrir/visualizar (com rastreamento `promptedFiles` para evitar duplicados), `resolveProjectFilePath`, `openParentFolder`.
- `project-service.ts` — resolução do projeto ativo, abertura/criação de projetos, validação da conexão de banco.
- `build-service.ts` — comandos de build/run/openInDevStudio. Todo `child_process` usa `spawn` com array de argumentos (sem shell-injection).
- `dependency-service.ts` — detecção, sync e instalação de dependências do `data7.json`.
- `repository-service.ts` — gestão do repositório privado de módulos com path-safety e Workspace Trust.
- `diagnostic-service.ts` — registro do `DiagnosticCollection`, debounce de refresh e cache por workspace.
- `docs-service.ts` — integração VS Code: comandos `data7.generateSystemLibraryDocs` (escreve arquivos em pasta escolhida) e `data7.injectSystemLibraryDocs` (insere bloco delimitado em `AGENTS.md` idempotentemente). O motor puro (`DocsGenerator`) vive em `src/system-library/docs-generator.ts` (ver §5.8).

### 5.8. System Library (`src/system-library/`)

- `src/system-library/`: Coleção dos símbolos nativos do ERP Data7 organizados por subpastas (`Forms/`, `Globals/`, `IO/`, `Net/`, `SQL/`, `Drawing/`, `Collections/`, `Environment/`, `System/`, `System.Classes/`, `XML/`, `Primitives/`, `Data7/`) e validados com tipagem rígida.
- `src/system-library/index.ts`: Agregador de `SYSTEM_SYMBOLS` + lookup indexes em O(1) (`lookupSystemByName`, `lookupSystemByContainer`, `lookupSystemClassByName`, `lookupSystemNamespaceOrClassByName`). É o arquivo resolvido por `import { ... } from "../system-library"` em todos os call sites.
- `src/system-library/types.ts`: Define `SystemContainer` — união estrita de todos os containerNames válidos.
- `src/system-library/symbol-helpers.ts`: DSL semântica centralizada que elimina o boilerplate dos arquivos `*.ts` que descrevem classes, namespaces e enums nativos. Expõe `buildClassSymbols` (classe/`structure` + `properties`/`methods`, com suporte a `indexed-property`, `overloads`, `variadicParameters`, `isUnsupported`), `buildNamespaceSymbols` (namespace + funções/constantes/aliases globais), `defineEnum` (tipo enumerado inteiro — `kind: "class"` + um `kind: "variable"` por valor — em uma única chamada, substituindo os estilos legados de `buildEnumVal()` solto, helpers locais tipo `ak()`/`bs()` e literais manuais), `buildGlobalFunctions` (funções globais sem namespace, ex. `CStr`/`Print`), `param()` (atalho para `ParameterInfo`) e as constantes `SYSTEM_RANGE`/`SYSTEM_URI`/`UNSUP_NOTE`. Nenhum arquivo de símbolos deve declarar `range` local ou reimplementar esses builders — sempre importar daqui.
- `src/system-library/docs-generator.ts`: `DocsGenerator` — gerador puro (sem `vscode`) de Markdown por namespace da System Library, com hash determinístico de snapshot, cross-links entre tipos e cadeia de herança expandida em cada classe. Consumido por `services/docs-service.ts` (wrapper VS Code) e por `scripts/generate-system-library-docs.js` (CLI/CI). Vive aqui (não em `services/`) porque é uma função pura sobre `SYSTEM_SYMBOLS` — pertence ao domínio da System Library.
- Aliases auxiliares: `Globals/_event-types.ts` (delegates VCL — `TDragDropEvent`, `TCanResizeEvent`, `TMouseWheelEvent`, …) e `SQL/_aliases.ts` (tipos FireDAC — `TFDDataSetEvent`, `TFilterOptions`, `TDataSetNotifyEvent`, …) declaram os tipos referenciados como `type:` em propriedades das classes principais.

### 5.9. Utilitários (`src/utils/`)

Leaf da árvore de dependências. Cada helper é uma função pura sem registro VS Code. Os módulos `symbol-kind.ts` e `format-helpers.ts` importam **type-only** de `src/analysis/symbol-indexer` (`SymbolInfo`/`ParameterInfo`); nenhum outro util importa de pastas internas.

- `src/platform/vscode-api.ts`: Adapter puro para a pequena superficie de VS Code consumida pelo core (`Uri`, `Range`, `Diagnostic`, `workspace`, `window`, `commands`). O core importa este adapter, nunca `vscode` diretamente; `packages/data7-vscode/src/extension.ts` instala a API real durante `activate`, enquanto CLI/MCP usam a implementacao standalone.
- `src/utils/xml-helpers.ts`: Único módulo que instancia `fast-xml-parser`. Exporta `parseProjectXml`, `escapeXml`, `decodeHtmlEntities` e helpers de narrowing.
- `src/utils/guid.ts`: Wrapper sobre `crypto.randomUUID()` no formato GUID do Data7.
- `src/utils/path-safety.ts`: Validação anti path-traversal (`safeJoinInside`, `isSafeSegment`).
- `src/utils/debounce.ts`: Helpers `debounce` e `debounceKeyed` consumidos pelo `DiagnosticService`.
- `src/utils/regex-helpers.ts`: `escapeForRegex(s)` — escape de literais para `RegExp`, consumido pelos providers de Reference/Rename/DocumentLink.
- `src/utils/symbol-kind.ts`: `mapSystemKindToVsCode(s)` — mapeamento canônico `SymbolInfo.kind` → `vscode.SymbolKind`, reusado por DocumentSymbol e WorkspaceSymbol providers.
- `src/utils/format-helpers.ts`: `formatParameter(p)` / `formatParameterList(params)` — renderização canônica de assinaturas de parâmetro em Data7 Basic, reusada por hover-provider e docs-generator.
- `src/utils/primitive-types.ts`: `PRIMITIVE_TYPES` — set canônico de nomes de tipos primitivos/globais usado pelo linter e pelo audit script.
- `src/utils/code-stripper.ts`: `stripCommentsAndStrings(text)` — apaga comentários **e** conteúdo de strings literais preservando colunas; usado pelo RenameProvider para não rewriter identificadores dentro de `"..."`.
- `src/utils/suppression-comments.ts`: Extração de comentários `' data7:disable-line` consumidos pelo linter para suprimir diagnósticos linha-a-linha.

### 5.10. Testes (`src/test/`)

Suíte de testes automatizados unitários e de integração da extensão (**771 asserções em 106 suites distribuídas por 42 arquivos**, organizados em subpastas funcionais que espelham `src/`).

**Estrutura:**

- `_setup/` — `vscode-mock.ts` (override de `require('vscode')`) e `global-hooks.ts` (`beforeEach` único reseta indexer + mock workspace).
- `_helpers/` — `mock-doc.ts` (`createMockDoc`, `pos`, `refContext`, `foldingContext`, `registerOpenDocument`, `resetMockWorkspace`, `noopToken`), `temp-dir.ts` (`withTempDir` async + sync), `assertions.ts` (`expectDiagnostic`, `expectNoDiagnostic`, `expectEdit`, `expectMembers`), `fixtures.ts` (`loadFixture`).
- `providers/` — 1 arquivo por provider (`completion`, `hover`, `definition`, `signature`, `code-actions`, `formatter`, `document-symbol`, `workspace-symbol`, `folding`, `document-link`, `reference`, `rename`, `semantic-tokens-provider`).
- `services/` — 1 arquivo por service exercitado (`activation-service`, `docs-generator`, `docs-service`, `project-service`).
- `system-library/` — `instrucao-coverage.test.ts` (varre cada `instrução.txt` em `docs/Documentação Data7/`) e `new-containers.test.ts`.
- `utils/` — 1 arquivo por helper (`regex-helpers`, `format-helpers`, `primitive-types`, `code-stripper`, `path-safety`, `symbol-kind`, `suppression-comments`).

**Convenções:**

- Cada arquivo abre com `import './_setup/global-hooks'` para registrar o `beforeEach` global.
- Testes agrupados por `describe()` por feature (`Subject - sub-feature`) e nomeados no formato `verb expected when condition`.
- Padronizado para `import { strict as assert } from 'node:assert'`.
- Mock de `TextDocument` exclusivamente via `createMockDoc` (DRY).
- Tempdirs via `withTempDir(async (dir) => ...)` (cleanup garantido).
- `as any` minimizado para < 20 ocorrências via helpers `pos`, `refContext`, `foldingContext`.

### 5.11. Scripts auxiliares (`scripts/`)

- `audit-system-library.js` — auditoria que falha com exit code ≠ 0 quando encontra: descrições stub, eventos `OnXxx: Variant`, `inheritsFrom` órfão, ou tipos desconhecidos.
- `generate-system-library-docs.js` — wrapper CLI sobre `DocsGenerator` para regerar `docs/system-library/` no repositório (usado pelo CI).
- `generate-examples-index.js` — regera o índice de `docs/example/README.md` a partir dos headers `@example`/`@demonstrates`/`@diagnostics` de cada `.bas`. Modo `--check` falha com exit code 1 quando o README está fora de sincronia (usado pelo CI). Acessível via `npm run docs:examples` (escrita) e `npm run docs:examples:check` (CI).

### 5.12. Documentação versionada (`docs/`)

- `docs/system-library/` — `README.md` + 1 `.md` por namespace, gerados automaticamente. Cada arquivo carrega o mesmo `Snapshot <hash>` no rodapé para detecção de drift.
- `docs/levantamentos/` — CSVs brutos do autocomplete original do Data7 (TMS/DevExpress/VCL) usados como entrada para popular a System Library. Cada arquivo (ex.: `grid.txt`) lista `Categoria,Nome,Tipo,Suportado` e é a fonte de verdade quando precisamos repopular a definição de uma classe. Mantidos versionados para que mudanças no compilador apareçam como diffs revisáveis.
- `docs/Documentação Data7/` — pasta com a documentação HTML original do ERP organizada por namespace/classe (`Collections/StringList`, `Data7/Report`, `Global/THttp`, `Net/TFTP`, `SQL/Command`, `XML/IXMLNode`, …). Algumas subpastas trazem também um `instrução.txt` (CSV canônico de autocomplete + Suportado, descrito em § 2.5) que serve de fonte para popular a System Library e é verificado em CI por `instrucao-coverage.test.ts`.
- `docs/example/` — exemplos canônicos `.bas` (e mini-projetos) usados como referência humana **e** como fixtures de teste. Layout por feature: `sugar/<sugar-name>/` (For Each, etc.), `diagnostics/<código>/` (1 pasta por `DiagnosticCode`), `builder/<cenário>/`. Cada `.bas` abre com um header padronizado (`' @example`, `' @demonstrates`, `' @diagnostics`, e opcionalmente `' @transpiled-to`, `' @requires`) cujo contrato vive em `docs/example/README.md`. Carregados pelos testes via `loadExample("sugar/for-each/01-...bas")` para evitar drift entre documentação e cobertura.
- `docs/rfcs/` — Architecture Decision Records (ADRs). Convenção e ciclo de vida em [`docs/rfcs/README.md`](docs/rfcs/README.md). A primeira RFC (`MCP-001-mcp-server.md`) é a referência arquitetural do servidor MCP descrito em § 6.
- `docs/mcp/` — manual do usuário final para o servidor MCP: instalação (Cursor / Claude Desktop / Continue), uso rápido, referência de Resources / Tools / Prompts, exemplos práticos e troubleshooting. Excluída do `.vsix` como o restante de `docs/`.

### 5.13. Hygiene e CI (raiz)

- `README.md` — descrição completa para usuários do Marketplace.
- `CHANGELOG.md` — versionamento Keep-a-Changelog.
- `LICENSE` — MIT.
- `.vscodeignore` — exclui `src/`, `.cursor/`, `docs/`, `scripts/`, `node_modules/`, mapas TS, etc. do pacote `.vsix`.
- `.github/workflows/ci.yml` — pipeline GitHub Actions: install → compile → test → audit → generate docs em todos os PRs e push para `main`/`master`.

Para rodar todo o pipeline (compile + lint + format + test + audit + verificação de exemplos) localmente, basta:

```bash
npm run verify
```

Para iterar mais rápido durante o desenvolvimento, use os scripts individuais:

```bash
npm run compile        # compila workspaces em ordem: @data7/core -> vscode-extension-data7 -> @data7/cli
npm run watch          # watch incremental dos tres workspaces + rebundle de extension.js / lint-worker.js (e MCP se o core mudou); usado pelo F5 da Extension Host. O lint de workspace publica na collection local e abre Problems quando há erros (salvo com useLanguageServer).
npm run lint           # ESLint (inclui fences arquiteturais)
npm run format:check   # Prettier --check
npm run test           # compile + node --test out/test/**/*.test.js
node scripts/audit-system-library.js
node scripts/generate-system-library-docs.js   # regera docs/system-library/
node scripts/generate-examples-index.js        # regera docs/example/README.md
node scripts/extract-official-articles.js      # regera out/mcp/data/articles.json
npm run mcp:bundle                              # esbuild → out/mcp/server.bundled.js
```

---

## 6. MCP Server (Model Context Protocol)

A extensão embute um **servidor MCP** stdio que expõe a especificação e o catálogo da linguagem Data7 Basic para agentes de IA externos (Cursor, Claude Desktop, Continue). O binário (`out/mcp/server.bundled.js`, ~2.8 MB após `esbuild`) é copiado de forma idempotente para `context.globalStorageUri/mcp/` na ativação da extensão por `src/services/mcp-service.ts`, de modo que clientes MCP externos podem apontar para um caminho estável que sobrevive a updates da extensão.

A superficie atual: **12 Resources** (`data7://language/<chapter>`, `data7://system-library/<ns>`, `data7://examples/<path>`, `data7://diagnostics/codes`, `data7://idioms`, `data7://real-project/<file>`, `data7://official/<qualifiedName>`, `data7://guide/<slug>`, `data7://modules/catalog`, `data7://modules/{name}/readme`, `data7://meta/snapshot`), **15 Tools** (8 lookup - incl. `data7_list_controls` e `data7_list_modules` - + 5 executable - incl. `data7_install_modules` e `data7_run_project` - + 1 mixed + 1 workspace lint `data7_lint_project`) e **5 Prompts** (`data7_module_skeleton`, `data7_TEnum_pattern`, `data7_array_list_collection`, `data7_typed_recordlist`, `data7_form_skeleton`). Os tools executaveis reusam `SugarTranspiler`, `DiagnosticsLinter`, `ModuleOrchestrator`, `lintWorkspaceProject` e `runData7Project` (`src/workspace/`) diretamente sobre o adapter puro `src/platform/vscode-api.ts` — lendo também `extension-settings.json` da IDE via `--settings` / `DATA7_SETTINGS_PATH`; nao ha mais `installVscodeShim` nem hook de `require("vscode")` no runtime MCP. Sob `--workspace=<path>`, o servidor seed a `WorkspaceSymbolIndexer.createDetached()` para que o linter veja simbolos cross-file (e `data7_lint_project` / `data7_lint_bas({ filePath })` indexam `src/` + `data7_modules/` diretamente do disco sem exigir passagem manual do conteúdo dos `.bas`). Os 167 exemplos oficiais do ERP (extraidos de `docs/Documentacao Data7/**/*.html` por `scripts/extract-official-articles.js` e materializados em `out/mcp/data/articles.json`) sao consultaveis via `data7_get_official_example` e enriquecem `data7_describe_symbol` com signature + descricao + exemplo canonico em uma unica chamada - substituindo a necessidade de injetar 60+ k tokens em `AGENTS.md`.

**Orientacao para agentes (colecoes e namespaces):** o resource `data7://idioms` abre com um preamble de hierarquia de preferencia — para codigo novo, `Dim items[] As T` + sugar `array-list` + generics (`mod_tlist`) antes de `StringList` ou subclasse manual `TTList` com CType/delegates — e com regras obrigatorias de Namespace/Imports: nome `[A-Za-z_][A-Za-z0-9_]*` (sem pontos na declaracao); nunca `Imports` do proprio namespace; imports circulares proibidos (`circular-import`) — reestruturar ou usar `nome_do_namespace.Membro` qualificado. O prompt `data7_array_list_collection` gera o padrao moderno; `data7_typed_recordlist` permanece como fallback legado. `mod_card_grouper` em `data7://real-project/` e referencia historica de telas/dominio, nao de colecoes novas.

Para o objetivo de **criar telas**, o servidor expõe: o capítulo `data7://language/construindo-telas` (idioma de composição de `Forms`: layout `Align`, hierarquia de pais, eventos, ciclo `Show`/`Free`, controles ricos Grid/TextBox/PageControl, extraído do framework real `mod_card_grouper`), os 7 exemplos canônicos `docs/example/forms/` + o mini-projeto buildável `docs/example/builder/tela-cadastro/` (consultáveis via `data7_search_examples`/`get_canonical_example`), o prompt `data7_form_skeleton` (gera o esqueleto de uma tela funcional, layouts `simple`/`header-content-footer`/`list`), a tool `data7_list_controls` (descobre os controles instanciáveis de `Forms` sem carregar o namespace inteiro) e o campo `formUsageHint` em `data7_describe_symbol` (instanciação + posicionamento por `Align` + eventos `On*` para controles `Forms`). A correção do falso-positivo `unknown-template` no operador `<>` (em `src/analysis/generics-analyzer.ts`) garante que o idioma de disparo de evento `If me.OnXEvent <> NULL Then ...` — onipresente em código de tela — não gere mais diagnósticos espúrios.

A pasta de código vive em `src/mcp/` e segue uma fence arquitetural própria (`data7/mcp-isolation` em `eslint.config.mjs`): não pode importar `providers/`, `services/`, `extension`, `infra/configuration`, nem `vscode` direto. As dependências runtime adicionais (`@modelcontextprotocol/sdk` + `zod` como seu peer) são justificadas pela RFC MCP-001 (atualização sancionada em `project_stack.mdc`).

Detalhes arquiteturais em [`docs/rfcs/MCP-001-mcp-server.md`](docs/rfcs/MCP-001-mcp-server.md); manual do usuário em [`docs/mcp/`](docs/mcp/).
