# ng-openapi — Architecture

> Contributor-facing overview. For user documentation see https://ng-openapi.dev;
> for setup and test workflows see [CONTRIBUTING.md](CONTRIBUTING.md).

## The pipeline

Every generation run flows through the same stages:

```
   load ─────────► parse ─────────► normalize ─────────► generate ─────────► emit
   spec-loader     spec-format      normalize.ts          generators          ts-morph Project
   (fs / http)     (JSON / YAML)    → NormalizedSpec      (core + plugins)    formatText() + save
                   $ref inlining
```

- **Load** (`packages/shared/src/core/spec-loader.ts`) — raw content from a file
  or URL. Pure I/O; throws `SpecLoadError`.
- **Parse** (`spec-format.ts`) — format detection + JSON/YAML parsing into a raw
  `SwaggerSpec`. Pure functions; throws `SpecParseError`.
  `SwaggerParser.create` then runs `inline-nested-refs.ts` once: deep-pointer
  `$ref`s (`#/components/schemas/X/properties/y`) are replaced by a copy of
  their target — downstream a `$ref` becomes a type name taken from its last
  segment, which for these matches no model. Only the schema roots
  (`components/schemas`, `definitions`) are inlined; a deep pointer into any
  other root is passed through and warned about, naming the dangling type it
  will emit. Parse time is upstream of _both_ raw-spec readers and the IR, so
  one pass fixes every consumer; top-level refs are left alone to keep
  generating imported models; keys sitting next to a deep `$ref` are kept and
  win over the target's — with a warning when one
  overrides a _type-bearing_ key the target defines, the one case where that
  choice changes the emitted type; an annotation-only override (`description`,
  `example`) is the ordinary authoring shape and stays silent.
  `validateInput` runs _before_ this pass, so the hook judges the document as
  authored. A pointer it refuses — unresolvable, cyclic, aimed at a non-schema
  value, not addressing a schema _position_ (`.../properties` is a plain object
  but a map, not a schema), or past the expansion depth/node caps that bound
  combinatorial fan-out — stays in place and reports through `onWarning`, once
  per cause _and_ ref (plus, for sibling findings, per colliding key set, since
  _which_ siblings collide belongs to the use site, not the ref). A refusal does
  not stop the walk, so refs nested under a broken one are still reached, and
  past ten messages per cause the remaining refs are named in a single tail —
  the cap bounds line count, never which refs the user is told about. Payload
  positions (`example`, `default`, `enum`, …) are not walked at all: their
  contents are the user's data, and a `$ref`-shaped example is not a reference.
  Anything the pass can still throw is re-wrapped as `SpecParseError` so hosts
  keep branching on the typed errors.
