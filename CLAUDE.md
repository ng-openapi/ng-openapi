## Architecture

Read ARCHITECTURE.md before structural changes: it documents the generation
pipeline (load → parse → normalize → generate → emit), the NormalizedSpec IR,
the shared emission layer, the plugin contract, typed errors, and the
"where does X go" rules. Key invariants: generators consume the IR (never raw
specs or $refs), shared emission fragments live in packages/shared/src/emit/,
and `console.*` exists only in cli.ts.

## Commit messages and PR descriptions

PRs are squash-merged: the PR title becomes the commit subject on main and the
PR description becomes its body. release-please builds the changelogs and the
release PR from both.

Never write a `<` directly followed by a letter in a commit message, a PR title
or a PR description. That includes text inside backticks and `BREAKING CHANGE:`
footers: no `<Operation>Params`, `Observable<Item>`, `Array<string>` or
`<name>`. Write `{Operation}Params`, `Observable of Item`, `string[]` and
`{name}` instead. `&lt;` and `&gt;` are not a safe substitute.

Why: release-please reads the merged release PR body as HTML, and such text is
an unclosed tag to its parser. Only the first package in the release PR then
gets a tag and a GitHub release. The others keep their bumped version, are not
published, and are released a second time by the next release PR
(googleapis/release-please#2952). The `verify-release-tags` job in
`.github/workflows/release-please.yml` fails the run when a manifest version
has no tag, and its comment says how to recover.

If a release PR body already contains such text, replace it in the PR body with
the `{...}` form right before merging; release-please rewrites the body on
every push to main, so an earlier edit is lost.

This rule covers only text that ends up in a commit on main. Source code, docs
and code comments keep their normal `<T>` syntax.

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- For codebase questions, first run `graphify query "<question>"` when graphify-out/graph.json exists. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
