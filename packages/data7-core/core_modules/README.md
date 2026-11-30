# core_modules

`core_modules` is the standard runtime module bundle shipped with Data7 DevStudio and automatically mirrored into `data7_modules/core_modules/` on every project dependency sync. It provides base object lifecycle contracts, typed generic collections, rich enum backing storage, structured multi-transport logging, and runtime stack trace tracking. It does **not** implement ERP domain entities, UI forms, SQL queries, or language transpilation—those remain in consumer projects and the IDE toolchain.

**Version:** bundled with extension `0.1.6` (no `data7.json` file; no external `data7_modules` dependencies; depends only on System Library `Collections`, `IO`, and `Data7`).

> **Contract Notice:** Treat this `README.md` as the API contract for `core_modules`. Do not open individual `.bas` files under `data7_modules/core_modules/` unless you need to verify an internal implementation detail not specified here.

---

## Quick Start (Minimal)

```basic
Imports mod_tobject
Imports mod_tlist
Imports mod_logger
Imports StackTrace

Namespace app_demo

   Class TTaskItem
      Inherits TTObject

      Title As String

      Sub New(pTitle As String)
         MyBase.New()
         me.Title = pTitle
      End Sub

      Sub Assign(pValue As TTaskItem)
         If Assigned(pValue) Then
            me.Title = pValue.Title
         End If
      End Sub

      Overrides Function Clone() As TTaskItem
         Clone = New TTaskItem(me.Title)
      End Function

      Overrides Function ToString() As String
         With me.BuildLogger("TTaskItem")
            .Prop("Title", me.Title)
            ToString = .Text()
            .Free()
         End With
      End Function

      Overrides Sub Dispose()
      End Sub
   End Class

   Sub RunDemo()
      mod_logger.ConfigureConsole()
      Dim _scope As TStackScope = StackTrace.Enter("RunDemo", "app_demo.bas", 1, 1)

      Dim _tasks As New TTList<TTaskItem>()
      _tasks.Push(New TTaskItem("Sync"))
      _tasks.Push(New TTaskItem("Export"))

      Dim _first As TTaskItem = _tasks.First()
      mod_logger.Info(_first)

      _tasks.Free()
      _scope.Free()
   End Sub

End Namespace
```

---

## Namespace Map

| File                 | Namespace     | Public Types & Entrypoints                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mod_tobject.bas`    | `mod_tobject` | `FindDel`, `MapDel`, `SortPropDel`, `ForEachDel`, `OnActionListDel`, `TTObjectPrinter`, `TTObject`, `TTBaseList`, `TTObjectList`, `TTComposerList`                                                                                                                                                                                                                                                             |
| `mod_tlist.bas`      | `mod_tlist`   | `TFindDel<T>`, `TMapDel<T, TOut>`, `TForEachDel<T>`, `TReduceDel<T, TAcc>`, `TTItem<T>`, `TTList<T>`                                                                                                                                                                                                                                                                                                           |
| `mod_tenum.bas`      | `mod_tenum`   | `TEnum`                                                                                                                                                                                                                                                                                                                                                                                                        |
| `mod_logger.bas`     | `mod_logger`  | `LogTransportWriter`, `LogLevel`, `LogInfo`, `LogFormat`, `LogTransportOptions`, `LogTransport`, `TransportConsole`, `TransportFile`, `TransportVSCode`, `TransportCallback`, `LogTransportList`, `LoggerOptions`, `Logger`, namespace helpers (`GetDefault`, `ConfigureConsole`, `ConfigureVSCode`, `ConfigureERP`, `Log`, `Printe`, `Erro`, `Warn`, `Info`, `Debug`, `TimeStart`, `TimeLog`, `TimeEnd`, ...) |
| `mod_stacktrace.bas` | `StackTrace`  | `TStackFrame`, `TStackSnapshot`, `TException`, `TStackScope`, namespace helpers (`Push`, `Pop`, `Clear`, `Clean`, `Enter`, `Depth`, `Peek`, `Enable`, `Disable`, `IsEnabled`, `Fail`, `Wrap`, `SnapshotOf`, `Report`, `Capture`, `CaptureAndClear`, `ExceptionMessage`, `IsTraced`)                                                                                                                            |

---

## 1. Base Objects & Generic-Free Lists (`mod_tobject`)

### `TTObjectPrinter`

Builds formatted, bordered text summaries for object inspection and `ToString()` implementations.

```basic
' Constructor (pSize defaults to 60 characters for border width)
Sub New(pTitle As String, pSize As Integer = 60)

