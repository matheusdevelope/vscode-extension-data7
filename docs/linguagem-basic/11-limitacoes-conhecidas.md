# 11 — Limitações conhecidas

> Inventário das limitações da linguagem Data7 Basic — o que **não** existe (e por quê), separando "limitação intrínseca do runtime" de "ainda não implementado".

## Limitações intrínsecas do runtime

Estas são restrições do compilador/runtime do ERP Data7. **Nenhum açúcar do transpiler vai contorná-las** sem suporte explícito do runtime.

### 1. Sem closures com captura

Lambdas inline com captura léxica (estilo TypeScript/C#) **não existem**:

```basic
' TypeScript:
const limit = 100;
list.filter(item => item.valor > limit);  // 'limit' capturado

' Data7: IMPOSSÍVEL escrever assim. Use Delegate nomeado com 'extra As Variant'.
```

**Workaround idiomático**: padrão `extra As Variant` em todas as APIs de ordem superior (vide [06-delegates.md](./06-delegates.md)).

### 2. Sem `async`/`await` / `Promise` / `Task`

Não há concorrência baseada em continuações. As únicas primitivas de paralelismo:

- `BeginThread(...)` / `EndThread` (System) — threads OS-level, sem coordenação alto-nível.
- Não há `Promise<T>`, `Task<T>`, `await`, `async`.

### 3. Sem iteradores (`yield`)

Sem coroutines. `For Each` consome um operando que expõe `Count` + indexer inteiro — não há `IEnumerable<T>.GetEnumerator()`.

### 4. Sem operator overloading

Operadores `+`, `-`, `*`, `=`, `<` etc. são **fixos** para tipos primitivos e `String`. Classes não podem redefinir comportamento.

### 5. Sem reflection runtime plena

Há `obj.ClassName()`, `obj.ClassNameIs("X")`, `obj.InheritsFrom(T)` — mas:

- Não há enumeração runtime de campos/propriedades.
- Não há criação dinâmica de tipos.
- Não há acesso a metadados de atributos/decorators.

### 6. Sem `Symbol` / `WeakRef`

Conceitos JS/TS que dependem de garbage collector + identidade. Data7 usa reference counting via `TInterfacedObject` ou liberação manual via `Free`.

### 7. Sem varargs runtime / spread em chamada

```basic
' TypeScript:
function foo(...args: number[]) { ... }
foo(1, 2, 3);   // aridade dinâmica

' Data7: aridade da chamada é FIXA em compile-time. Não há equivalente.
```

Workaround: aceitar `TList<Variant>` ou `StringList` como parâmetro único:

```basic
Sub Log(prefix As String, args As StringList)
   For Each a As String In args
      Print prefix & a
   Next
End Sub
```

### 8. Sem rest params reais

Mesma raiz da limitação #7. A função decora uma coleção como parâmetro, não usa varargs runtime.

### 9. Sem discriminated unions / sum types

Tipos como `type Result<T, E> = Ok<T> | Err<E>` não têm representação nominal em runtime. Use enum-like (TEnum pattern) + campo `Variant` ou herança polimórfica.

### 10. Sem coleção genérica nativa no ERP

A System Library oferece **apenas** `Collections.StringList` (lista de strings + objetos opcionais) como coleção nativa do runtime. Não há `TList<T>`, `TDictionary<K,V>`, `TQueue<T>`, `TStack<T>` nativos no compilador Data7.

**Extensão (tooling)**: a extensão adiciona `TTList<T>` via `mod_tlist`, generics monomorfizados e o sugar `array-list` (`Dim items[] As T`, literais `[...]`, cadeias `.Filter/.Map/.Reduce`). Vide [12-convencoes-idiomaticas.md § 0](./12-convencoes-idiomaticas.md#0--hierarquia-de-coleções) e [07-generics.md](./07-generics.md).

**Fallback legado**: subclasse manual com CType/delegates — vide [12-convencoes-idiomaticas.md § 2](./12-convencoes-idiomaticas.md#2-padrão-ttlist-tipado).

### 11. `Enum` nativo é limitado

Data7 Basic aceita `Enum X ... End Enum` nativo para constantes enumeradas simples. Para enums ricos com cache, factories `Shared`, `Load` e `GetOptions`, use o padrão **`TEnum`** — classe que herda de `TEnum` e usa `Shared` factory methods (vide [12-convencoes-idiomaticas.md](./12-convencoes-idiomaticas.md)).

**Açúcar de tooling**: `Enun X / End Enun` gera a classe `TEnum` equivalente (vide [10-acucares-atuais.md § D1](./10-acucares-atuais.md#fase-d--enum-declarativo)). A palavra-chave própria `Enun` evita conflito com o `Enum` nativo.

### 12. Sem interface natively + `Implements`

Existe `Interface` nominal em algumas hierarquias (`IXMLNode`, `IXMLNodeList`) — herdadas do Delphi — mas o programador **não** pode declarar `Interface IRepository / End Interface` no `.bas` (em investigação).

**Workaround atual**: definir uma classe abstrata como contrato.

### 13. Sem captura nominal por unidade (top-level closures)

Variáveis declaradas no topo de `Principal.bas` viram globais — não é "closure", é **escopo global** mesmo. Cuidado com nomenclatura para evitar colisões.

### 14. Sem object literal anônimo

```typescript
const x = { nome: "João", idade: 30 };  // TypeScript
```

Não existe no Data7. Tem que declarar uma `Class` nominal. Workaround `Variant` com pares Nome=Valor em `StringList` é pobre.

### 15. Sem array literal `[...]` no runtime nativo — **resolvido pelo sugar `array-list`**

O compilador Data7 nativo não aceita `[1, 2, 3]`. Com o sugar `array-list` habilitado (`language.sugars`), use:

```basic
Imports mod_tlist
Dim numeros[] As Integer = [1, 2, 3, 4, 5]
Dim mais[] As Integer = [0, ...numeros, 6]
```

Exemplos canônicos: [`docs/example/sugar/array-list/`](../example/sugar/array-list/).

**Fallback nativo** (sem sugars): `Dim xs As New StringList` + `Add` manual, ou `Push` em `TTList<T>`.

### 16. Sem API funcional em `StringList` nativa

A `StringList` do ERP continua sendo uma lista crua — **sem** `Filter`, `Map`, `Reduce` nativos.

Para operações funcionais, prefira `Dim items[] As T` / `TTList<T>` com o sugar `array-list` (vide [10-acucares-atuais.md § C8](./10-acucares-atuais.md#fase-c--coleções-e-generics)).

**Fallback legado**: subclasse manual herdando `TTList` com re-tipagem via CType (vide [06-delegates.md](./06-delegates.md) e [12-convencoes-idiomaticas.md § 2](./12-convencoes-idiomaticas.md#22-fallback-legado-pré-generics)).

### 17. Sem subscript operator `lista[i]` no runtime nativo — **resolvido pelo sugar `array-list`**

Em `StringList` nativa, a sintaxe é **chamada de método**: `lista.Strings(i)`, `lista.Item(0)`.

Com `array-list`, use `lista[i]` em coleções `Dim x[] As T` / `TTList<T>`:

```basic
Dim valor As Integer = numeros[0]
numeros[1] = 42
```

Vide [`array-list/01-primitive-filter-map-reduce`](../example/sugar/array-list/01-primitive-filter-map-reduce.bas).

### 18. Comportamento ambíguo de `+` com `String` + numérico

```basic
Dim s As String = "Total: " + 42   ' coerce surpreendente; pode falhar em runtime
```

Use sempre `&` para concatenação:

```basic
Dim s As String = "Total: " & 42   ' coerce numérico para String corretamente
```

### 19. Comparação de string case-sensitive por default

`"abc" = "ABC"` é `False`. Use `UCase(a) = UCase(b)` para case-insensitive.

### 20. Sem `Try/Finally` automático em recursos

Recursos (Forms, DataSets, FileStreams) precisam de `Free()` manual em `Finally`:

```basic
Dim form As New TForm
Try
   form.Show()
Finally
   form.Free()
End Try
```

**Workaround atual de tooling**: sugar `Using x As New T(...) / ... / End Using` expande para `Try/Finally/x.Free()` (vide [10-acucares-atuais.md § B2](./10-acucares-atuais.md#fase-b--inicializacao-e-objeto)).

### 21. Sem escopo de bloco (`If` / `For` compartilham o escopo do pai)

Blocos `If ... End If`, `For ... Next`, `For Each ... Next`, `While ... End While`, `Select ... End Select` e `Try ... End Try` **não** fecham escopo de variável: eles compartilham o escopo do pai (método, classe ou namespace).

```basic
' ERRADO — variável redeclarada no mesmo método:
If condicao Then
   Dim item As String = "A"
Else
   Dim item As String = "B"
End If

' CERTO — declare uma vez antes do bloco (ou use nomes distintos):
Dim item As String = ""
If condicao Then
   item = "A"
Else
   item = "B"
End If
```

### 22. Case-insensitive: identificadores, colisões e palavras reservadas

Como identificadores são **case-insensitive**, declarar uma variável, parâmetro ou campo com o mesmo nome de qualquer tipo, função, `Enun`/factory ou `Namespace` visível no escopo causa erro de redeclaração ou Access Violation (AV) em runtime:

```basic
' ERRADO — `field` colide com `Field`; `store` colide com `Store` de `TCertStoreName`:
Dim field As Field = New Field()
Dim store As TCertStoreName

' CERTO — use um identificador diferente:
Dim itemField As Field = New Field()
```

Além disso, evite nomear métodos ou campos com palavras reservadas do compilador/runtime como `Create` (use `Add`), `Get` (use `Gett`/`Fetch`/`Read`) ou `Type` (use `TypeName`/`Kind`).

### 23. Enuns (`TEnum`) em cache, `Declare` no `Namespace`, `Variant`/COM e literais

- **Enuns (`Enun`/`TEnum`) são singletons em cache:** nunca chame `.Free()` em variável ou campo do tipo `Enun`. Em `Dispose`, apenas atribua `Null` (`me.ApiVersion = Null`).
- **`Declare Function` (Win32):** `Private Declare Function ...` só é válido diretamente dentro de `Namespace`, nunca dentro de `Class`.
- **`Variant` e objetos COM:** não use `Assigned(v)` em `Variant` — use `IsEmpty(v)` / `Not IsEmpty(v)` e libere com `v = Unassigned`. Getters COM sem argumentos não levam `()` (`textStream.Read`, não `textStream.Read()`).
- **Chamada de método em literal:** `"0".ToInt64()` não compila; guarde em variável antes (`Dim zeroText As String = "0"`, depois `zeroText.ToInt64()`).

### 24. `Int64` vs `Long`/`Integer` (32 bits), overloads, `&` e ownership/`Free`

- **`Long` é 32 bits:** não atribua `Integer`/`Long` em `Int64`. `CStr(...)`, `TTObjectPrinter.Prop(...)` e `StrToInt64Def(...)` passam por `Integer`/`Long` 32-bit (risco de overflow; prefira `pValue.ToString()`, `PropStr` e `raw.ToInt64()` em variável `String`).
- **Overloads com `Integer` antes de `String` e `+` em temporário:** `HttpHeaders.Define` resolve o overload `Integer` se chamado com string (AV). Monte a linha em variável `String` nomeada e use `headers.Load(rangeLine)`. Para concatenar strings, use `&` em variáveis locais, nunca `+` em temporários (`"Content-Range:" + contentRange` causa AV no RTL).
- **Ownership / `Free`:** nunca chame `.Free()` em objeto cuja posse foi assumida por uma fachada (`pOwnsStore = True`, ex.: após `GoogleAuthService.Load(cfg, store)` e `auth.Free()`, não chame `store.Free()` — evita `Invalid pointer operation` em `MyBase.Free()`).

## Limitações da System Library

Adicionais ao runtime — esses **podem** mudar conforme a extensão evolui:

### Membros marcados `unsupported`

Muitos membros herdados de VCL/Delphi (`Caption`, `Color`, `Constraints`, `Padding`, …) **existem nos tipos** mas o compilador Data7 não os traduz. Vide diagnóstico [`unsupported-member`](./13-diagnostic-codes.md#unsupported-member). Use as alternativas Data7 (`Title`/`Titulo` em vez de `Caption`, etc.).

### `Net` é minúsculo

Só `TFTP`. Para HTTP/REST use `THTTP` (global, em `Globals/`). Não há WebSocket, gRPC, GraphQL.

### `Drawing` é limitado

Só `TCanvas.MoveTo`/`Rectangle` + `TPen` (Color/Width). Sem `TextOut`, `LineTo`, `Polygon`, `Brush` (no nível Data7 do desenho).

### `Environment` é minúsculo

Só `Execute(file, params, wait)`. Não há variáveis de ambiente, registry, info de OS.

### `SQL` é FireDAC por baixo, mas...

A maior parte da API FireDAC avançada (`Macros`, `FetchOptions`, `Aggregates`, `MasterSource`, `Connection` direto, `Constraints`, `Bookmark`, `State`, `Data`, `Delta`, `FieldDefs`, `Fields`) está marcada como `unsupported-member`. Use só: `CommandText`/`SQL`, `Param()`, `Field()`, `Open`/`ExecSQL`/`Close`, navegação `First`/`Next`/`Prior`/`Last`/`Eof`/`Bof`, `RecordCount`, `IsEmpty`, `Active`.

## Limitações do tooling atual (a extensão)

Estas a extensão **pode** evoluir — vide [10-acucares-atuais.md](./10-acucares-atuais.md):

| Item | Status |
|---|---|
| Generics em `.bas` (`Class TList<T>`) | ativo via parser/AST + `src/project/generics/` |
| Null narrowing após guardas `NULL` | implementado para os padrões cobertos por `src/analysis/flow-analyzer.ts` |
| Inferência de literais (`Dim x = 42` → `Integer`) | parcial; cobre literais e casos usados por transpiler/resolver, não todos os fluxos arbitrários |
| Inferência por cadeia (`a.b().c().d`) | só 1 nível |
| `For Each (k, v) In dict` | não implementado |
| Optional chaining `?.` | implementado nos contextos suportados pelo transpilador |
| Null-coalescing `??` | implementado em RHS de assignment suportado |
| Pipe `\|>` | implementado como sugar de chamada encadeada |
| Decorators `@Singleton` | não implementado |

## Cross-references

- [10-acucares-atuais.md](./10-acucares-atuais.md) — açúcares atuais e planejados.
- [12-convencoes-idiomaticas.md](./12-convencoes-idiomaticas.md) — padrões para contornar limitações.
- [`docs/system-library/README.md`](../system-library/README.md) — catálogo completo.
- [`src/diagnostics/diagnostic-codes.ts`](../../src/diagnostics/diagnostic-codes.ts) — diagnósticos que sinalizam limitações.