- **Normalize** (`normalize.ts`) — resolves _every_ Swagger 2.0 vs OpenAPI 3.x
  difference exactly once and precomputes what generators would otherwise
  re-derive (`pathParams`, `queryParams`, `hasBody`, `bodyKind`, `isMultipart`,
  `responseType`, resolved `$ref`s, …). Output: **`NormalizedSpec`** /
  **`NormalizedOperation`** — the one internal model (the "IR").
  Operation-level `$ref`s to reusable parameters, responses and request
  bodies are replaced by their component in `extractPaths`, before anything
  is derived from them; `component-resolver.ts` matches the _whole_ pointer
  (`#/components/responses/X`, 2.0 `#/responses/X`, …), follows
  component-to-component chains with a cycle guard, and says why a ref does
  not resolve. Such a ref is warned about and left out, so the IR never
  carries one.
  A request body on a method no browser sends one with (`GET`, `HEAD`) is
  warned about and left out the same way, so generators never look at the
  method before sending a body. What they bind is narrower than what the IR
  carries. A form — `multipart/form-data`, `application/x-www-form-urlencoded`
  — is bound field by field, and contributes only the top-level `properties`
  of its schema. Any other body is one argument, by how `HttpClient` sends
  it (`utils/functions/media-types.ts`): a JSON document, also under a
  `+json` or parameterised content key; text, as a `string`; anything else,
  as a `Blob`. That is read off the parts of the media type's name, never
  off a substring of it, and it is the request side's own answer: the
  response side's `inferResponseTypeFromContentType` asks how to read what
  came back, and settles some types the other way. `*/*` and
  `application/*` name no type, so there the body's schema decides. A
  sequential type or another `multipart` type is not one value to pass and
  is not bound. The normalizer records the content key the body is bound
  under (`bodyContentKey`, where its schema is) and the `Content-Type` the
  request declares (`bodyContentType`): that key as written, or none where
  the value sent states its own type — under a range, or several binary
  types. The three keys a body was always bound under keep their
  precedence: `multipart/form-data`, `application/x-www-form-urlencoded`
  and `application/json`, written exactly so, come first, and a form under
  a key with parameters is read only where an operation declares none of
  them. Among other JSON types, or among text types, the first declared is
  bound, and that is warned about, because the method is then typed from
  one of several documents.
  A form that lists no fields stays in the IR with an empty field list
  and is warned about here, because the method then sends no body. So is a
  body declared only under a content type nothing binds, and a field that
  only the urlencoded form lists when an operation declares both forms
  (multipart is the one sent): each is input the caller has no argument for. Which
  body a request actually carries is the operation's `bodyKind` — unset
  when it carries none — and every client reads that one field rather than
  re-deriving it from `hasBody`, `isMultipart` and `isUrlEncoded`, which
  describe what the spec declared. The `Content-Type` has one place too,
  `defaultContentType` in `emit/headers.emit.ts`, which reads `isMultipart`,
  `isUrlEncoded` and `bodyContentType`. `hasBody` has no part in it: a
  request that sends no body declares none.
  The methods themselves are the path-item fields `extractPaths` lists,
  OpenAPI 3.2's `query` (the HTTP QUERY method) among them, plus whatever
  a path item declares under 3.2's `additionalOperations`. None needs a
  rule of its own: each is a method that carries a body, so it keeps one.
  A method that is declared and not generated — TRACE, CONNECT and
  TRACK, which no browser sends, and JSONP, which Angular refuses, turns
  into a script-tag request or sends, depending on the app's `HttpClient`
  setup — is skipped there with a warning. A method declared
  under `additionalOperations` is spec text, not one of a fixed set of
  words: a generator that emits it writes it through
  `emit/literal.emit.ts`, like any other text from the spec.
  OpenAPI 3.2's `in: querystring` parameter, one parameter that is the
  whole query string, is resolved here as well. Form-encoded, its
  properties are `key=value` pairs like any query parameter, so they are
  added to `queryParams` and no generator learns about the location. As
  JSON or text it is one value sent in one piece: the operation's
  `queryString`, which `emit/url.emit.ts` appends to the URL.
  A success response in a sequential media type (JSON Lines, JSON text
  sequences, Server-Sent Events) is recorded as `responseSequence`: with
  OpenAPI 3.2's `itemSchema` it is a stream, with an array `schema` it is
  complete. A `schema` that describes one value rather than an array of
  them is read as the item schema too: that is how a stream was written
  before 3.2, and the one reading under which the type is true. The items
  of an event stream are events, so a schema there that has no `data`
  property is warned about and replaced by the event's own shape. Either
  way the response is fetched as text — `JSON.parse` fails on the
  second item — and split by the readers of the generated
  `utils/http-stream.ts`, whose names both clients take from
  `emit/sequence.emit.ts`. The date interceptor converts JSON bodies and
  sees these as text, so with `dateType: "Date"` the class that parses the
  items passes them through it (`revivesDates`, `emitDateReviver` in the
  same file).
  Enum member names are resolved here too (`enum-member-names.ts`): the
  sources the config enables — `enumNameExtensions` (`x-enum-varnames`,
  `x-enumNames`, …), then the JSON description of
  `generateEnumBasedOnDescription` — are validated, sanitized into
  identifiers and attached to each top-level enum definition as
  `enumMemberNames`. The enum builder takes its member names from that field
  alone; a new naming source is a new branch in that module, not a new read
  of the spec in a generator.