Sub PropStr(pLabel As String, pValue As String)       ' Appends "<pLabel>: <pValue>"
Sub Prop(pLabel As String, pValue As Variant)         ' Appends "<pLabel>: " & CStr(pValue)
Sub Prop(pLabel As String, pValue As TObject)         ' Appends "<pLabel>: " & pValue.ToString()
Sub PropStr(pValue As String)                         ' Appends raw line
Sub Prop(pValue As Variant)                           ' Appends CStr(pValue)
Sub Prop(pValue As TObject)                           ' Appends pValue.ToString()
Sub Close()                                           ' Idempotent: prepends titled "_" bar and appends bottom "_" bar
Function Text() As String                             ' Calls Close() automatically, then returns lines text
```

### `TTObject`

Base class for domain objects managed by `TTObjectList`, `TTList<T>`, and `TEnum`, providing abstract lifecycle hooks and `BuildLogger`.

| Field             | Type              | Default | Description                                                          |
| ----------------- | ----------------- | ------- | -------------------------------------------------------------------- |
| `Disposed`        | `Boolean`         | `False` | Marks whether `TTObjectList.Dispose` already disposed this instance. |
| `OnBeforePush`    | `OnActionListDel` | `Null`  | Delegate invoked before item insertion into a list.                  |
| `OnAfterPush`     | `OnActionListDel` | `Null`  | Delegate invoked after item insertion into a list.                   |
| `OnBeforeDelete`  | `OnActionListDel` | `Null`  | Delegate invoked before item deletion from a list.                   |
| `OnAfterDelete`   | `OnActionListDel` | `Null`  | Delegate invoked after item deletion from a list.                    |
| `OnBeforeDispose` | `OnActionListDel` | `Null`  | Delegate invoked before item disposal during list cleanup.           |
| `OnAfterDispose`  | `OnActionListDel` | `Null`  | Delegate invoked after item disposal during list cleanup.            |

```basic
' Delegates used by TTObject / TTObjectList
Delegate Function FindDel(pValue As TTObject, i As Integer, extra As Variant) As Boolean
Delegate Function MapDel(pValue As TTObject, i As Integer, extra As Variant) As TTObject
Delegate Function SortPropDel(pValue As TTObject, i As Integer, extra As Variant) As String
Delegate Sub ForEachDel(pValue As TTObject, i As Integer, extra As Variant)
Delegate Sub OnActionListDel(pList As TTObjectList, pItem As TTObject, pIndex As Integer)

' Overridable contracts and protected hooks
Overridable Sub Assign(pValue As TObject)              ' Throws unless overridden in subclass
Overridable Function Clone() As TObject                ' Throws unless overridden in subclass
Overridable Function GetID() As String                 ' Default: CStr(me.GetHashCode)
Overridable Function ToString() As String              ' Default: MyBase.ToString()
Overridable Sub Dispose()                              ' Throws unless overridden; called automatically by TTObject.Free()

Protected Function BuildLogger(pTitle As String, pSize As Integer = 60) As TTObjectPrinter
Protected Overridable Sub BeforePush(pList As TTObjectList, pItem As TTObject, pIndex As Integer)
Protected Overridable Sub AfterPush(pList As TTObjectList, pItem As TTObject, pIndex As Integer)
Protected Overridable Sub BeforeDelete(pList As TTObjectList, pItem As TTObject, pIndex As Integer)
Protected Overridable Sub AfterDelete(pList As TTObjectList, pItem As TTObject, pIndex As Integer)
Protected Overridable Sub BeforeDispose(pList As TTObjectList, pItem As TTObject, pIndex As Integer)
Protected Overridable Sub AfterDispose(pList As TTObjectList, pItem As TTObject, pIndex As Integer)
```

- **Throws:** `Assign`, `Clone`, and `Dispose` throw if called without a subclass override.
- **No-op:** `Before*` / `After*` protected hooks are empty no-ops unless overridden.

### `TTBaseList`, `TTObjectList`, and `TTComposerList`

`TTBaseList` defines the minimal list interface (`Length` property and `Take(pIndex)` returning `TTObject`; both throw unless overridden). `TTObjectList` stores `TTObject` instances with a case-insensitive trimmed ID map (`Scripting.Dictionary` with `CompareMode = 1`). `TTComposerList` wraps a `TTObjectList` (`_base`) as a base for typed/generic lists.

| `TTObjectList` / `TTComposerList` Property | Type                  | Default          | Description                                                                                           |
| ------------------------------------------ | --------------------- | ---------------- | ----------------------------------------------------------------------------------------------------- |
| `Name`                                     | `String`              | `"TTObjectList"` | Logical name shown in `ToString()`.                                                                   |
| `OwnsObjects`                              | `Boolean`             | `True`           | When `True`, `Free()` calls `Dispose()` on owned items and lets internal `StringList` free elements.  |
| `DisableEvents`                            | `Boolean`             | `False`          | Skips `OnBefore*`/`OnAfter*` and protected hook dispatching when `True`.                              |
| `Sorted`                                   | `Boolean` (Set-only)  | `False`          | Sorts underlying storage by item ID string.                                                           |
| `Length`                                   | `Integer` (Read-only) | `0`              | Current element count (`Function Length()` on `TTObjectList`, `Property Length` on `TTComposerList`). |
| `Item(pIndex As Integer)`                  | `TTObject`            | —                | Indexed get/set by zero-based position; `Set` updates the ID map if non-`Null`.                       |
| `OnBeforePush` / `OnAfterPush`             | `OnActionListDel`     | `Null`           | List-level insertion delegates.                                                                       |
| `OnBeforeDelete` / `OnAfterDelete`         | `OnActionListDel`     | `Null`           | List-level deletion delegates.                                                                        |
| `OnBeforeClean` / `OnAfterClean`           | `OnActionListDel`     | `Null`           | Invoked around `Clean()`.                                                                             |
| `OnBeforeDispose` / `OnAfterDispose`       | `OnActionListDel`     | `Null`           | Invoked per item during `Dispose()`.                                                                  |

```basic
' TTObjectList constructors & core methods
Sub New(pName As String = "TTObjectList", pOwnsObjects As Boolean = True, pDisableEvents As Boolean = False)

