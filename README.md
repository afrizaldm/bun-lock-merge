# bun-lock-merge

Three-way merge library, CLI, and Git merge driver for Bun's `bun.lock` JSONC file.

**Status: local-only 0.1.0, not published to npm.** This package is `"private": true` with `"license": "UNLICENSED"` and has no license file yet. It has **zero runtime dependencies** and targets Node.js 20+ with ESM.

The tool is a **structural lockfile merger**. It never runs `bun install`, `git`, or network calls, and it never guesses at versions or ambiguous merges. When it cannot prove a clean edit, it writes Git-style conflict markers and exits with code 1.

## Install locally

From the repository root:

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

0.1.0 is packed and installed from a local tarball only. There is no registry publication, no remote repository metadata, and no publish configuration in `package.json`.

## Using with Bun

`bun-lock-merge` is designed for `bun.lock` files written by Bun. The package itself is a Node.js 20+ ESM package with zero runtime dependencies, so Bun is not required to run the tool, but Bun projects can install the packed tarball locally and run the CLI with Bun.

From the repository root, create the local tarball first:

```sh
npm ci
npm run build
npm pack
```

Then, in the Bun project that needs the merger:

```sh
bun add <path-to>/bun-lock-merge-0.1.0.tgz
bun run bun-lock-merge --version
bun run bun-lock-merge merge <base> <ours> <theirs> [--output <file>] [--marker-size <n>]
```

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
git config --local merge.bun-lock-merge.driver 'bun run bun-lock-merge merge-driver %O %A %B %L "%P"'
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
        "left-pad": "1.3.0",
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

Whole-file conflicts cover invalid input, unknown shapes, workspace membership ambiguity, and the clean deletion versus new reference guard. In those cases the entire `ours` and `theirs` texts are wrapped in the same marker format.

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
git config --local merge.bun-lock-merge.driver 'bun-lock-merge merge-driver %O %A %B %L "%P"'
```

The executable must be on the `PATH` that Git uses. For a local checkout without a global install, point at the built CLI with an absolute path placeholder:

```sh
git config --local merge.bun-lock-merge.driver 'node <path-to-repo>/dist/cli.js merge-driver %O %A %B %L "%P"'
```

The driver argument order is fixed as `%O %A %B %L %P`:

1. `%O` (`ancestor`): base file, read-only.
2. `%A` (`current`): `ours` file and the only file written, for both clean and conflict results.
3. `%B` (`other`): `theirs` file, read-only.
4. `%L` (`marker-size`): marker character count, integer `7..64`.
5. `%P` (`pathname`): diagnostic only; labels remain `ours`/`theirs` and the pathname never changes what is written. It is JSON-quoted in driver diagnostics.

Driver mode writes only `%A` atomically, always prints nothing to stdout, and never invokes Git or Bun. A clean merge exits 0 with empty stderr. A conflict exits 1 with stderr:

```text
bun-lock-merge: <N> conflict(s) in "<JSON-quoted pathname>"; conflict markers written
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
- Invalid `markerSize` throws `RangeError`; non-string/missing input fields throw `TypeError`.
- The function is pure and deterministic: no filesystem, network, process, locale, clock, or environment access.

## Merge rules and preservation

- **Surgical edits:** a clean result is built from the `ours` text. Entries outside changed or inserted spans keep their exact bytes, including whitespace, comments, trailing commas, key order, and line endings. Only separators at edit boundaries are adjusted.
- **Fast paths:** after all sides validate, byte-identical sides return the other side verbatim. Invalid input on any side is a whole-file conflict even if the other two sides are identical.
- **Atomic entries:** `packages` entries are atomic tuples and are never pieced together from two sides. `trustedDependencies` is one atomic array and is not set-merged. Workspace scalar fields such as `version`, `bin`, and `binDir` are atomic members.
- **Structured containers:** workspaces, workspace objects, dependency groups, `catalogs`, named catalogs, and keyed top-level maps merge field by field and key by key. Two branches can change different dependencies of the same workspace cleanly, and a field conflict is localized to that field.
- **Comments are content:** comments before a member key, after its value or comma on the same line, and inside its value belong to that member. Wrapper comments around a structured container stay with that container. One-sided comment edits are kept; different edits to the same comments, or a comment edit against a change or deletion of the same entry, conflict.
- **No guessing:** a content conflict covers the affected member. A whole-file `ambiguous` conflict is used for workspace membership delete-vs-edit/add-add conflicts and when a package is cleanly deleted on one side while the other side adds a new reference to that package (including `npm:` aliases and scoped package names).
- **Line endings:** the first `\r\n` or `\n` in `ours` selects the target line ending. Existing `ours` bytes are never re-ended; snippets copied from `theirs`, markers, and repaired syntax use the target ending.
- **Validation:** Bun 1.4.5's `bun.lock` shape is supported: `lockfileVersion: 2`, optional `configVersion: 0` or `1`, `workspaces`, optional `trustedDependencies`, `patchedDependencies`, `overrides`, `catalog`, `catalogs`, `packageExtensions`, and `packages`, plus JSONC comments (`//`, `/* */`) and trailing commas. BOMs, single quotes, unquoted keys, duplicate keys at any depth, JSON nesting deeper than 128 levels, non-finite numbers, unknown fields or shapes, and other lockfile versions are rejected as `invalid-input` or `unsupported-shape` whole-file conflicts.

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

A dev-only helper checks each listed `bunValidSides` tree with Bun 1.4.5. It copies sides to temporary directories outside the repository, runs only `bun install --frozen-lockfile --ignore-scripts`, cleans up, and never uploads or publishes anything:

```sh
node scripts/verify-fixtures-bun.mjs
```

## Development

```sh
npm ci
npm run typecheck
npm run build
npm test
node scripts/verify-fixtures-bun.mjs
```

`npm test` compiles source and tests into `.test-dist/` and runs the five test files with Node's built-in test runner. Node 20+ is required; Bun 1.4.5 and Git are only needed for the optional fixture verification helper and Git driver integration tests. There are no runtime dependencies; `typescript` and `@types/node` are the only dev dependencies.
