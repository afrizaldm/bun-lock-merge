# bun-lock-merge

[![npm version](https://img.shields.io/npm/v/bun-lock-merge)](https://www.npmjs.com/package/bun-lock-merge)
[![CI status](https://github.com/afrizaldm/bun-lock-merge/actions/workflows/ci.yml/badge.svg)](https://github.com/afrizaldm/bun-lock-merge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/afrizaldm/bun-lock-merge/blob/main/LICENSE)

Three-way merge library, CLI, and Git merge driver for Bun's `bun.lock` JSONC file.

[`bun-lock-merge`](https://www.npmjs.com/package/bun-lock-merge) is published on npm as a zero-runtime-dependency package for Node.js 20+ and Bun. It ships as ESM with TypeScript declarations and provides a library API, a CLI, and a Git merge driver. See [CHANGELOG.md](CHANGELOG.md) for release notes.

The tool is a **structural lockfile merger**. It never runs `bun install`, `git`, or network calls, and it never guesses at versions or ambiguous merges. When it cannot prove a clean edit, it writes Git-style conflict markers and exits with code 1.

## Why bun-lock-merge?

`bun.lock` is JSONC, and preserving comments, formatting, and exact entries matters. Plain text merging has no notion of lockfile structure, while regenerating a lockfile replaces both sides with a new resolution. `bun-lock-merge` takes a third path: it merges the two lockfile texts structurally, without running Bun or guessing versions.

- **Structure-aware three-way merge.** Workspaces, dependency groups, catalogs, overrides, trusted dependencies, patched dependencies, package extensions, and package tuples are merged according to their role. Different changes on two branches combine cleanly, while conflicting edits are localized to the affected entry or field; ambiguous or invalid cases produce explicit whole-file conflicts.
- **Comments and exact formatting survive.** Comments are content. Untouched regions keep their exact bytes, including whitespace, key order, trailing commas, and line endings. A clean one-sided comment edit is preserved, and a conflict is reported when both sides change the same comment or when a comment edit collides with an entry change.
- **Atomic records and no guessing.** Package entries and arrays such as `trustedDependencies` and workspace `optionalPeers` are treated as atomic values, never stitched together from both sides. If the merger cannot prove a clean result, it fails closed with standard conflict markers and exit code `1` instead of inventing a version or silently dropping data.
- **Library, CLI, and Git merge driver.** Use `mergeLockfile` directly from TypeScript or Node, run `bun-lock-merge merge` from a script, or configure the Git driver so `git merge` handles `bun.lock` automatically.
- **Small and portable.** Zero runtime dependencies, ESM, Node.js 20+, TypeScript declarations included, and support for the `bun.lock` shape written by Bun 1.4.5 and 1.5.0 (including workspace `optionalPeers`). Bun projects can install and run it with Bun, while other environments only need Node.js.

## Built for automation and programmatic workflows

Tools that resolve lockfile conflicts automatically need deterministic behavior and clear machine-readable results. `bun-lock-merge` is designed for that kind of integration as well as for interactive use:

- **Deterministic pure merge.** `mergeLockfile` has no filesystem, network, process, clock, locale, or environment access. The same input and options always produce the same result, and malformed lockfile text returns a structured conflict value instead of throwing.
- **Machine-readable conflict metadata.** Results expose `status`, merged `text`, `conflicts[]` with `kind`, `path`, `message`, `start`, and `end`, and `issues[]` with `side`, `code`, `message`, `offset`, `line`, and `column` for invalid or unsupported input. A caller can locate every conflict block directly in `result.text` without parsing human-readable diffs.
- **Predictable process contract.** The CLI exits `0` for a clean merge, `1` for a conflict result, and `2` for usage or I/O errors. Clean or conflicted result text goes to stdout or `--output`; conflict diagnostics are one stderr line with no pathname interpolation.
- **Safe file handling.** With `--output`, the CLI writes through a temporary file and atomic rename, refuses to overwrite an input path, and preserves existing destination permissions where supported. The Git driver writes only `%A`.
- **No hidden side effects.** The library, CLI, and driver never run `bun install`, invoke Git or Bun, or open network connections. After a clean merge, run `bun install --frozen-lockfile --ignore-scripts` (or `bun install --frozen-lockfile`) as the final semantic check.

## Install

Install the CLI globally with npm:

```sh
npm install --global bun-lock-merge
bun-lock-merge --version
```

Or add it to a project:

```sh
npm install bun-lock-merge
```

With Bun:

```sh
bun add bun-lock-merge
```

From a checkout without installing from the registry:

```sh
npm ci
npm run build
npm pack
npm install --global ./bun-lock-merge-0.1.0.tgz
bun-lock-merge --version
```

Or run the built entry point without installing it:

```sh
node dist/cli.js --version
node dist/cli.js --help
```

## Using with Bun

`bun-lock-merge` is designed for `bun.lock` files written by Bun. The package itself is a Node.js 20+ ESM package with zero runtime dependencies, so Bun is not required to run the tool, but Bun projects can install it with Bun and run the CLI with Bun.

In the Bun project that needs the merger:

```sh
bun add bun-lock-merge
bun run bun-lock-merge --version
bun run bun-lock-merge merge <base> <ours> <theirs> [--output <file>] [--marker-size <n>]
```

To install a local tarball instead of the registry package, run `npm ci`, `npm run build`, and `npm pack` from the repository root, then run `bun add <path-to>/bun-lock-merge-0.1.0.tgz` in the Bun project.

When running from a checkout without installing the package, the built CLI also works directly with Bun:

```sh
bun dist/cli.js merge <base> <ours> <theirs>
```

After applying a clean merge in a Bun project, run Bun's frozen lockfile check against the project's `package.json` and workspace files:

```sh
bun install --frozen-lockfile --ignore-scripts
```

To use the Git merge driver in a Bun project, add the `.gitattributes` line and configure the driver from the next section. If the package is installed locally with `bun add`, the driver command can use the project-local binary:

```sh
git config --local merge.bun-lock-merge.driver 'bun run bun-lock-merge merge-driver %O %A %B %L'
```

Bun's frozen install remains the final semantic check. `bun-lock-merge` itself never invokes Bun, Git, or network calls.

## Quickstart: direct merge

Merge three lockfiles directly with the `merge` command:

```sh
bun-lock-merge merge <base> <ours> <theirs> [--output <file>] [--marker-size <n>]
```

### Clean merge demo

The `demo/clean` directory contains three real Bun 1.4.5 lockfiles for the same workspace: `ours` adds `is-number@7.0.0` and `theirs` adds `left-pad@1.3.0`.

```sh
npm run build
tmp="./.demo-tmp"
rm -rf "$tmp" && mkdir -p "$tmp"
node dist/cli.js merge \
  demo/clean/base/bun.lock \
  demo/clean/ours/bun.lock \
  demo/clean/theirs/bun.lock \
  --output "$tmp/bun.lock"
# exit code: 0
cp -R demo/clean/merged/. "$tmp/"
(cd "$tmp" && bun install --frozen-lockfile --ignore-scripts)
rm -rf "$tmp"
```

The merged lockfile contains both dependency additions, and it passes Bun's frozen lockfile check against the merged project files.

### Conflict example

Try any fixture from `fixtures/`, for example `dep-same-package-different-version`:

```sh
node dist/cli.js merge \
  fixtures/dep-same-package-different-version/base/bun.lock \
  fixtures/dep-same-package-different-version/ours/bun.lock \
  fixtures/dep-same-package-different-version/theirs/bun.lock
```

The command prints the lockfile with conflict blocks and writes a summary to stderr:

```text
      "dependencies": {
<<<<<<< ours
        "is-number": "7.0.0",
=======
        "is-number": "3.0.0",
>>>>>>> theirs
        "kind-of": "3.2.2",
        "left-pad": "1.3.0",
      },
...
bun-lock-merge: 2 conflict(s); conflict markers written
```

Exit code is `1`. Entries outside the conflict blocks stay exactly as they were in `ours`.

### Options

| Option | Meaning |
|---|---|
| `--output <file>` | Write the result atomically to `<file>` instead of stdout. Contains both clean and conflict results. Using the same resolved path as any input is an error (exit 2). Existing destination mode is preserved where supported. |
| `--marker-size <n>` | Marker character count, integer `7..64`, default `7`. |

Options may appear before or after the three positional files. Each option may appear at most once. Unknown options, missing values, duplicate options, or extra positionals exit with code 2. Without `--output`, the result text goes to stdout with no added prefix or suffix.

## Conflict marker format

Conflicts use two-way Git conflict markers at column 0. Labels are fixed as `ours` and `theirs`; there is no `|||||||` base section and no custom label option in 0.1.0. With `--marker-size 7` (the default):

```text
<<<<<<< ours
<ours alternative, or empty for a deletion>
=======
<theirs alternative, or empty for a deletion>
>>>>>>> theirs
```

`--marker-size 11` repeats `<`, `=`, and `>` eleven times while keeping the same labels. Each separator comma is included inside the alternative when a result member follows the conflict slot, and omitted when the alternative is last. Removing the marker lines and choosing one alternative per block yields valid JSONC.

Most conflicts are localized to a member or container. A whole-file conflict wraps the entire `ours` and `theirs` texts in the same marker format in three cases: a root-level wrapper comment conflict (`kind: "comment"`, `path: []`), a workspace membership add/add or delete-vs-edit guard or the clean deletion versus new reference guard (`kind: "ambiguous"`), and invalid or unsupported input on any side (`kind: "invalid-input"`, with `issues[]` describing each failing side).

## Exit codes

| Code | Meaning | Output |
|---|---|---|
| `0` | Clean merge, or `--help` / `--version` | Clean result written to the destination or stdout; help/version printed to stdout |
| `1` | A conflict result was produced (`content`, `comment`, `ambiguous`, or `invalid-input`) | Result with conflict markers written to `--output`, the Git current file, or stdout; one stderr summary line |
| `2` | Usage or operational error: bad arguments, invalid marker size, unreadable or non-UTF-8 input, output path same as input, or write failure | Stdout empty, stderr diagnostic, destination left untouched |

Direct-mode conflict stderr is one line:

```text
bun-lock-merge: <N> conflict(s); conflict markers written
```

## Install as a Git merge driver

Commit a `.gitattributes` file on the branches that will merge:

```gitattributes
bun.lock merge=bun-lock-merge
```

Configure the driver once per clone:

```sh
git config --local merge.bun-lock-merge.name "bun.lock three-way merge driver"
git config --local merge.bun-lock-merge.driver 'bun-lock-merge merge-driver %O %A %B %L'
```

The executable must be on the `PATH` that Git uses. For a local checkout without a global install, point at the built CLI with an absolute path placeholder:

```sh
git config --local merge.bun-lock-merge.driver 'node <path-to-repo>/dist/cli.js merge-driver %O %A %B %L'
```

Do not pass a repository pathname argument in the configured driver command: Git expands placeholders through a shell, so a pathname containing shell syntax could be executed. The driver argument order is fixed as `%O %A %B %L`:

1. `%O` (`ancestor`): base file, read-only.
2. `%A` (`current`): `ours` file and the only file written, for both clean and conflict results.
3. `%B` (`other`): `theirs` file, read-only.
4. `%L` (`marker-size`): marker character count, integer `7..64`.

**Security note:** Configure the driver with exactly `%O %A %B %L`. Do not add a fifth pathname argument or a `%P` placeholder; if an existing configuration contains one, remove it. Git expands placeholders through the shell before the CLI starts, so shell syntax in a pathname could execute even though the CLI ignores a fifth `<pathname>` argument and never uses a pathname in diagnostics. Accepting that optional fifth argument after `%L` is only a compatibility measure for older configurations and does not make the Git shell invocation safe.

Driver mode writes only `%A` atomically, always prints nothing to stdout, and never invokes Git or Bun. A clean merge exits 0 with empty stderr. A conflict exits 1 with the same constant stderr line as direct mode:

```text
bun-lock-merge: <N> conflict(s); conflict markers written
```

Git records stages 1, 2, and 3 for the conflicted path when the driver exits 1, and leaves the marker text written by this tool in the working tree.

## Library usage

The package exports `mergeLockfile`, `VERSION`, and the public TypeScript types from its root entry point. There is no default export.

```ts
import { mergeLockfile } from "bun-lock-merge";

const result = mergeLockfile(
  { base, ours, theirs },
  { markerSize: 7 },
);

if (result.status === "clean") {
  console.log(result.text);
} else {
  for (const conflict of result.conflicts) {
    console.error(conflict.kind, conflict.path, conflict.start, conflict.end);
  }
  console.log(result.text);
}
```

- `status: "clean"` has `text`, empty `conflicts`, and empty `issues`.
- `status: "conflict"` has `text` with marker blocks, non-empty `conflicts` in ascending output-span order, and `issues` for `invalid-input` failures (one first issue per failing side in `base`, `ours`, `theirs` order).
- Malformed lockfile text never throws. It returns a conflict with `kind: "invalid-input"` and whole-file markers.
- `options` accepts only `{ markerSize?: number }`; unknown option keys such as `labels` throw `TypeError`. `undefined` and `null` select the default options, while other non-object values such as strings, numbers, or arrays throw `TypeError`. Invalid `markerSize` throws `RangeError`; non-string/missing input fields throw `TypeError`.
- The function is pure and deterministic: no filesystem, network, process, locale, clock, or environment access.

## Merge rules and preservation

- **Surgical edits:** a clean result is built from the `ours` text. Entries outside changed or inserted spans keep their exact bytes, including whitespace, comments, trailing commas, key order, and line endings. Only separators at edit boundaries are adjusted.
- **Fast paths:** after all sides validate, byte-identical sides return the other side verbatim. Invalid input on any side is a whole-file conflict even if the other two sides are identical.
- **Atomic entries:** `packages` entries are atomic tuples and are never pieced together from two sides. `trustedDependencies` and workspace `optionalPeers` are each one atomic array and are not set-merged. Workspace scalar fields such as `version`, `bin`, and `binDir` are atomic members.
- **Structured containers:** workspaces, workspace objects, dependency groups, `catalogs`, named catalogs, and keyed top-level maps merge field by field and key by key. Two branches can change different dependencies of the same workspace cleanly, and a field conflict is localized to that field.
- **Comments are content:** comments before a member key (including before the first member of a container), after its value or comma on the same line, and inside its value belong to that member. Wrapper comments around a structured container, including comments inside an empty container, stay with that container. One-sided comment edits are kept; different edits to the same comments, or a comment edit against a change or deletion of the same entry, conflict.
- **No guessing:** a content conflict covers the affected member. A whole-file `ambiguous` conflict is used for workspace membership delete-vs-edit/add-add conflicts and when a package is cleanly deleted on one side while the other side adds a new reference to that package (including `npm:` aliases, scoped package names, and peer-qualified package tuples).
- **Line endings:** the first `\r\n` or `\n` in `ours` selects the target line ending. Existing `ours` bytes are never re-ended; snippets copied from `theirs`, markers, and repaired syntax use the target ending.
- **Validation:** the `bun.lock` shape written by Bun 1.4.5 and 1.5.0 is supported: `lockfileVersion: 2`, optional `configVersion: 0` or `1`, `workspaces` (workspace fields `name`, `version`, `binDir`, `bin`, dependency groups, and `optionalPeers`), optional `trustedDependencies`, `patchedDependencies`, `overrides`, `catalog`, `catalogs`, `packageExtensions`, and `packages`, plus JSONC comments (`//`, `/* */`) and trailing commas. BOMs, single quotes, unquoted keys, duplicate keys at any depth, JSON nesting deeper than 128 levels, non-finite numbers, unknown fields or shapes, and other lockfile versions are rejected. Validation failures produce a whole-file conflict whose `kind` is `"invalid-input"`; each failing side is listed in `issues[]` with a `code` such as `lexical`, `syntax`, `duplicate-key`, `unsupported-version`, or `unsupported-shape`. In particular, unknown fields and shapes appear as `issues[].code: "unsupported-shape"`, not as a conflict `kind`.

## Limitations

- **Structural merger, not a Bun resolver.** `bun-lock-merge` does not resolve versions, fetch registry data, validate patches, or prove that every dependency reference resolves to a coherent package tuple, override, or catalog entry. The guards are conservative heuristics; borderline semantic cases are intentionally left as conflicts or preserved structurally.
- **Run Bun as the final semantic check.** After applying a clean merge in a real project, run `bun install --frozen-lockfile --ignore-scripts` (or `bun install --frozen-lockfile`). The tool never runs this check itself.
- Only `bun.lock` JSONC, not `bun.lockb` or other lockfiles, is supported. Lockfile regeneration is out of scope.
- Conflict labels are fixed to `ours` and `theirs`; custom labels and diff3 base sections are not supported in 0.1.0.
- Whole-file conflicts require manual resolution or regeneration because the raw sides are wrapped for safety.

## Fixtures and Bun verification

`fixtures/` contains ten real conflict fixtures built with Bun 1.4.5, each with `fixture.json`, `base/`, `ours/`, and `theirs/` project trees:

1. `dep-same-package-different-version`
2. `dep-add-same-name-different-version`
3. `dep-remove-vs-update`
4. `workspace-version-changed-differently`
5. `workspace-delete-vs-edit`
6. `trusted-dependencies-top-level-conflict`
7. `comment-collision-same-entry`
8. `duplicate-key-in-ours`
9. `unknown-top-level-field-in-theirs`
10. `cross-map-delete-vs-new-reference`

A dev-only helper checks each listed `bunValidSides` tree with Bun 1.4.5 or Bun 1.5.x (verified with Bun 1.5.0). It copies sides to temporary directories outside the repository, runs only `bun install --frozen-lockfile --ignore-scripts`, cleans up, and never uploads or publishes anything:

```sh
node scripts/verify-fixtures-bun.mjs
```

## License

MIT. Copyright (c) 2026 Afrizal Mahendra. See [LICENSE](LICENSE).

## Development

```sh
npm ci
npm run typecheck
npm run build
npm test
node scripts/verify-fixtures-bun.mjs
```

`npm test` compiles source and tests into `.test-dist/` and runs the five test files with Node's built-in test runner. Node 20+ is required; Bun 1.4.5 or 1.5.x and Git are only needed for the optional fixture verification helper and Git driver integration tests. There are no runtime dependencies; `typescript` and `@types/node` are the only dev dependencies.