Sub Push(pID As String, pValue As TTObject)
Sub Push(pValue As TTObject)                                      ' Uses pValue.GetID()
Sub Push(pValues As TTComposerList)                               ' Appends items from another composer list
Sub Unshift(pValue As TTObject)                                   ' Inserts at index 0
Sub Unshift(pIndex As Integer, pID As String, pValue As TTObject)
Sub Unshift(pIndex As Integer, pValue As TTObject)
Sub Unshift(pIndex As Integer, pValues As TTComposerList)

Overrides Function Take(pIndex As Integer) As TTObject
Function Take(pID As String) As TTObject
Function TakeFromId(pID As String) As TTObject
Function Includes(pID As String) As Boolean
Function IndexOf(pID As String) As Integer                        ' Returns -1 if not found
Function IndexOf(pHandler As FindDel) As Integer
Function IndexOf(pHandler As FindDel, extra As Variant) As Integer
Function Find(pHandler As FindDel) As TObject
Function Find(pHandler As FindDel, extra As Variant) As TObject
Function Filter(pHandler As FindDel) As TTObjectList
Function Filter(pHandler As FindDel, extra As Variant) As TTObjectList
Sub ForEach(pHandler As FindDel)
Sub ForEach(pHandler As ForEachDel, extra As Variant)
Function Map(pHandler As FindDel) As TTObjectList
Function Map(pHandler As MapDel, extra As Variant) As TTObjectList

Function First() As TTObject                                      ' Returns Null when empty
Function Last() As TTObject                                       ' Returns Null when empty
Function Pop() As TTObject                                        ' Extracts last without freeing; Null when empty
Function Shift() As TTObject                                      ' Extracts index 0 without freeing; Null when empty
Function Extract(pIndex As Integer) As TTObject                   ' Removes item while preserving ownership
Function Splice(pStart As Integer, pQty As Integer) As TTObjectList
Function Slice(pStart As Integer, pEnd As Integer) As TTObjectList ' Clones items in [pStart, pEnd)
Function Range(pLimit As Integer, fromEnd As Boolean) As TTObjectList
Function Reverse() As TTObjectList
Sub Delete(pIndex As Integer)
Sub Delete(pID As String)
Sub Move(pFromIndex As Integer, pToIndex As Integer)
Sub Move(pIDFrom As String, pIDTo As String)
Sub Clean(pDispose As Boolean = True)
Sub Sort(pHandler As SortPropDel, pAsc As Boolean = True)
Sub Sort(pHandler As SortPropDel, pAsc As Boolean = True, pExtra As Variant) ' Throws if pHandler = Null
```

```basic
' Overridable protected hooks on TTObjectList
Protected Overridable Sub BeforePush(pList As TTObjectList, pItem As TTObject, pIndex As Integer)
Protected Overridable Sub AfterPush(pList As TTObjectList, pItem As TTObject, pIndex As Integer)
Protected Overridable Sub BeforeDelete(pList As TTObjectList, pItem As TTObject, pIndex As Integer)
Protected Overridable Sub AfterDelete(pList As TTObjectList, pItem As TTObject, pIndex As Integer)
Protected Overridable Sub BeforeClean(pList As TTObjectList, pItem As TTObject, pIndex As Integer)
Protected Overridable Sub AfterClean(pList As TTObjectList, pItem As TTObject, pIndex As Integer)
Protected Overridable Sub BeforeDispose(pList As TTObjectList, pItem As TTObject, pIndex As Integer)
Protected Overridable Sub AfterDispose(pList As TTObjectList, pItem As TTObject, pIndex As Integer)
```

---

## 2. Typed Generic Collections (`mod_tlist`)

### `TTItem<T>`

Internal/public wrapper class materialized only when `T` does not inherit from `TTObject`, letting primitives, delegates, and native `TObject` values live inside `TTObjectList`.

| Member                    | Type     | Default | Description                                                                       |
| ------------------------- | -------- | ------- | --------------------------------------------------------------------------------- |
| `Value`                   | `T`      | —       | Wrapped element value.                                                            |
| `ID` (Read-only Property) | `String` | `""`    | Trimmed explicit ID if non-empty; `GetID()` falls back to base hash ID when `""`. |

```basic
Sub New(pValue As T)
Sub New(pID As String, pValue As T)
Sub New(pValue As TTItem<T>)
Sub Assign(pValue As TTItem<T>)
```

- **Ownership semantics:** When `T` inherits `TObject` (native class not descending from `TTObject`), `TTItem<T>.Dispose()` frees `Value`. `TTList<T>.Pop()` and `Shift()` clear `TTItem<T>.Value = Null` before freeing the wrapper so the extracted `TObject` survives.

### `TTList<T>`

Generic typed list inheriting `TTComposerList` with functional operations, ID lookup, and zero-cost pass-through for `TTObject` subclasses.

```basic
' Generic delegates
Delegate Function TFindDel<T>(pValue As T, i As Integer, extra As Variant) As Boolean
Delegate Function TMapDel<T, TOut>(pValue As T, i As Integer, extra As Variant) As TOut
Delegate Sub TForEachDel<T>(pValue As T, i As Integer, extra As Variant)
Delegate Function TReduceDel<T, TAcc>(pAcc As TAcc, pItem As T, extra As Variant) As TAcc

