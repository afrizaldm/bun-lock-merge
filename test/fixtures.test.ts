import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { mergeLockfile } from "../src/index.js";
import type {
  ConflictMergeResult,
  MergeConflict,
  MergeConflictKind,
} from "../src/index.js";
import { parseJsonc } from "../src/jsonc.js";
import {
  buildSide,
  semEqual,
  semFromNode,
  type ObjectNodeVal,
  type Sem,
} from "../src/schema.js";

const FIXTURE_NAMES = [
  "dep-same-package-different-version",
  "dep-add-same-name-different-version",
  "dep-remove-vs-update",
  "workspace-version-changed-differently",
  "workspace-delete-vs-edit",
  "trusted-dependencies-top-level-conflict",
  "comment-collision-same-entry",
  "duplicate-key-in-ours",
  "unknown-top-level-field-in-theirs",
  "cross-map-delete-vs-new-reference",
] as const;

interface FixtureMeta {
  readonly name: string;
  readonly description: string;
  readonly expectedStatus: "conflict";
  readonly expectedExitCode: 1;
  readonly markerSize: number;
  readonly expectedConflicts: ReadonlyArray<{
    readonly kind: MergeConflictKind;
    readonly path: readonly string[];
  }>;
  readonly bunValidSides: readonly string[];
}

const fixturesRoot = path.resolve(process.cwd(), "fixtures");
const cliPath = path.resolve(process.cwd(), ".test-dist", "src", "cli.js");

function readFixture(
  name: string,
): {
  meta: FixtureMeta;
  texts: { base: string; ours: string; theirs: string };
} {
  const root = path.join(fixturesRoot, name);
  const meta = JSON.parse(
    fs.readFileSync(path.join(root, "fixture.json"), "utf8"),
  ) as FixtureMeta;
  const texts = {
    base: fs.readFileSync(path.join(root, "base", "bun.lock"), "utf8"),
    ours: fs.readFileSync(path.join(root, "ours", "bun.lock"), "utf8"),
    theirs: fs.readFileSync(path.join(root, "theirs", "bun.lock"), "utf8"),
  };
  return { meta, texts };
}

function parseSem(text: string): Sem {
  const parsed = parseJsonc(text);
  assert.equal(parsed.ok, true, "resolved fixture lockfile must be valid JSONC");
  if (!parsed.ok) throw new Error("invalid JSONC");
  return semFromNode(parsed.root);
}

function extractAlternative(
  block: string,
  side: "ours" | "theirs",
  markerSize: number,
): string {
  const eol = block.includes("\r\n") ? "\r\n" : "\n";
  const open = `${"<".repeat(markerSize)} ours${eol}`;
  const sep = `${"=".repeat(markerSize)}${eol}`;
  const close = `${">".repeat(markerSize)} theirs${eol}`;
  assert.ok(block.startsWith(open));
  assert.ok(block.endsWith(close));
  const inner = block.slice(open.length, block.length - close.length);
  const sepIndex = inner.indexOf(sep);
  assert.ok(sepIndex >= 0);
  return side === "ours"
    ? inner.slice(0, sepIndex)
    : inner.slice(sepIndex + sep.length);
}

function resolveFixture(
  result: ConflictMergeResult,
  side: "ours" | "theirs",
  markerSize: number,
): string {
  let text = result.text;
  const conflicts = [...result.conflicts].sort((a, b) => b.start - a.start);
  for (const conflict of conflicts) {
    const block = text.slice(conflict.start, conflict.end);
    const alternative = extractAlternative(block, side, markerSize);
    text = text.slice(0, conflict.start) + alternative + text.slice(conflict.end);
  }
  return text;
}