- **Generate** — each generator turns the IR into ts-morph structures. The
  orchestrator (`packages/ng-openapi/src/lib/core/generator.ts`) sequences them
  and stays pure: no logging, results returned as `GenerationResult`, progress
  via the optional `Reporter`.
- **Emit** — everything is written through one shared ts-morph `Project`;
  `formatText()` is the single authority for generated-code layout (templates
  never hand-roll indentation).

## Package layout and boundaries

Boundaries are enforced by `@nx/enforce-module-boundaries` (scope tags, see
`eslint.config.mjs`); a violation fails lint.

| Package               | Tag             | May depend on    |
| --------------------- | --------------- | ---------------- |
| `packages/shared`     | `scope:shared`  | nothing internal |
| `packages/ng-openapi` | `scope:core`    | shared           |
| `packages/plugins/*`  | `scope:plugin`  | shared           |
| `packages/testing`    | `scope:testing` | everything       |

`@ng-openapi/shared` is **bundled, not published**: tsup inlines its sources
into each publishable package. Its public API is the explicit export list in
`packages/shared/src/index.ts` — anything not exported there is internal and
free to change.

## Key design decisions

### One normalized model (IR)

Generators never see `definitions` vs `components.schemas`, body parameters vs
`requestBody`, or raw `$ref`s — the normalizer already handled them. If a
generator needs a new per-operation fact, **add it to `NormalizedOperation` in
the normalizer**, don't re-derive it at the call site.

Argument identifiers are the counter-example that sharpens the rule. A
parameter's TypeScript identifier is needed where the parameter is declared
_and_ at every use site (`emit/url.emit.ts`, `emit/query-params.emit.ts`, the
form-data blocks), and it cannot be derived one name at a time: wire names are
free-form, so `filter[name]` and `filter.name` both camelCase onto
`filterName`, and `options[]` collides with the method's own `options`
parameter. But _which_ names are already taken is a property of the code being
emitted, not of the spec — the core service binds `observe`/`options`, the
httpResource plugin binds `resourceOptions`/`requestOptions`. So this one is
**not** on `NormalizedOperation`: each generator calls
`resolveArgumentNames(operation, config, <its own ArgumentNameProfile>)`, a pure
function, and every call site of that generator gets the same answer. Read the
returned map (`names.of(wireName)`, `names.body`); never `camelCase(param.name)`
in a generator.

### Shared emission layer

All string-template fragments used by more than one method-body generator live
in `packages/shared/src/emit/` (URL construction, query params, headers, form
bodies, request-option entries). The http-resource plugin's signal-aware reads
are a parameter of these helpers, not a fork. A change to, say, header emission
is a one-file change.

The plugin generates resources for the read methods only — GET and QUERY — and
QUERY is why it binds request bodies at all. A resource's request function and
a service method are different scopes with different names already taken, so
the form emitters take the name of the container they append to from the
caller instead of fixing one.

### Model imports