' TTList<T> API (inherits Length, Item, OwnsObjects, Sorted, DisableEvents, Name, Delete, Move, Clean, Includes, IndexOf(pID), OnBefore*/OnAfter* from TTComposerList)
Sub New()

Function GetItem(pIndex As Integer) As T
Sub SetItem(pIndex As Integer, pValue As T)
Sub Push(pID As String, pValue As T)
Sub Push(pValue As T)
Sub Push(pValue As TTList<T>)
Sub Unshift(pIndex As Integer, pID As String, pValue As T)
Sub Unshift(pIndex As Integer, pValue As T)
Sub Unshift(pValue As T)

Function Take(pIndex As Integer) As T
Function Take(pID As String) As T
Function First() As T
Function First(pLimit As Integer) As TTList<T>
Function Last() As T
Function Last(pLimit As Integer) As TTList<T>
Function Pop() As T
Function Shift() As T
Function Slice(pStart As Integer, pEnd As Integer) As TTList<T>
Function Splice(pStart As Integer, pQty As Integer) As TTList<T>
Function Clone() As TTList<T>
Function Reverse() As TTList<T>

Function Includes(pValue As T) As Boolean
Function GetIsEqual(pValue1 As T, pValue2 As T) As Boolean
Function Join(pSeparator As String) As String
Function GetToString(pValue As T) As String

Function IndexOf(pHandler As TFindDel<T>) As Integer                   ' Returns -1 if no element matches
Function IndexOf(pHandler As TFindDel<T>, extra As Variant) As Integer
Function Find(pHandler As TFindDel<T>) As T
Function Find(pHandler As TFindDel<T>, extra As Variant) As T
Function Filter(pHandler As TFindDel<T>) As TTList<T>
Function Filter(pHandler As TFindDel<T>, extra As Variant) As TTList<T>
Sub ForEach(pHandler As TForEachDel<T>)
Sub ForEach(pHandler As TForEachDel<T>, extra As Variant)
Function Map<TOut>(pHandler As TMapDel<T, TOut>) As TTList<TOut>
Function Map<TOut>(pHandler As TMapDel<T, TOut>, extra As Variant) As TTList<TOut>
Function Reduce<TAcc>(pHandler As TReduceDel<T, TAcc>) As TAcc
Function Reduce<TAcc>(pHandler As TReduceDel<T, TAcc>, pInitial As TAcc) As TAcc
Function Reduce<TAcc>(pHandler As TReduceDel<T, TAcc>, pInitial As TAcc, extra As Variant) As TAcc
Function Every(pHandler As TFindDel<T>) As Boolean
Function Every(pHandler As TFindDel<T>, extra As Variant) As Boolean
Function Some(pHandler As TFindDel<T>) As Boolean
Function Some(pHandler As TFindDel<T>, extra As Variant) As Boolean
```

- **Sentinel values:** `IndexOf(pHandler)` returns `-1` when not found; `Includes(pValue)` returns `False` when either `TTObject` operand is unassigned; `GetToString` returns `""` for delegates or unassigned `TTObject` items.

---

## 3. Rich Enum Base (`mod_tenum`)

### `TEnum`

Base class for typed enumeration items with singleton-like shared cache lookup by name or integer ID.

| Property / Protected Field | Type      | Description                                      |
| -------------------------- | --------- | ------------------------------------------------ |
| `AsInteger` (Read-only)    | `Integer` | Numeric enum value (`Protected _value`).         |
| `AsString` (Read-only)     | `String`  | Text description (`Protected _description`).     |
| `AsOption` (Read-only)     | `String`  | Quoted option entry: `"<AsString>=<AsInteger>"`. |

```basic
' Constructors are Private (New(pValue As TEnum) and New(pValue As Integer, pDescription As String));
' subclasses call MyBase.New() or TEnum's protected cache helpers.
Sub Assign(pValue As TEnum)
Function IsValue(pValue As TEnum) As Boolean
Function IsValue(pValue As Variant) As Boolean                        ' Case-insensitive String match, Integer/Long/Byte equality, Else False
Overrides Sub Dispose()                                                ' Explicit no-op; cached items stay alive for the process