function lineColOf(
  text: string,
  offset: number,
): { readonly line: number; readonly column: number } {
  let line = 1;
  let column = 1;
  for (let i = 0; i < offset; i += 1) {
    if (text[i] === "\r") {
      if (text[i + 1] === "\n" && i + 1 < offset) i += 1;
      line += 1;
      column = 1;
    } else if (text[i] === "\n") {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
  }
  return { line, column };
}

test("fixtures directory contains exactly the ten contract fixtures with valid metadata", () => {
  const names = fs
    .readdirSync(fixturesRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => fs.existsSync(path.join(fixturesRoot, name, "fixture.json")))
    .sort();
  assert.deepEqual(names, [...FIXTURE_NAMES].sort());
  for (const name of FIXTURE_NAMES) {
    const { meta } = readFixture(name);
    assert.equal(meta.name, name);
    assert.equal(typeof meta.description, "string");
    assert.ok(meta.description.length > 20);
    assert.equal(meta.expectedStatus, "conflict");
    assert.equal(meta.expectedExitCode, 1);
    assert.equal(meta.markerSize, 7);
    assert.ok(Array.isArray(meta.expectedConflicts));
    assert.ok(meta.expectedConflicts.length > 0);
    assert.ok(Array.isArray(meta.bunValidSides));
    for (const side of meta.bunValidSides) {
      assert.ok(["base", "ours", "theirs"].includes(side));
    }
    for (const side of ["base", "ours", "theirs"]) {
      const sideDir = path.join(fixturesRoot, name, side);
      assert.equal(fs.existsSync(path.join(sideDir, "bun.lock")), true);
      assert.equal(fs.existsSync(path.join(sideDir, "package.json")), true);
    }
  }
});

test("all ten fixtures pass library checks, marker checks, and resolution checks", () => {
  for (const name of FIXTURE_NAMES) {
    const { meta, texts } = readFixture(name);
    const result = mergeLockfile(texts, { markerSize: meta.markerSize });
    assert.equal(result.status, "conflict", name);
    assert.equal(result.conflicts.length, meta.expectedConflicts.length, name);

    meta.expectedConflicts.forEach((expected, index) => {
      const conflict = result.conflicts[index]!;
      assert.equal(conflict.kind, expected.kind, `${name} #${index} kind`);
      assert.deepEqual(conflict.path, expected.path, `${name} #${index} path`);
      assert.equal(typeof conflict.message, "string");
      assert.ok(conflict.message.length > 0);
      assert.ok(conflict.start < conflict.end, name);
      assert.equal(
        conflict.start === 0 || result.text[conflict.start - 1] === "\n",
        true,
        `${name} #${index} marker must start at column 0`,
      );
      const block = result.text.slice(conflict.start, conflict.end);
      assert.ok(block.startsWith("<<<<<<< ours\n"), name);
      assert.ok(block.endsWith(">>>>>>> theirs\n"), name);
      assert.ok(block.includes("\n=======\n"), name);
      assert.equal(
        result.text.slice(conflict.start, conflict.end),
        block,
        name,
      );
    });
    for (let i = 1; i < result.conflicts.length; i += 1) {
      assert.ok(result.conflicts[i - 1]!.end <= result.conflicts[i]!.start);
    }
    assert.equal(result.text.includes("<<<<<<< HEAD"), false, name);
    assert.equal(result.text.includes(">>>>>>> HEAD"), false, name);

    const isInvalid = meta.expectedConflicts.some(
      (conflict) => conflict.kind === "invalid-input",
    );
    if (isInvalid) {
      const conflict = result.conflicts[0]!;
      assert.equal(conflict.kind, "invalid-input", name);
      assert.deepEqual(conflict.path, [], name);
      assert.equal(conflict.ours, true, name);
      assert.equal(conflict.theirs, true, name);
      assert.equal(conflict.start, 0, name);
      assert.equal(conflict.end, result.text.length, name);
      assert.ok(conflict.message.length > 0);
      assert.equal(result.issues.length, 1, name);
    } else {
      assert.deepEqual(result.issues, [], name);
      for (const side of ["ours", "theirs"] as const) {
        const resolved = resolveFixture(result, side, meta.markerSize);
        const resolvedSem = parseSem(resolved);
        const sideSem = parseSem(texts[side]);
        assert.equal(
          semEqual(resolvedSem, sideSem),
          true,
          `${name}: resolving every block to ${side} must match ${side} lockfile`,
        );
      }
    }

    if (name === "dep-same-package-different-version") {
      assert.equal(result.conflicts[0]!.kind, "content");
      assert.equal(result.conflicts[0]!.ours, true);
      assert.equal(result.conflicts[0]!.theirs, true);
      const leftPadLine =
        '    "left-pad": ["left-pad@1.3.0", "", {}, "sha512-XI5MPzVNApjAyhQzphX8BkmKsKUxD4LdyK24iZeQGinBN9yTQT3bFlCBy/aVx2HrNcqQGsdot8ghrjyrvMCoEA=="],';
      assert.ok(texts.ours.includes(leftPadLine));
      assert.ok(result.text.includes(leftPadLine));
      assert.ok(result.text.includes('"left-pad": "1.3.0",'));
      assert.ok(result.text.includes("is-number@7.0.0"));
      assert.ok(result.text.includes("is-number@3.0.0"));
      assert.equal(result.text.includes("is-number@6.0.0"), false);
    } else if (name === "dep-add-same-name-different-version") {
      assert.deepEqual(
        result.conflicts.map((conflict) => conflict.kind),
        ["content", "content"],
      );
      for (const conflict of result.conflicts) {
        assert.equal(conflict.ours, true);
        assert.equal(conflict.theirs, true);
      }
      assert.ok(result.text.includes('"left-pad": "1.3.0",'));
      assert.ok(result.text.includes("is-number@6.0.0"));
    } else if (name === "dep-remove-vs-update") {
      assert.deepEqual(
        result.conflicts.map((conflict) => [conflict.kind, conflict.ours, conflict.theirs]),
        [
          ["content", false, true],
          ["content", false, true],
        ],
      );
      assert.ok(result.text.includes("<<<<<<< ours\n=======\n"));
      assert.ok(result.text.includes('"left-pad": "1.3.0",'));
      assert.ok(result.text.includes("is-number@6.0.0"));
      assert.equal(result.text.includes("is-number@7.0.0"), false);
    } else if (name === "workspace-version-changed-differently") {
      assert.equal(result.conflicts.length, 1);
      assert.equal(result.conflicts[0]!.kind, "content");
      assert.deepEqual(result.conflicts[0]!.path, [
        "workspaces",
        "packages/app",
        "version",
      ]);
      assert.equal(result.conflicts[0]!.ours, true);
      assert.equal(result.conflicts[0]!.theirs, true);
      assert.ok(result.text.includes('"left-pad": "1.3.0",'));
      assert.ok(
        result.text.includes(
          '"@fixture/app": ["@fixture/app@workspace:packages/app"]',
        ),
      );
      assert.ok(result.text.includes('"version": "1.1.0"'));
      assert.ok(result.text.includes('"version": "2.0.0"'));
    } else if (name === "workspace-delete-vs-edit") {
      const conflict = result.conflicts[0]!;
      assert.equal(conflict.kind, "ambiguous");
      assert.equal(conflict.start, 0);
      assert.equal(conflict.end, result.text.length);
      assert.equal(conflict.ours, true);
      assert.equal(conflict.theirs, true);
      assert.equal(result.text.includes("packages/lib"), true);
      assert.equal(result.text.includes('"version": "1.0.0"'), true);
      assert.equal(result.text.includes('"version": "1.1.0"'), true);
      assert.equal(
        fs.existsSync(
          path.join(fixturesRoot, name, "ours", "packages", "lib"),
        ),
        false,
      );
      assert.equal(
        fs.existsSync(
          path.join(fixturesRoot, name, "theirs", "packages", "lib", "package.json"),
        ),
        true,
      );
    } else if (name === "trusted-dependencies-top-level-conflict") {
      assert.equal(result.conflicts.length, 1);
      assert.equal(result.conflicts[0]!.kind, "content");
      assert.deepEqual(result.conflicts[0]!.path, ["trustedDependencies"]);
      assert.ok(result.text.includes('"is-number",'));
      assert.ok(result.text.includes('"is-even",'));
      assert.ok(result.text.includes('"is-even": ["is-even@1.0.0"'));
      assert.ok(result.text.includes('"left-pad": ["left-pad@1.3.0"'));
    } else if (name === "comment-collision-same-entry") {
      const conflict = result.conflicts[0]!;
      assert.equal(conflict.kind, "comment");
      assert.deepEqual(conflict.path, ["packages", "is-number"]);
      assert.equal(conflict.ours, true);
      assert.equal(conflict.theirs, true);
      const block = result.text.slice(conflict.start, conflict.end);
      assert.ok(block.includes("// ours note"));
      assert.ok(block.includes("// theirs note"));
      assert.equal(result.text.includes("// base note"), false);
      const resolvedOurs = resolveFixture(result, "ours", meta.markerSize);
      const resolvedTheirs = resolveFixture(result, "theirs", meta.markerSize);
      assert.ok(resolvedOurs.includes("// ours note"));
      assert.equal(resolvedOurs.includes("// theirs note"), false);
      assert.ok(resolvedTheirs.includes("// theirs note"));
      assert.equal(resolvedTheirs.includes("// ours note"), false);
      assert.equal(semEqual(parseSem(resolvedOurs), parseSem(texts.ours)), true);
      assert.equal(semEqual(parseSem(resolvedTheirs), parseSem(texts.theirs)), true);
      assert.ok(result.text.includes('"left-pad": ["left-pad@1.3.0"'));
    } else if (name === "duplicate-key-in-ours") {
      assert.equal(result.issues.length, 1);
      const issue = result.issues[0]!;
      assert.equal(issue.side, "ours");
      assert.equal(issue.code, "duplicate-key");
      const firstKey = texts.ours.indexOf('"lockfileVersion"');
      const secondKey = texts.ours.indexOf('"lockfileVersion"', firstKey + 1);
      assert.ok(secondKey > firstKey);
      assert.equal(issue.offset, secondKey);
      const expectedLineCol = lineColOf(texts.ours, secondKey);
      assert.equal(issue.line, expectedLineCol.line);
      assert.equal(issue.column, expectedLineCol.column);
      assert.equal(issue.line, 3);
      assert.equal(issue.column, 3);
      assert.ok(issue.message.includes("lockfileVersion"));
      const open = "<<<<<<< ours\n";
      const close = "\n>>>>>>> theirs\n";
      assert.ok(result.text.startsWith(open));
      assert.ok(result.text.endsWith(close));
      const inner = result.text.slice(open.length, result.text.length - close.length);
      const sep = "\n=======\n";
      const sepIndex = inner.indexOf(sep);
      assert.ok(sepIndex >= 0);
      const oursPart = inner.slice(0, sepIndex);
      const theirsPart = inner.slice(sepIndex + sep.length);
      assert.equal(oursPart.replace(/\n$/, ""), texts.ours.replace(/\n$/, ""));
      assert.equal(theirsPart.replace(/\n$/, ""), texts.theirs.replace(/\n$/, ""));
      assert.equal(result.text.includes(texts.ours.trimEnd()), true);
      assert.equal(result.text.includes(texts.theirs.trimEnd()), true);
    } else if (name === "unknown-top-level-field-in-theirs") {
      assert.equal(result.issues.length, 1);
      const issue = result.issues[0]!;
      assert.equal(issue.side, "theirs");
      assert.equal(issue.code, "unsupported-shape");
      const keyOffset = texts.theirs.indexOf('"futureField"');
      assert.ok(keyOffset > 0);
      assert.equal(issue.offset, keyOffset);
      const expectedLineCol = lineColOf(texts.theirs, keyOffset);
      assert.equal(issue.line, expectedLineCol.line);
      assert.equal(issue.column, expectedLineCol.column);
      assert.equal(issue.line, 4);
      const conflict = result.conflicts[0]!;
      assert.equal(conflict.kind, "invalid-input");
      assert.deepEqual(conflict.path, []);
      assert.equal(conflict.ours, true);
      assert.equal(conflict.theirs, true);
      assert.equal(result.text.includes(texts.ours.trimEnd()), true);
      assert.equal(result.text.includes(texts.theirs.trimEnd()), true);
      assert.ok(result.text.includes('"futureField": { "enabled": true },'));
    } else if (name === "cross-map-delete-vs-new-reference") {
      const conflict = result.conflicts[0]!;
      assert.equal(conflict.kind, "ambiguous");
      assert.deepEqual(conflict.path, ["packages", "is-number"]);
      assert.equal(conflict.start, 0);
      assert.equal(conflict.end, result.text.length);
      assert.equal(conflict.ours, true);
      assert.equal(conflict.theirs, true);
      assert.equal(texts.ours.includes('"is-number": ["is-number@7.0.0"'), false);
      assert.equal(texts.theirs.includes('"is-number": ["is-number@7.0.0"'), true);
      assert.equal(texts.theirs.includes('"is-number": "7.0.0"'), true);
    }
  }
});

test("all ten fixtures exit 1 through the CLI direct mode with matching output and summaries", () => {
  for (const name of FIXTURE_NAMES) {
    const { meta, texts } = readFixture(name);
    const root = path.join(fixturesRoot, name);
    const expected = mergeLockfile(texts, { markerSize: meta.markerSize });
    assert.equal(expected.status, "conflict");
    const cli = spawnSync(
      process.execPath,
      [
        cliPath,
        "merge",
        path.join(root, "base", "bun.lock"),
        path.join(root, "ours", "bun.lock"),
        path.join(root, "theirs", "bun.lock"),
      ],
      { encoding: "utf8", windowsHide: true, timeout: 30000 },
    );
    assert.equal(cli.status, 1, name);
    assert.equal(cli.stdout, expected.text, name);
    assert.equal(
      cli.stderr,
      `bun-lock-merge: ${expected.conflicts.length} conflict(s); conflict markers written\n`,
      name,
    );
    assert.ok(cli.stdout.includes("<<<<<<< ours\n"), name);
    assert.ok(cli.stdout.includes("=======\n"), name);
    assert.ok(cli.stdout.includes(">>>>>>> theirs\n"), name);
  }
});

test("discrete fixtures preserve every unaffected ours leaf snippet byte-for-byte outside conflict blocks", () => {
  interface LeafRecord {
    readonly path: readonly string[];
    readonly snippet: string;
  }
  const collectLeaves = (
    object: ObjectNodeVal,
    prefix: readonly string[],
    out: LeafRecord[],
  ): void => {
    for (const [key, child] of object.children) {
      const path = [...prefix, key];
      if (child.val.kind === "leaf") {
        const member = child.val.member;
        out.push({
          path,
          snippet: child.val.doc.text.slice(member.snippetStart, member.rawEnd),
        });
      } else {
        collectLeaves(child.val, path, out);
      }
    }
  };
  const isPrefix = (
    prefix: readonly string[],
    full: readonly string[],
  ): boolean =>
    prefix.length <= full.length &&
    prefix.every((segment, index) => segment === full[index]);

  const discreteFixtures = new Set([
    "dep-same-package-different-version",
    "dep-add-same-name-different-version",
    "dep-remove-vs-update",
    "workspace-version-changed-differently",
    "trusted-dependencies-top-level-conflict",
    "comment-collision-same-entry",
  ]);
  for (const name of FIXTURE_NAMES) {
    if (!discreteFixtures.has(name)) continue;
    const { meta, texts } = readFixture(name);
    const built = buildSide("ours", texts.ours);
    assert.equal(built.ok, true);
    if (!built.ok) continue;
    const leaves: LeafRecord[] = [];
    collectLeaves(built.doc.root, [], leaves);
    assert.ok(leaves.length > 0);
    const result = mergeLockfile(texts, { markerSize: meta.markerSize });
    assert.equal(result.status, "conflict");
    let outside = "";
    let cursor = 0;
    for (const conflict of result.conflicts) {
      outside += result.text.slice(cursor, conflict.start);
      cursor = conflict.end;
    }
    outside += result.text.slice(cursor);
    for (const leaf of leaves) {
      const affected = meta.expectedConflicts.some(
        (conflict) =>
          conflict.path.length === 0 ||
          isPrefix(conflict.path, leaf.path) ||
          isPrefix(leaf.path, conflict.path),
      );
      if (affected) continue;
      assert.equal(
        outside.includes(leaf.snippet),
        true,
        `${name}: unaffected ours snippet at ${leaf.path.join(".")} must stay byte-identical`,
      );
    }
  }
});

test("fixture conflict spans are exact marker blocks", () => {
  for (const name of FIXTURE_NAMES) {
    const { meta, texts } = readFixture(name);
    const result = mergeLockfile(texts, { markerSize: meta.markerSize });
    assert.equal(result.status, "conflict");
    result.conflicts.forEach((conflict: MergeConflict) => {
      const block = result.text.slice(conflict.start, conflict.end);
      assert.ok(block.startsWith("<<<<<<< ours\n"), name);
      assert.ok(block.endsWith(">>>>>>> theirs\n"), name);
      assert.equal(
        conflict.start === 0 || result.text[conflict.start - 1] === "\n",
        true,
        name,
      );
    });
  }
});