Service, resource and request-parameter files name their models as text and
take the imports from the language service (`fixMissingImports()`), which
supplies `RequestOptions`, the request-parameter interfaces and the stream
readers the same way. It gets models wrong in two ways (#147). It imports a
name only when TypeScript cannot resolve it, so a model named like a global —
`Document`, `Event`, `Error` — is left bound to the global. And a name that
does not resolve it imports from the module it ranks first among those
exporting one: a module the file imports from already comes before any other,
and of two new imports the one with the shorter path. So a model named
`Subscription` or `Version` comes from rxjs or Angular. Either way the
signature is typed with the wrong thing, and compiles.

So no generator calls `fixMissingImports()` itself. `emitMissingImports`
(`packages/shared/src/emit/model-imports.emit.ts`) notes what the file imports
and declares, runs the fix, and then imports from the models barrel every name
it was given — the models, plus the request-parameter interfaces for a
service — that the file references and the fix left unbound or bound
elsewhere. What it is given comes from `modelImportSource`, so the callers
cannot differ on `naming.models` or on the built-in types below. A reference
is a type name without type arguments: no model takes any, so `Array<T>` and
`Observable<T>` are the generated code's own.

What the file imported or declared before the fix ran is the generator's, and
a model of that name is not imported over it (`HttpParams`). That only holds
for a type the generator imports itself. `ServerSentEvent`, the one type of
`utils/http-stream.ts` a signature names, was left to the fix, and with a
schema of that name the fix took `../models`, the shorter path. So a service
that streams plain events writes that import out, while the readers stay with
the fix.

Neither is a model imported over a built-in the generated code uses under that
name: a global used as a value (`new FormData()`), a generic used in the same
file, or a type listed by `emittedBuiltInTypes`. That is `Blob`, `ArrayBuffer`,
and `Date` where `dateType` is `"Date"`, the one setting that puts it in a
signature. They are a list because a bare `Blob` in a signature does not say
whether it came from a schema; a generator that starts naming another built-in
type that way adds it there, and a test holds the list against what the
generator emits, in both directions.

Each of these collisions is a warning: the reference keeps the wrong type
until the name changes. For a schema that is a rename in the spec or
`naming.models`. A request-parameter interface is named by its operation, so
there it is another operationId, and the warning says which of the two.

The model files are outside all of this. A schema named `Blob`, or `Date`
with `dateType: "Date"`, is declared next to properties that mean the
built-in, and takes them over without a warning.

### Zod component schemas

The zod plugin emits each component schema an operation reaches as one const in
`validators/schemas.ts` and refers to it by identifier. Inlining the target of
every `$ref` never finished on a recursive schema and grew exponentially on
shared ones (#149). `ZodComponentSchemas` owns the consts, keyed by component
and by the options that change the output (`coerce`, `strict`, read-only
stripping — the last only where a read-only property is reachable). What
depends on the place of use — optional, nullable, default — is applied at the
reference, never in the const.

Consts are written in the order they complete, so a plain reference is always
to an initialized one. A reference to a schema still being built becomes a
getter on the enclosing property, or `z.lazy` where there is no property; the
latter needs an `any` annotation, because TypeScript cannot infer it. Nothing
emitted may read an object's shape while the module loads: that is why strict
objects are `z.strictObject(...)` and not `z.object(...).strict()`, which
type-checks and then throws on import. The file is left out of the barrel, so
its names are not public API.

A cycle through `allOf`/`oneOf`/`anyOf` alone never moves on to another value,
so its validator would recurse until the stack overflows. `closesComposition`
finds such a cycle in the spec, and the reference becomes `z.any()` with a
warning.

### Segregated config views

`GeneratorConfig` is the user-facing shape; generators declare the slice they
consume (`TypeGenOptions`, `MethodGenOptions`, `TypeMappingConfig`, …).
TypeScript's structural typing lets callers keep passing the full config.
Only the CLI/orchestrator boundary and the plugin contract see all of it.

### Pure core, presenting CLI

`generateFromConfig()` returns `{ client, filesWritten, warnings, durationMs }`
and accepts a `Reporter` (`onPhase`, `onWarning`); it never logs. `console.*`
exists **only** in `cli.ts` — this is asserted culturally and by grep, and it is
what keeps the library embeddable and testable.

### Angular version requirements are warnings

The published peer ranges state what the generator as a whole needs
(`>=15`, `>=19.2` for the http-resource plugin). A feature that needs a newer
Angular — `@Service()` from 22, the HTTP QUERY method from 22.3 — is never a
peer range, which would lock out everyone not using it, and never a hard
failure: the workspace that runs the CLI is not always the one that compiles
the output. `generateFromConfig` compares the detected `@angular/core`
(`core/angular-version.ts`) against the feature's minimum and reports through
`onWarning`; an Angular it cannot detect is unknown, not too old.

### Typed errors

User-facing failures are typed (`packages/shared/src/errors.ts`):
`SpecLoadError` (input unreadable), `SpecParseError` (content unusable),
`ConfigLoadError` (config file unreadable), `ConfigValidationError` (invalid
config, collects all issues), `OutputConflictError` (a scaffold file at the
output path that ng-openapi did not write), `InvalidIdentifierError`,
`DuplicateGeneratedNameError` and `UnresolvedPathTemplateError` (a name or path
that cannot be emitted). Hosts branch on `instanceof`, never on message text —
messages are presentation.

They carry a non-enumerable brand listing their lineage, so `instanceof` also
recognizes an error thrown by a plugin's own bundled copy of this module.
`@ng-openapi/shared` is inlined into each published plugin, so the same class
exists more than once at runtime and the prototype chain alone would not match.

Problems the run survives go to the `onWarning` sink (an unresolvable `$ref`,
two models whose file names collide — see `model-file-registry.ts`): output is
still produced, so the user must be told which construct is wrong. Say what the
consumer will actually see — generated files ship `@ts-nocheck`, so these
degrade to a silently wrong type rather than a compile error, and a warning
promising "will not compile" is false. Silent degradation is never acceptable.

### Plugin contract

Plugins are classes constructed with a single `PluginGeneratorContext`
(`{ spec, project, config, onWarning }`) and implement
`generate(outputRoot)`. They get the same treatment as core generators:
IR in, files out through the shared project, warnings through the sink.
Documented for third parties in `docs/guide/plugin-authoring.md`.

### Project as the manifest

The shared ts-morph `Project` is the source of truth for what a run generated.
Index generators derive their export lists from it
(`listGeneratedFileNames()` in `packages/shared/src/utils/project.utils.ts`),
never from `fs.readdirSync` on the output tree: the filesystem may hold stale
files from earlier runs, and a path-less spec legitimately generates no
`services/` directory at all. The corollary: a generator that decides not to
emit a file must remove it from the Project rather than leave it unsaved —
otherwise it would show up in indexes and `filesWritten`.

The same rule covers files that are not TypeScript. The npm package scaffold
(`package-scaffold.generator.ts`: package.json, ng-package.json, tsconfig.json,
README.md, .gitignore) registers them through `emitJsonFile`/`emitTextFile`
(`packages/shared/src/emit/text-file.emit.ts`) so they ride the single
`project.save()` and appear in `filesWritten`; ts-morph keeps their text
verbatim as long as nothing formats them, and the `Deferred` script kind
keeps a README out of the compiler program so auto-import and the checker
never see it (the parser still runs, which is why import scans skip non-TS
script kinds).
The scaffold runs after every other generator because it reads
package.json's peer dependencies off the manifest too
(`listImportedPackageNames()`): a plugin's runtime imports become peer
dependencies without the core importing the plugin.

### Spec text never reaches emitted code unescaped

Wire names, property names and header values are free-form text. Interpolating
them into generated source is how #125 kept recurring, in five different
positions. `packages/shared/src/emit/literal.emit.ts` is the only place that
decides how: `quoteLiteral` for a string literal, `emitObjectKey` for an
object-literal key (`__proto__` must be a computed key or it invokes the
prototype setter and creates no property), `emitPropertyName` for a declaration,
`escapeTemplateLiteral` inside a template literal, and `emitDocs` for a JSDoc
block — a description containing `*/` closes the comment, and everything after
it is emitted as code that compiles. There is deliberately one
implementation — the four near-copies that preceded it each missed a different
character, and the one that escaped nothing shipped syntactically invalid
TypeScript while generation reported success.

### One write per run

Generators build files into the shared `Project` and never save.
`generateFromConfig` calls `project.save()` once, after every generator has
succeeded, so a failure leaves the output directory untouched instead of
half-written. A generator that decides not to emit a file removes it from the
Project (see above).

## Safety nets

- **Golden suite** — every generated file from 6 spec fixtures × config
  variants is snapshot-compared byte-for-byte. Structural refactors must keep
  them identical; intentional output changes are the review artifact.
- **Compile-check suite** — generates from live/local specs and type-checks the
  output with `strict` + `noImplicitAny`, after stripping the shipped
  `@ts-nocheck` pragma. The generated code is provably strict-clean.
- **Binding check** — `expectModelReferencesBound` asks the checker where each
  type reference named like a model is declared, in the files
  `emitMissingImports` writes the imports of. Strict-clean is not the same as
  bound to the right thing: a model named like a global compiles against the
  global. The hosted compile-check runs it too, and leaves aside the names the
  run warned about (`collidingNames`).
- **Unit tests** — parser/normalizer/emitters/type units directly.
- **Package-scaffold build test** — generates with the `package` option and
  builds the output with a real ng-packagr, resolved from the workspace's own
  `node_modules`. Golden snapshots lock what the scaffold files say; only a
  build shows they are right.
- **Knowledge graph** — `graphify update .` after structural changes; god-node
  degrees and cycle counts are tracked in PRs.

## Where does X go?

| You're adding…                                 | It goes…                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A new per-operation derived fact               | `normalize.ts` + `NormalizedOperation`                                                                                                                                                                                                                                                                                                                                                                                               |
| Resolving a `$ref` parameter, body or response | `utils/functions/component-resolver.ts`, applied in `extractPaths` — generators never dereference operation parts                                                                                                                                                                                                                                                                                                                    |
| A code fragment used by ≥2 generators          | `packages/shared/src/emit/`                                                                                                                                                                                                                                                                                                                                                                                                          |
| Anything that puts spec text into emitted code | `emit/literal.emit.ts` — never a local escaper                                                                                                                                                                                                                                                                                                                                                                                       |
| A new generator option                         | `GeneratorConfig` + the narrow view that consumes it + `config-validation.ts`                                                                                                                                                                                                                                                                                                                                                        |
| A new output file kind for the core            | a generator under `packages/ng-openapi/src/lib/generators/`                                                                                                                                                                                                                                                                                                                                                                          |
| A file that is not TypeScript (JSON, Markdown) | through the shared Project via `emit/text-file.emit.ts` — never `fs.writeFile` from a generator, which would bypass the single save and `filesWritten`                                                                                                                                                                                                                                                                               |
| An alternative client flavor                   | a plugin package implementing `PluginGeneratorContext`                                                                                                                                                                                                                                                                                                                                                                               |
| A new user-facing failure mode                 | a typed error in `packages/shared/src/errors.ts` (or extend an existing one)                                                                                                                                                                                                                                                                                                                                                         |
| A degradation the run survives                 | a message through the `onWarning` sink — never a silent fallback                                                                                                                                                                                                                                                                                                                                                                     |
| A raw-spec fixup every consumer needs          | a parse-time pass in `packages/shared/src/core/`, run from `SwaggerParser.create` (see `inline-nested-refs.ts`)                                                                                                                                                                                                                                                                                                                      |
| A string/name helper                           | `packages/shared/src/utils/` — and export it from the barrel only if consumers outside shared need it                                                                                                                                                                                                                                                                                                                                |
| A rule about which generated names may coexist | `packages/shared/src/utils/functions/` — `argument-names.ts` (parameters, per-emitter profile), `method-names.ts` (methods vs. class members), `controller-groups.ts` (files, case-insensitive), `distinct-member-names.ts` (the shared assertion). The _rule_ lives here once; a generator may keep its own bookkeeping of names it has already handed out (`ModelFileRegistry`, `reserveInterfaceName`, `assertDistinctTypeNames`) |
| Console output                                 | `cli.ts`. Nowhere else.                                                                                                                                                                                                                                                                                                                                                                                                              |
| Config-file loading / normalizing              | `core/config-loader.ts` — not `cli.ts`, which runs the CLI on import and so cannot be tested                                                                                                                                                                                                                                                                                                                                         |