' Protected shared cache API for enum subclasses / generated Enuns
Protected Shared Function _GetKeyCache(pClassName As String, pEnumName As String) As String
Protected Shared Function _IsCached(pClassName As String, pEnumName As String) As Boolean
Protected Shared Sub _AddCache(pClassName As String, pEnumName As String, pEnum As TEnum)
Protected Shared Sub _AddEnumItem(pClassName As String, pEnum As TEnum)
Protected Shared Function _GetCache(pClassName As String, pEnumName As String) As TObject ' Throws if cache uninitialized or key missing
Protected Shared Function _GetCache(pClassName As String, pEnumId As Integer) As TObject  ' Throws if cache uninitialized or ID missing
Protected Shared Function _GetEnumOptions(pClassName As String) As String                 ' Returns "Name1=0;Name2=1" or ""
```

- **Cache & throws:** `_GetCache` throws `"Enum cache not initialized"` or `"Enum '...' not found..."` if no items were registered via `_AddEnumItem`/`_AddCache`. String key lookups are case-insensitive (`UCase(pClassName) & "-" & UCase(pEnumName)`).

---

## 4. Structured Multi-Transport Logging (`mod_logger`)

### Levels, Payloads, and Formatting

- **`LogLevel`** (`Inherits TTObject`): shared numeric constants and conversions:
  - `ErrorValue()` → `0` (`"ERROR"` / `"ERRO"`)
  - `WarnValue()` → `1` (`"WARN"` / `"WARNING"`)
  - `InfoValue()` → `2` (`"INFO"`, also default fallback of `FromString`)
  - `HttpValue()` → `3` (`"HTTP"`)
  - `VerboseValue()` → `4` (`"VERBOSE"`)
  - `DebugValue()` → `5` (`"DEBUG"`)
  - `SillyValue()` → `6` (`"SILLY"`)

```basic
Class LogLevel Inherits TTObject
   Shared Function ErrorValue() As Integer
   Shared Function WarnValue() As Integer
   Shared Function InfoValue() As Integer
   Shared Function HttpValue() As Integer
   Shared Function VerboseValue() As Integer
   Shared Function DebugValue() As Integer
   Shared Function SillyValue() As Integer
   Shared Function AsString(pLevel As Integer) As String              ' Fallback: "LEVEL-<n>"
   Shared Function FromString(pLevel As String) As Integer            ' Case-insensitive trimmed; unknown -> 2
End Class
```

| `LogInfo` Field    | Type        | Default      | Description                                            |
| ------------------ | ----------- | ------------ | ------------------------------------------------------ |
| `Level`            | `Integer`   | `2`          | Numeric severity level (`0`..`6`).                     |
| `LevelName`        | `String`    | `"INFO"`     | Level label resolved from `Level`.                     |
| `Message`          | `String`    | `""`         | Primary log message.                                   |
| `DetailsText`      | `String`    | `""`         | Extra detail block (`pExtra`).                         |
| `Meta`             | `String`    | `""`         | Metadata string (`pMeta`).                             |
| `Label`            | `String`    | `""`         | Context label (`pLabel`).                              |
| `Timestamp`        | `TDateTime` | `DateTime()` | Creation timestamp.                                    |
| `DurationMs`       | `Integer`   | `0`          | Elapsed milliseconds populated by `TimeEnd`/`TimeLog`. |
| `IsException`      | `Boolean`   | `False`      | Marks exception entries created via `Exceptiom`.       |
| `ExceptionMessage` | `String`    | `""`         | Native exception `_GetMessage()`.                      |
| `FormattedMessage` | `String`    | `""`         | Last transformed message written by a transport.       |

| `LogFormat` Field  | Type      | Default                     | Description                                         |
| ------------------ | --------- | --------------------------- | --------------------------------------------------- |
| `IncludeTimestamp` | `Boolean` | `True`                      | Prepends `[<timestamp>] `.                          |
| `IncludeLevel`     | `Boolean` | `True`                      | Prepends `[<LevelName>] `.                          |
| `IncludeLabel`     | `Boolean` | `True`                      | Prepends `[<Label>] ` when non-empty.               |
| `IncludeMeta`      | `Boolean` | `True`                      | Appends `Char(13) + Meta` when non-empty.           |
| `IncludeExtra`     | `Boolean` | `True`                      | Appends `Char(13) + DetailsText` when non-empty.    |
| `Json`             | `Boolean` | `False`                     | Outputs `pInfo.ToJson()` instead of formatted text. |
| `TimestampFormat`  | `String`  | `"yyyy-mm-dd hh:nn:ss.zzz"` | Date format passed to `Timestamp.ToString(...)`.    |

```basic
' LogInfo & LogFormat methods
Sub New()                                                              ' Defaults: Level=2, Timestamp=DateTime()
Sub New(pSeverity As Integer, pMessage As String, pExtra As String = "", pMeta As String = "", pLabel As String = "")
Sub New(pValue As LogInfo)
Sub Assign(pValue As LogInfo)
Function ToJson() As String

Sub New()                                                              ' On LogFormat
Sub New(pValue As LogFormat)
Sub Assign(pValue As LogFormat)
Function Transform(pInfo As LogInfo) As String                         ' Returns "" when pInfo = Null
```

### Transports & Options

| Type                  | Options / Fields                                                                                                        | Defaults                                         | Behavior                                                                                |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `LogTransportOptions` | `Level As Integer`, `StrictLevel As Boolean`, `Silent As Boolean`, `HandleExceptions As Boolean`, `Format As LogFormat` | `2`, `False`, `False`, `True`, `New LogFormat()` | Per-transport filter and format settings.                                               |
| `LogTransport`        | `Name As String`, `Options As LogTransportOptions`                                                                      | `"transport"`, `New LogTransportOptions()`       | Base transport; `Log(pInfo, pFormatted)` is `Overridable` and throws unless overridden. |
| `TransportConsole`    | `ProcessMessages As Boolean`                                                                                            | `Name="console"`, `False`                        | Calls `Print(pFormatted)` and optionally `Forms.ProcessMessages()`.                     |
| `TransportFile`       | `FileName As String`                                                                                                    | `Name="file"`, `""`                              | Reads/appends/saves lines up to 30 retries (`Sleep(50)`); no-op if `FileName = ""`.     |
| `TransportVSCode`     | Inherits `TransportFile`                                                                                                | `Name="vscode"`, `""`                            | File transport tagged `"vscode"`.                                                       |
| `TransportCallback`   | `Writer As LogTransportWriter`                                                                                          | `Name=pName`, callback                           | Calls `Writer(pInfo, pFormatted)` if non-`Null`.                                        |
| `LogTransportList`    | Internal `TTList<LogTransport>`                                                                                         | `OwnsObjects=True`                               | Stores transports upper-cased by `GetID()`; `Add(Null)` is a no-op.                     |

```basic
Delegate Sub LogTransportWriter(pInfo As LogInfo, pFormatted As String)

' Transport constructors & methods
Function ShouldLog(pInfo As LogInfo) As Boolean                        ' On LogTransport
Sub Write(pInfo As LogInfo)                                            ' Checks ShouldLog, formats, sets FormattedMessage, calls Log
Overridable Sub Log(pInfo As LogInfo, pFormatted As String)            ' Throws "LogTransport.Log must be implemented."

Sub New()                                                              ' On TransportConsole
Sub New(pFileName As String = "")                                      ' On TransportFile / TransportVSCode
Sub New(pName As String, pWriter As LogTransportWriter)                ' On TransportCallback

Sub Add(pTransport As LogTransport)                                    ' On LogTransportList (no-op on Null)
Function Take(pIndex As Integer) As LogTransport
Function Take(pID As String) As LogTransport                           ' Case-insensitive lookup via pID.ToUpper()
Function Count() As Integer
Sub Clear()
```

### `Logger`, `LoggerOptions`, and Namespace Functions

| `LoggerOptions` Field | Type               | Default                  | Description                                                                                                                                                             |
| --------------------- | ------------------ | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Level`               | `Integer`          | `2`                      | Maximum level emitted (or exact level when `StrictLevel = True`).                                                                                                       |
| `StrictLevel`         | `Boolean`          | `False`                  | Matches `Level` strictly instead of `<= Level`.                                                                                                                         |
| `Silent`              | `Boolean`          | `False`                  | Suppresses `Log`, `Erro`, `Warn`, `Info`, `Http`, `Verbose`, `Debug`, `Silly`, and `Printe` (`LogText`); `Exceptiom`, `TimeEnd`, and `TimeLog` still dispatch directly. |
| `ExitOnError`         | `Boolean`          | `False`                  | Stored option flag.                                                                                                                                                     |
| `DefaultMeta`         | `String`           | `""`                     | Prepended before per-call `pMeta` separated by `Char(13)`.                                                                                                              |
| `Label`               | `String`           | `""`                     | Label assigned to generated `LogInfo`.                                                                                                                                  |
| `Format`              | `LogFormat`        | `New LogFormat()`        | Logger-level format template.                                                                                                                                           |
| `Transports`          | `LogTransportList` | `New LogTransportList()` | Registered output transports.                                                                                                                                           |

```basic
' Logger instance API
Sub New()
Sub New(pValue As Logger)
Function Child(pDefaultMeta As String, pLabel As String = "") As Logger ' Shares Format & Transports references with parent
Sub Add(pTransport As LogTransport)
Sub ClearTransports()

Sub Log(pLevel As Integer, pMessage As Variant, pExtra As String = "", pMeta As String = "")
Sub Log(pLevel As Integer, pObject As TObject, pExtra As String = "", pMeta As String = "")
Sub Log(pLevel As String, pMessage As Variant, pExtra As String = "", pMeta As String = "")
Sub Exceptiom(pMessage As Variant, pEx As Exception, pMeta As String = "") ' Level 0 with IsException=True
Sub Exceptiom(pObject As TObject, pEx As Exception, pMeta As String = "")
Sub Erro(pMessage As Variant, pExtra As String = "", pMeta As String = "")
Sub Erro(pObject As TObject, pExtra As String = "", pMeta As String = "")
Sub Warn(pMessage As Variant, pExtra As String = "", pMeta As String = "")
Sub Warn(pObject As TObject, pExtra As String = "", pMeta As String = "")
Sub Info(pMessage As Variant, pExtra As String = "", pMeta As String = "")
Sub Info(pObject As TObject, pExtra As String = "", pMeta As String = "")
Sub Http(pMessage As Variant, pExtra As String = "", pMeta As String = "")
Sub Http(pObject As TObject, pExtra As String = "", pMeta As String = "")
Sub Verbose(pMessage As Variant, pExtra As String = "", pMeta As String = "")
Sub Verbose(pObject As TObject, pExtra As String = "", pMeta As String = "")
Sub Debug(pMessage As Variant, pExtra As String = "", pMeta As String = "")
Sub Debug(pObject As TObject, pExtra As String = "", pMeta As String = "")
Sub Silly(pMessage As Variant, pExtra As String = "", pMeta As String = "")
Sub Silly(pObject As TObject, pExtra As String = "", pMeta As String = "")
Sub Printe(pMessage As Variant)
Sub Printe(pObject As TObject)
Sub TimeStart(pLabel As String)
Sub TimeLog(pLabel As String, pMessage As String = "")
Sub TimeEnd(pLabel As String, pMessage As String = "")
```

```basic
' Namespace-level functions & configuration in mod_logger
Function GetDefault() As Logger
Sub SetDefault(pLogger As Logger)
Sub SetNativePrintEnabled(pEnabled As Boolean)
Sub EnableNativePrint()
Sub DisableNativePrint()
Function IsNativePrintEnabled() As Boolean
Sub ConfigureConsole()                                                 ' Enables native print, adds TransportConsole
Sub ConfigureVSCode(pLogFile As String)                                ' Disables native print, sets Level=6 (SILLY), DefaultMeta="transport=vscode", adds TransportVSCode
Sub ConfigureERP()                                                     ' Disables native print, clears transports, sets Silent=True

Sub AddTransport(pTransport As LogTransport)
Sub Log(pLevel As Integer, pMessage As String) / (pLevel As Integer, pMessage As TDateTime) / (pLevel As Integer, pMessage As Variant) / (pLevel As Integer, pObject As TObject) / (pLevel As String, pMessage As String) / (pLevel As String, pMessage As Variant)
Sub Printe(pMessage As String) / (pMessage As Variant) / (pObject As TObject)
Sub Erro(pMessage As String) / (pMessage As Variant) / (pObject As TObject) / (pMessage As Variant, pEx As Exception) / (pObject As TObject, pEx As Exception)
Sub Warn(pMessage As String) / (pMessage As Variant) / (pObject As TObject)
Sub Info(pMessage As String) / (pMessage As Variant) / (pObject As TObject)
Sub Debug(pMessage As String) / (pMessage As Variant) / (pObject As TObject)
Sub TimeStart(pLabel As String)
Function GetTimer(pLabel As String) As Integer                         ' Returns elapsed ms or 0 if timer missing
Function StopTimer(pLabel As String) As Integer                        ' Returns elapsed ms (or 0) and removes timer
Sub TimeLog(pLabel As String, pMessage As String = "")
Sub TimeEnd(pLabel As String, pMessage As String = "")
```

### `mod_logger` Internal Flows

- **Default transport & ERP auto-detection:** When `Dispatch` runs with zero transports registered on a `Logger`, it calls `IsNativePrintEnabled()`. On first check, if `Data7.NomeArquivoExecutavel().ToUpper().EndsWith("DATA7.EXE")`, native print defaults to `False` (silent under ERP unless a transport or `ConfigureConsole()` is added); otherwise it auto-attaches a `TransportConsole`.
- **Child loggers:** `Logger.Child()` sets `_sharedOptions = True` so `Dispose()` detaches `Format` and `Transports` without freeing the parent's instances.
- **Note on spelling:** The exception helper is declared as `Exceptiom`, `Erro`, and `Printe` on `Logger` and `mod_logger`.

---

## 5. Runtime Stack Tracing (`StackTrace`)

### Public Types

| Type             | Fields / Defaults                                                                                   | Role                                                                                            |
| ---------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `TStackFrame`    | `FunctionName As String`, `FileName As String = ""`, `Line As Integer = 0`, `Column As Integer = 0` | Single call-frame record; `DisplayName()` returns `"<anonymous>"` if `FunctionName = ""`.       |
| `TStackSnapshot` | `Message As String`, `Frames[] As TStackFrame`                                                      | Immutable-like snapshot of live frames at capture time (`Frames` owned and freed on `Dispose`). |
| `TException`     | Inherits `Exception`                                                                                | Traced exception wrapper whose `ToString()` delegates to `StackTrace.Report(me)`.               |
| `TStackScope`    | `Private _open As Boolean`                                                                          | RAII-style scope helper: `New(...)` pushes a frame, `Dispose()` pops it once.                   |

```basic
' TStackFrame & TStackSnapshot
Sub New(pFunctionName As String, pFileName As String = "", pLine As Integer = 0, pColumn As Integer = 0)
Sub New(pValue As TStackFrame)
Sub Assign(pValue As TStackFrame)
Function DisplayName() As String
Function FormatLocation() As String                                    ' Returns "<FileName>:<Line>:<Column>" (omits <= 0 line/col)

Sub New(pMessage As String)                                            ' On TStackSnapshot
Function Count() As Integer
Function Origin() As TStackFrame                                       ' First (oldest) frame, or NULL when Count() = 0
Function Top() As TStackFrame                                          ' Last (newest) frame, or NULL when Count() = 0
Function FrameAt(pIndex As Integer) As TStackFrame
Function FormatFrames(pNewestFirst As Boolean = True) As String        ' Returns "    at <no frames>" when empty

' TException & TStackScope
Sub New(pMessage As String)                                            ' On TException
Sub New(pFunctionName As String, pFileName As String = "", pLine As Integer = 0, pColumn As Integer = 0) ' On TStackScope
Overrides Sub Dispose()                                                ' Pops frame only while open; do NOT Free on error path
```

```basic
' StackTrace namespace API
Function IsEnabled() As Boolean
Sub Enable()
Sub Disable()                                                          ' Turns Push and Pop into no-ops without clearing _buf
Function Depth() As Integer
Function Peek() As String                                              ' Returns top FunctionName or ""
Sub Push(pFunctionName As String, pFileName As String = "", pLine As Integer = 0, pColumn As Integer = 0)
Sub Pop()
Sub Clear()
Sub Clean()                                                            ' Alias for Clear()
Function Enter(pFunctionName As String, pFileName As String = "", pLine As Integer = 0, pColumn As Integer = 0) As TStackScope
Function Capture(pMessage As String) As TStackSnapshot
Function Capture(pException As Exception) As TStackSnapshot
Function CaptureAndClear(pMessage As String) As TStackSnapshot
Function CaptureAndClear(pException As Exception) As TStackSnapshot
Function Fail(pMessage As String) As TException                        ' Records origin message if unset; returns New TException
Function Wrap(pEx As Exception, pMessage As String = "") As TException ' Preserves original message, appends wrap message, returns New TException
Function SnapshotOf(pEx As Exception) As TStackSnapshot
Function Report(pEx As Exception) As String                            ' Formats "Error: <origin>", newest-first frames, and "Wrapped by:" chain
Function ExceptionMessage(pEx As Exception) As String                  ' Returns "" if pEx = NULL else pEx._GetMessage()
Function IsTraced(pEx As Exception) As Boolean                         ' True if pEx is a TException
```

### `StackTrace` Internal Flows

- **Packed live buffer:** Frames are pushed into a shared `StringList` packed with `"|"` (`FunctionName|FileName|Line|Column`). Do not pass `"|"` inside `pFunctionName` or `pFileName`.
- **Error-path frame retention:** In guarded blocks using `TStackScope` (or `Push`/`Pop`), call `scope.Free()` only on the normal exit path; skip `Free()` when throwing or rethrowing so the active frames remain intact until the root `Catch` calls `Report(ex)` or `CaptureAndClear(ex)`.
- **Fail / Wrap chain:** The first `Fail` or `Wrap` stores `_originMsg`. Subsequent `Wrap(ex, msg)` calls preserve `_originMsg`, append distinct `msg` values to `_wraps`, and render `"Wrapped by: <msg>"` lines in `Report(ex)`. If no message is available, `Report` uses `"(sem mensagem)"`.

---

## Extending (Consumer Project)

1. **Domain classes (`TTObject`):** Inherit `TTObject`, implement `Sub Assign(pValue As <Self>)`, `Overrides Function Clone() As <Self>`, and `Overrides Sub Dispose()` (freeing owned sub-objects and setting references to `Null`), and optionally override `GetID()` for map lookups by key instead of hash code.
2. **Typed collection subclasses (`TTList<T>`):** Inherit `TTList<MyType>` when filter/slice methods or domain helpers should live on a named collection class, or override `BeforePush` / `AfterPush` / `BeforeDelete` / `AfterDelete` / `BeforeClean` / `AfterClean` / `BeforeDispose` / `AfterDispose` on `TTObjectList` subclasses.
3. **Custom log transports (`LogTransport`):** Inherit `LogTransport`, set `me.Name` in `Sub New()`, and implement `Overrides Sub Log(pInfo As LogInfo, pFormatted As String)`; register via `mod_logger.AddTransport(...)` or `logger.Add(...)`.
4. **Custom enum storage (`TEnum`):** Inherit `TEnum` only when custom cache/load behavior is needed; populate items via `TEnum._IsCached` / `TEnum._AddEnumItem`, retrieve via `TEnum._GetCache(className, keyOrId)`, and format options via `TEnum._GetEnumOptions(className)`.

---

## Module Notes

- **Ownership defaults:** `TTObjectList` and `TTList<T>` default to `OwnsObjects = True`. Calling `Free()` disposes and frees all contained objects unless `OwnsObjects = False` or items were extracted via `Pop()`, `Shift()`, or `Extract()`.
- **List event suspension:** Setting `DisableEvents = True` on `TTObjectList` or `TTComposerList` bypasses all item and list lifecycle callbacks during bulk loads.
- **Compiler/Sugar runtime dependencies:** Several IDE features transpile into calls targeting `core_modules` (`mod_tlist.TTList<T>`, `mod_tenum.TEnum`, `mod_logger.Printe`, and `StackTrace.Push` / `Pop` / `Enter`), and the dependency synchronizer overwrites `data7_modules/core_modules/` on every build/sync.
- **Logger cloning & sharing:** `Logger.Clone()` deep-clones `Options` (clearing `_sharedOptions`), whereas `Logger.Child()` intentionally shares the parent's `Format` and `Transports` instances.
- **Logger timers:** `TimeStart` / `StopTimer` / `GetTimer` store active timers in a module-level `StringList` using `";"` as `NameValueSeparator`; avoid `";"` in `pLabel`.
- **Entrypoint & tests:** `core_modules` contains no `Principal.bas` entrypoint and no built-in test runner; unit and integration tests for these modules live in the extension repository.
