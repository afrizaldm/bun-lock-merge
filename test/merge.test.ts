import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as publicModule from "../src/index.js";
import { mergeLockfile } from "../src/index.js";
import type {
  ConflictMergeResult,
  MergeResult,
} from "../src/index.js";
import { parseJsonc } from "../src/jsonc.js";
import { semEqual, semFromNode, type Sem } from "../src/schema.js";

interface LockOptions {
  workspaces?: Record<string, unknown>;
  packages?: Record<string, unknown>;
  extra?: Record<string, unknown>;
  configVersion?: number | null;
}

const WORKSPACE_TUPLE = ["@fixture/app@workspace:packages/app", "", {}];

function buildLock(options: LockOptions = {}): string {
  const extra = options.extra ?? {};
  const object: Record<string, unknown> = { lockfileVersion: 2 };
  if (options.configVersion !== null) {
    object.configVersion = options.configVersion ?? 1;
  }
  object.workspaces = options.workspaces ?? { "": { name: "root" } };
  for (const key of [
    "trustedDependencies",
    "patchedDependencies",
    "overrides",
    "catalog",
    "catalogs",
    "packageExtensions",
  ]) {
    if (Object.prototype.hasOwnProperty.call(extra, key)) {
      object[key] = extra[key];
    }
  }
  object.packages = options.packages ?? {};
  for (const [key, value] of Object.entries(extra)) {
    if (!Object.prototype.hasOwnProperty.call(object, key)) {
      object[key] = value;
    }
  }
  return `${JSON.stringify(object, null, 2)}\n`;
}

interface SimpleOptions {
  appDeps?: Record<string, string> | null | undefined;
  appVersion?: string | undefined;
  packages?: Record<string, unknown> | undefined;
  extra?: Record<string, unknown> | undefined;
  workspaces?: Record<string, unknown> | undefined;
  configVersion?: number | null | undefined;
}

function simpleLock(options: SimpleOptions = {}): string {
  const appDeps =
    options.appDeps === undefined
      ? { "is-number": "7.0.0", "left-pad": "1.3.0" }
      : options.appDeps;
  const workspaces =
    options.workspaces ??
    {
      "": { name: "root" },
      "packages/app": {
        name: "@fixture/app",
        version: options.appVersion ?? "1.0.0",
        ...(appDeps !== null ? { dependencies: appDeps } : {}),
      },
    };
  const packages =
    options.packages ??
    {
      "@fixture/app": WORKSPACE_TUPLE,
      "is-number": ["is-number@7.0.0", "", {}],
      "left-pad": ["left-pad@1.3.0", "", {}],
    };
  const lockOptions: LockOptions = {
    workspaces,
    packages,
  };
  if (options.extra !== undefined) lockOptions.extra = options.extra;
  if (options.configVersion !== undefined) {
    lockOptions.configVersion = options.configVersion;
  }
  return buildLock(lockOptions);
}

function merge(
  base: string,
  ours: string,
  theirs: string,
  markerSize?: number,
): MergeResult {
  return mergeLockfile(
    { base, ours, theirs },
    markerSize === undefined ? undefined : { markerSize },
  );
}

function assertClean(result: MergeResult): asserts result is Extract<MergeResult, { status: "clean" }> {
  if (result.status !== "clean") {
    assert.fail(
      `expected clean, got ${result.status}: ${JSON.stringify(result.conflicts)}`,
    );
  }
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.issues, []);
}

function assertConflict(result: MergeResult): asserts result is ConflictMergeResult {
  if (result.status !== "conflict") {
    assert.fail("expected conflict result");
  }
  assert.ok(result.conflicts.length > 0);
  for (let i = 1; i < result.conflicts.length; i += 1) {
    assert.ok(result.conflicts[i - 1]!.start < result.conflicts[i]!.end);
  }
}

function parseSem(text: string): Sem {
  const parsed = parseJsonc(text);
  assert.equal(parsed.ok, true, "expected valid JSONC");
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
  assert.ok(block.startsWith(open), "block must start with opening marker");
  assert.ok(block.endsWith(close), "block must end with closing marker line");
  const inner = block.slice(open.length, block.length - close.length);
  const sepIndex = inner.indexOf(sep);
  assert.ok(sepIndex >= 0, "block must contain separator marker");
  return side === "ours"
    ? inner.slice(0, sepIndex)
    : inner.slice(sepIndex + sep.length);
}

function resolveConflict(
  result: ConflictMergeResult,
  side: "ours" | "theirs",
  markerSize = 7,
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

function assertConflictResolvesToSides(
  result: ConflictMergeResult,
  ours: string,
  theirs: string,
  markerSize = 7,
): void {
  for (const side of ["ours", "theirs"] as const) {
    const resolved = resolveConflict(result, side, markerSize);
    const resolvedSem = parseSem(resolved);
    const sideSem = parseSem(side === "ours" ? ours : theirs);
    assert.equal(
      semEqual(resolvedSem, sideSem),
      true,
      `resolved ${side} output must be semantically equal to ${side}`,
    );
  }
}

function countOccurrences(text: string, needle: string): number {
  let count = 0;
  let index = 0;
  while (true) {
    const found = text.indexOf(needle, index);
    if (found === -1) return count;
    count += 1;
    index = found + needle.length;
  }
}

test("public library contract exports, version, and purity checks", () => {
  assert.deepEqual(Object.keys(publicModule).sort(), [
    "VERSION",
    "mergeLockfile",
  ]);
  assert.equal("default" in publicModule, false);
  assert.equal(publicModule.VERSION, "0.1.0");
  assert.equal(typeof publicModule.mergeLockfile, "function");
  const packageJson = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), "package.json"), "utf8"),
  ) as Record<string, unknown>;
  assert.equal(packageJson.name, "bun-lock-merge");
  assert.equal(packageJson.version, "0.1.0");
  assert.equal(publicModule.VERSION, packageJson.version);
  assert.equal("private" in packageJson, false);
  assert.equal(packageJson.license, "MIT");
  assert.deepEqual(packageJson.publishConfig, { access: "public" });
  assert.equal(
    (packageJson.repository as { url?: string }).url,
    "git+https://github.com/afrizaldm/bun-lock-merge.git",
  );
  assert.equal(packageJson.type, "module");
  assert.deepEqual(packageJson.engines, { node: ">=20" });
  assert.equal("dependencies" in packageJson, false);
  const devDependencies = packageJson.devDependencies as Record<string, string>;
  assert.deepEqual(Object.keys(devDependencies).sort(), [
    "@types/node",
    "typescript",
  ]);

  const base = simpleLock();
  const result = mergeLockfile({ base, ours: base, theirs: base });
  assertClean(result);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.issues, []);
  assert.equal(result.text, base);
  assert.equal(
    mergeLockfile({ base, ours: base, theirs: base }).text,
    result.text,
  );
  const conflictOurs = simpleLock({ appVersion: "1.1.0" });
  const conflictTheirs = simpleLock({ appVersion: "2.0.0" });
  const conflictA = mergeLockfile({
    base,
    ours: conflictOurs,
    theirs: conflictTheirs,
  });
  const conflictB = mergeLockfile({
    base,
    ours: conflictOurs,
    theirs: conflictTheirs,
  });
  assert.deepEqual(conflictA, conflictB);

  for (const bad of [6, 65, 7.5, Number.NaN, Number.POSITIVE_INFINITY, "7"]) {
    assert.throws(
      () =>
        mergeLockfile(
          { base, ours: base, theirs: base },
          { markerSize: bad as number },
        ),
      RangeError,
    );
  }
  for (const badInput of [
    null,
    {},
    { base, ours: base },
    { base: 1, ours: base, theirs: base },
  ]) {
    assert.throws(
      () => mergeLockfile(badInput as never),
      TypeError,
    );
  }
  for (const badOptions of ["bad", [], 7]) {
    assert.throws(
      () => mergeLockfile({ base, ours: base, theirs: base }, badOptions as never),
      TypeError,
    );
  }
  assert.throws(
    () =>
      mergeLockfile(
        { base, ours: base, theirs: base },
        { labels: { ours: "mine" } } as never,
      ),
    (error: unknown) =>
      error instanceof TypeError && error.message.includes("labels"),
  );
  assert.throws(
    () =>
      mergeLockfile(
        { base, ours: base, theirs: base },
        { markerSize: 7, wholeFile: true } as never,
      ),
    (error: unknown) =>
      error instanceof TypeError && error.message.includes("wholeFile"),
  );
});

test("Bun 1.5 lockfile with workspace optionalPeers validates and merges cleanly", () => {
  const lock = fs.readFileSync(
    path.resolve(process.cwd(), "test", "fixtures", "optional-peers", "bun.lock"),
    "utf8",
  );
  assert.ok(lock.includes('"optionalPeers"'));
  const same = mergeLockfile({ base: lock, ours: lock, theirs: lock });
  assertClean(same);
  assert.equal(same.text, lock);
  const ours = lock.replace(
    '    "packages/app": {\n      "name": "@probe/app",\n      "version": "1.0.0",',
    '    "packages/app": {\n      "name": "@probe/app",\n      "version": "1.1.0",',
  );
  const theirs = lock.replace(
    '"name": "optional-peers-probe"',
    '"name": "optional-peers-probe-theirs"',
  );
  assert.notEqual(ours, lock);
  assert.notEqual(theirs, lock);
  const result = merge(lock, ours, theirs);
  assertClean(result);
  parseSem(result.text);
  assert.ok(
    result.text.includes('"optionalPeers": [\n        "react",\n      ]'),
  );
  assert.ok(result.text.includes('"version": "1.1.0"'));
  assert.ok(result.text.includes('"name": "optional-peers-probe-theirs"'));
});

test("whole-file fast paths copy the winning side verbatim after validation", () => {
  const base = simpleLock();
  const ours = base.replace(/\n/g, "\r\n");
  const theirs = `${base}\n// trailing comment\n`;
  assert.equal(merge(base, ours, base).text, ours);
  assert.equal(merge(base, base, theirs).text, theirs);
  assert.equal(merge(base, base, base).text, base);
  assert.equal(merge(base, ours, base).status, "clean");
});

test("atomic table: one-side change/add/delete, both add, both modify, both delete", () => {
  const twoDeps = { "is-number": "7.0.0", "left-pad": "1.3.0" };
  const oneDep = { "left-pad": "1.3.0" };
  const base = simpleLock();
  const tupleFor = (version: string, extra: unknown[] = ["", {}]) => [
    `is-number@${version}`,
    ...extra,
  ];
  const lockWith = (options: {
    deps?: Record<string, string>;
    appVersion?: string;
    isNumberTuple?: unknown;
    leftPadTuple?: unknown;
    includeIsNumber?: boolean;
    includeLeftPad?: boolean;
    extra?: Record<string, unknown>;
    workspaces?: Record<string, unknown>;
    packages?: Record<string, unknown>;
  }): string => {
    const packages: Record<string, unknown> = options.packages ?? {
      "@fixture/app": WORKSPACE_TUPLE,
    };
    if (options.packages === undefined) {
      if (options.includeIsNumber !== false) {
        packages["is-number"] = options.isNumberTuple ?? [
          "is-number@7.0.0",
          "",
          {},
        ];
      }
      if (options.includeLeftPad !== false) {
        packages["left-pad"] = options.leftPadTuple ?? [
          "left-pad@1.3.0",
          "",
          {},
        ];
      }
    }
    return simpleLock({
      appDeps: options.deps ?? twoDeps,
      appVersion: options.appVersion,
      packages: options.packages !== undefined ? options.packages : packages,
      workspaces: options.workspaces,
      ...(options.extra !== undefined ? { extra: options.extra } : {}),
    });
  };

  const cases: Array<{
    name: string;
    base: string;
    ours: string;
    theirs: string;
    status: "clean" | "conflict";
    conflicts?: Array<{
      kind: string;
      path: string[];
      ours?: boolean;
      theirs?: boolean;
    }>;
    check?: ((text: string) => void) | undefined;
  }> = [
    {
      name: "ours changes package tuple; theirs changes a different package tuple",
      base,
      ours: lockWith({
        isNumberTuple: ["is-number@6.0.0", "", {}],
      }),
      theirs: lockWith({
        leftPadTuple: ["left-pad@1.3.1", "", {}],
      }),
      status: "clean",
      check: (text) => {
        assert.ok(text.includes("is-number@6.0.0"));
        assert.ok(text.includes("left-pad@1.3.1"));
      },
    },
    {
      name: "theirs changes package tuple; ours adds dependency and package",
      base: lockWith({ deps: oneDep, includeIsNumber: false }),
      ours: lockWith({
        deps: { "is-number": "7.0.0", "left-pad": "1.3.0" },
        includeIsNumber: true,
      }),
      theirs: lockWith({
        deps: oneDep,
        includeIsNumber: false,
        leftPadTuple: ["left-pad@1.3.1", "", {}],
      }),
      status: "clean",
      check: (text) => {
        assert.ok(text.includes('"is-number": "7.0.0"'));
        assert.ok(text.includes("is-number@7.0.0"));
        assert.ok(text.includes("left-pad@1.3.1"));
      },
    },
    {
      name: "ours adds dependency; theirs changes unrelated field",
      base: lockWith({ deps: oneDep, includeIsNumber: false }),
      ours: lockWith({
        deps: { "is-number": "7.0.0", "left-pad": "1.3.0" },
        includeIsNumber: true,
      }),
      theirs: lockWith({
        deps: oneDep,
        includeIsNumber: false,
        appVersion: "1.1.0",
      }),
      status: "clean",
      check: (text) => {
        assert.ok(text.includes('"is-number": "7.0.0"'));
        assert.ok(text.includes('"version": "1.1.0"'));
      },
    },
    {
      name: "ours deletes dependency and package; theirs changes unrelated dep",
      base,
      ours: lockWith({ deps: oneDep, includeIsNumber: false }),
      theirs: lockWith({
        leftPadTuple: ["left-pad@1.3.1", "", {}],
      }),
      status: "clean",
      check: (text) => {
        assert.equal(text.includes("is-number"), false);
        assert.ok(text.includes("left-pad@1.3.1"));
      },
    },
    {
      name: "theirs deletes dependency and package; ours changes unrelated dep",
      base,
      ours: lockWith({
        leftPadTuple: ["left-pad@1.3.1", "", {}],
      }),
      theirs: lockWith({ deps: oneDep, includeIsNumber: false }),
      status: "clean",
      check: (text) => {
        assert.equal(text.includes("is-number"), false);
        assert.ok(text.includes("left-pad@1.3.1"));
      },
    },
    {
      name: "both add same key with identical semantic value",
      base: lockWith({ deps: oneDep, includeIsNumber: false }),
      ours: lockWith({ deps: twoDeps, includeIsNumber: true }),
      theirs: lockWith({
        deps: twoDeps,
        includeIsNumber: true,
        isNumberTuple: ["is-number@7.0.0", "", {}],
      }),
      status: "clean",
      check: (text) => {
        assert.equal(countOccurrences(text, '"is-number": "7.0.0"'), 1);
        assert.equal(countOccurrences(text, '"is-number": ['), 1);
        assert.equal(countOccurrences(text, "is-number@7.0.0"), 1);
      },
    },
    {
      name: "both add same key with different values",
      base: lockWith({ deps: oneDep, includeIsNumber: false }),
      ours: lockWith({ deps: twoDeps, includeIsNumber: true }),
      theirs: lockWith({
        deps: { "is-number": "6.0.0", "left-pad": "1.3.0" },
        isNumberTuple: ["is-number@6.0.0", "", {}],
      }),
      status: "conflict",
      conflicts: [
        {
          kind: "content",
          path: ["workspaces", "packages/app", "dependencies", "is-number"],
          ours: true,
          theirs: true,
        },
        { kind: "content", path: ["packages", "is-number"], ours: true, theirs: true },
      ],
    },
    {
      name: "both modify same entries to the same value",
      base,
      ours: lockWith({
        deps: { "is-number": "6.0.0", "left-pad": "1.3.0" },
        isNumberTuple: ["is-number@6.0.0", "", {}],
      }),
      theirs: lockWith({
        deps: { "is-number": "6.0.0", "left-pad": "1.3.0" },
        isNumberTuple: ["is-number@6.0.0", "", {}],
      }),
      status: "clean",
      check: (text) => {
        assert.ok(text.includes('"is-number": "6.0.0"'));
      },
    },
    {
      name: "both modify same entries differently",
      base,
      ours: lockWith({
        deps: { "is-number": "6.0.0", "left-pad": "1.3.0" },
        isNumberTuple: ["is-number@6.0.0", "", {}],
      }),
      theirs: lockWith({
        deps: { "is-number": "3.0.0", "left-pad": "1.3.0" },
        isNumberTuple: ["is-number@3.0.0", "", {}],
      }),
      status: "conflict",
      conflicts: [
        {
          kind: "content",
          path: ["workspaces", "packages/app", "dependencies", "is-number"],
          ours: true,
          theirs: true,
        },
        { kind: "content", path: ["packages", "is-number"], ours: true, theirs: true },
      ],
    },
    {
      name: "package tuple changed differently is atomic and never pieced together",
      base: lockWith({
        isNumberTuple: ["is-number@7.0.0", "", {}, "sha512-base"],
      }),
      ours: lockWith({
        isNumberTuple: ["is-number@7.0.0", "", {}, "sha512-ours"],
      }),
      theirs: lockWith({
        isNumberTuple: [
          "is-number@7.0.0",
          "",
          { dependencies: { "kind-of": "6.0.3" } },
          "sha512-base",
        ],
      }),
      status: "conflict",
      conflicts: [
        { kind: "content", path: ["packages", "is-number"], ours: true, theirs: true },
      ],
    },
    {
      name: "ours modifies key while theirs deletes it",
      base,
      ours: lockWith({
        deps: { "is-number": "6.0.0", "left-pad": "1.3.0" },
        isNumberTuple: ["is-number@6.0.0", "", {}],
      }),
      theirs: lockWith({ deps: oneDep, includeIsNumber: false }),
      status: "conflict",
      conflicts: [
        {
          kind: "content",
          path: ["workspaces", "packages/app", "dependencies", "is-number"],
          ours: true,
          theirs: false,
        },
        { kind: "content", path: ["packages", "is-number"], ours: true, theirs: false },
      ],
    },
    {
      name: "ours deletes key while theirs modifies it",
      base,
      ours: lockWith({ deps: oneDep, includeIsNumber: false }),
      theirs: lockWith({
        deps: { "is-number": "6.0.0", "left-pad": "1.3.0" },
        isNumberTuple: ["is-number@6.0.0", "", {}],
      }),
      status: "conflict",
      conflicts: [
        {
          kind: "content",
          path: ["workspaces", "packages/app", "dependencies", "is-number"],
          ours: false,
          theirs: true,
        },
        { kind: "content", path: ["packages", "is-number"], ours: false, theirs: true },
      ],
    },
    {
      name: "both delete same key cleanly",
      base,
      ours: lockWith({
        deps: oneDep,
        includeIsNumber: false,
        leftPadTuple: ["left-pad@1.3.1", "", {}],
      }),
      theirs: lockWith({ deps: oneDep, includeIsNumber: false }),
      status: "clean",
      check: (text) => {
        assert.equal(text.includes("is-number"), false);
        assert.ok(text.includes("left-pad@1.3.1"));
      },
    },
    {
      name: "both sides change different dependency keys in the same workspace",
      base,
      ours: lockWith({
        deps: { "is-number": "6.0.0", "left-pad": "1.3.0" },
        isNumberTuple: ["is-number@6.0.0", "", {}],
      }),
      theirs: lockWith({
        leftPadTuple: ["left-pad@1.3.1", "", {}],
      }),
      status: "clean",
      check: (text) => {
        assert.ok(text.includes('"is-number": "6.0.0"'));
        assert.ok(text.includes('"left-pad": "1.3.0"'));
        assert.ok(text.includes("left-pad@1.3.1"));
      },
    },
  ];

  for (const testCase of cases) {
    const result = merge(testCase.base, testCase.ours, testCase.theirs);
    if (testCase.status === "clean") {
      assertClean(result);
      parseSem(result.text);
      if (testCase.check !== undefined) testCase.check(result.text);
    } else {
      assertConflict(result);
      assert.deepEqual(result.issues, []);
      assert.equal(result.conflicts.length, testCase.conflicts!.length, testCase.name);
      testCase.conflicts!.forEach((expected, index) => {
        const actual = result.conflicts[index]!;
        assert.equal(actual.kind, expected.kind, testCase.name);
        assert.deepEqual(actual.path, expected.path, testCase.name);
        if (expected.ours !== undefined) {
          assert.equal(actual.ours, expected.ours, testCase.name);
        }
        if (expected.theirs !== undefined) {
          assert.equal(actual.theirs, expected.theirs, testCase.name);
        }
      });
      assertConflictResolvesToSides(result, testCase.ours, testCase.theirs);
      if (testCase.check !== undefined) testCase.check(result.text);
    }
  }
});

test("independent workspaces merge cleanly and workspace field conflict is localized", () => {
  const workspacesBase = {
    "": { name: "root" },
    "packages/app": { name: "@fixture/app", version: "1.0.0" },
    "packages/lib": { name: "@fixture/lib", version: "1.0.0" },
  };
  const packagesBase = {
    "@fixture/app": ["@fixture/app@workspace:packages/app", "", {}],
    "@fixture/lib": ["@fixture/lib@workspace:packages/lib", "", {}],
  };
  const base = buildLock({ workspaces: workspacesBase, packages: packagesBase });
  const oursIndependent = buildLock({
    workspaces: {
      ...workspacesBase,
      "packages/app": { name: "@fixture/app", version: "1.1.0" },
    },
    packages: packagesBase,
  });
  const theirsIndependent = buildLock({
    workspaces: {
      ...workspacesBase,
      "packages/lib": { name: "@fixture/lib", version: "2.0.0" },
    },
    packages: packagesBase,
  });
  const clean = merge(base, oursIndependent, theirsIndependent);
  assertClean(clean);
  assert.ok(clean.text.includes('"version": "1.1.0"'));
  assert.ok(clean.text.includes('"version": "2.0.0"'));

  const simpleBase = simpleLock();
  const oursConflict = simpleLock({ appVersion: "1.1.0" });
  const theirsConflict = simpleLock({ appVersion: "2.0.0" });
  const conflict = merge(simpleBase, oursConflict, theirsConflict);
  assertConflict(conflict);
  assert.equal(conflict.conflicts.length, 1);
  assert.equal(conflict.conflicts[0]!.kind, "content");
  assert.deepEqual(conflict.conflicts[0]!.path, [
    "workspaces",
    "packages/app",
    "version",
  ]);
  assert.ok(conflict.text.includes('"is-number": "7.0.0"'));
  assert.ok(conflict.text.includes('"left-pad": "1.3.0"'));
  assert.ok(conflict.text.includes('"@fixture/app": ['));
  assert.ok(conflict.text.includes('"@fixture/app@workspace:packages/app"'));
  assertConflictResolvesToSides(conflict, oursConflict, theirsConflict);
});

test("top-level optional maps merge key by key; trustedDependencies is atomic; container delete-vs-edit conflicts", () => {
  const base = simpleLock({
    extra: { overrides: { "is-number": "7.0.0" } },
  });
  const ours = simpleLock({
    extra: { overrides: { "is-number": "6.0.0" } },
  });
  const theirs = simpleLock({
    extra: { overrides: { "is-number": "7.0.0", "left-pad": "1.3.0" } },
  });
  const clean = merge(base, ours, theirs);
  assertClean(clean);
  assert.ok(clean.text.includes('"is-number": "6.0.0"'));
  assert.ok(clean.text.includes('"left-pad": "1.3.0"'));

  const mapBase = simpleLock({
    extra: {
      patchedDependencies: { pkg: "patch-a" },
      overrides: { "is-number": "7.0.0" },
    },
  });
  const mapOurs = simpleLock({
    extra: {
      patchedDependencies: { pkg: "patch-b" },
      overrides: { "is-number": "7.0.0" },
    },
  });
  const mapTheirs = simpleLock({
    extra: {
      patchedDependencies: { pkg: "patch-a" },
      overrides: { "is-number": "6.0.0" },
    },
  });
  const mapClean = merge(mapBase, mapOurs, mapTheirs);
  assertClean(mapClean);
  assert.ok(mapClean.text.includes('"pkg": "patch-b"'));
  assert.ok(mapClean.text.includes('"is-number": "6.0.0"'));

  const trustedBase = simpleLock({
    extra: { trustedDependencies: ["left-pad"] },
  });
  const trustedOurs = simpleLock({
    extra: { trustedDependencies: ["left-pad", "is-number"] },
  });
  const trustedTheirs = simpleLock({
    extra: { trustedDependencies: ["left-pad", "is-even"] },
  });
  const trustedResult = merge(trustedBase, trustedOurs, trustedTheirs);
  assertConflict(trustedResult);
  assert.equal(trustedResult.conflicts.length, 1);
  assert.equal(trustedResult.conflicts[0]!.kind, "content");
  assert.deepEqual(trustedResult.conflicts[0]!.path, ["trustedDependencies"]);
  assertConflictResolvesToSides(trustedResult, trustedOurs, trustedTheirs);
  assert.ok(trustedResult.text.includes("is-even"));
  assert.equal(trustedResult.text.includes('"left-pad",\n    "is-number",\n    "is-even"'), false);

  const containerBase = simpleLock({
    extra: { overrides: { "is-number": "7.0.0" } },
  });
  const containerOurs = simpleLock();
  const containerTheirs = simpleLock({
    extra: { overrides: { "is-number": "6.0.0" } },
  });
  const containerResult = merge(containerBase, containerOurs, containerTheirs);
  assertConflict(containerResult);
  assert.equal(containerResult.conflicts.length, 1);
  assert.equal(containerResult.conflicts[0]!.kind, "content");
  assert.deepEqual(containerResult.conflicts[0]!.path, ["overrides"]);
  assert.equal(containerResult.conflicts[0]!.ours, false);
  assert.equal(containerResult.conflicts[0]!.theirs, true);
  assertConflictResolvesToSides(containerResult, containerOurs, containerTheirs);

  const deleteClean = merge(
    containerBase,
    containerOurs,
    simpleLock({
      extra: { overrides: { "is-number": "7.0.0" } },
      packages: {
        "@fixture/app": WORKSPACE_TUPLE,
        "is-number": ["is-number@7.0.0", "", {}],
        "left-pad": ["left-pad@1.3.1", "", {}],
      },
    }),
  );
  assertClean(deleteClean);
  assert.equal(deleteClean.text.includes("overrides"), false);
  assert.ok(deleteClean.text.includes("left-pad@1.3.1"));
});

test("configVersion added differently on both sides conflicts at top level", () => {
  const base = simpleLock({ configVersion: null });
  const ours = simpleLock({ configVersion: 0 });
  const theirs = simpleLock({ configVersion: 1 });
  const result = merge(base, ours, theirs);
  assertConflict(result);
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0]!.kind, "content");
  assert.deepEqual(result.conflicts[0]!.path, ["configVersion"]);
  assertConflictResolvesToSides(result, ours, theirs);
});

test("formatting-only equality and reorder-only changes are clean and keep ours presentation", () => {
  const base = simpleLock();
  const ours = simpleLock().replace(/\n/g, "\r\n").replace(/  /g, "    ");
  const theirs = simpleLock({
    packages: {
      "@fixture/app": WORKSPACE_TUPLE,
      "is-number": ["is-number@6.0.0", "", {}],
      "left-pad": ["left-pad@1.3.0", "", {}],
    },
  });
  const clean = merge(base, ours, theirs);
  assertClean(clean);
  assert.ok(clean.text.includes("is-number@6.0.0"));
  assert.ok(clean.text.includes("\r\n"));

  const bothSame = merge(base, simpleLock({ packages: {
    "@fixture/app": WORKSPACE_TUPLE,
    "is-number": ["is-number@6.0.0", "", {}],
    "left-pad": ["left-pad@1.3.0", "", {}],
  } }), simpleLock({ packages: {
    "@fixture/app": WORKSPACE_TUPLE,
    "is-number": ["is-number@6.0.0", "", {}],
    "left-pad": ["left-pad@1.3.0", "", {}],
  } }));
  assertClean(bothSame);

  const oursReorder = buildLock({
    workspaces: { "": { name: "root" } },
    packages: {
      "@fixture/app": WORKSPACE_TUPLE,
      "left-pad": ["left-pad@1.3.0", "", {}],
      "is-number": ["is-number@7.0.0", "", {}],
    },
  });
  const theirsChange = buildLock({
    workspaces: { "": { name: "root" } },
    packages: {
      "@fixture/app": WORKSPACE_TUPLE,
      "is-number": ["is-number@6.0.0", "", {}],
      "left-pad": ["left-pad@1.3.0", "", {}],
    },
  });
  const reorderClean = merge(base, oursReorder, theirsChange);
  assertClean(reorderClean);
  assert.ok(reorderClean.text.includes("is-number@6.0.0"));
  assert.ok(
    reorderClean.text.indexOf('"left-pad"') <
      reorderClean.text.indexOf('"is-number"'),
  );

  const bothReorder = merge(base, oursReorder, oursReorder);
  assert.equal(bothReorder.status, "clean");
  assert.equal(bothReorder.text, oursReorder);
});

test("CRLF ours with LF theirs: disjoint conflicts, markers, snippets, and clean bytes use CRLF", () => {
  const base = simpleLock();
  const ours = simpleLock({
    appDeps: { "is-number": "6.0.0", "left-pad": "1.3.0" },
    packages: {
      "@fixture/app": WORKSPACE_TUPLE,
      "is-number": ["is-number@6.0.0", "", {}],
      "left-pad": ["left-pad@1.3.0", "", {}],
    },
  }).replace(/\n/g, "\r\n");
  const theirs = simpleLock({
    appDeps: { "is-number": "3.0.0", "left-pad": "1.3.0" },
    packages: {
      "@fixture/app": WORKSPACE_TUPLE,
      "is-number": ["is-number@3.0.0", "", {}],
      "left-pad": ["left-pad@1.3.0", "", {}],
    },
  });
  const result = merge(base, ours, theirs);
  assertConflict(result);
  assert.equal(result.text.includes("\n") && /(^|[^\r])\n/.test(result.text), false);
  assert.equal(result.text.includes("\r\n"), true);
  for (const conflict of result.conflicts) {
    const block = result.text.slice(conflict.start, conflict.end);
    assert.ok(block.startsWith("<<<<<<< ours\r\n"));
    assert.ok(block.endsWith(">>>>>>> theirs\r\n"));
    assert.ok(conflict.start === 0 || result.text[conflict.start - 1] === "\n");
    assert.equal(result.text.slice(conflict.start - 2, conflict.start), "\r\n");
  }
  assert.ok(result.text.includes('"left-pad": "1.3.0"'));
  assert.ok(result.text.includes('"left-pad": ['));
  assert.ok(result.text.includes("left-pad@1.3.0"));
  const oursResolved = resolveConflict(result, "ours");
  const theirsResolved = resolveConflict(result, "theirs");
  assert.equal(semEqual(parseSem(oursResolved), parseSem(ours)), true);
  assert.equal(semEqual(parseSem(theirsResolved), parseSem(theirs)), true);
});

test("our LF output normalizes theirs CRLF snippets including clean replacements", () => {
  const base = simpleLock();
  const ours = simpleLock({ appVersion: "1.1.0" });
  const theirs = simpleLock({
    packages: {
      "@fixture/app": WORKSPACE_TUPLE,
      "is-number": ["is-number@6.0.0", "", {}],
      "left-pad": ["left-pad@1.3.0", "", {}],
    },
  }).replace(/\n/g, "\r\n");
  const clean = merge(base, ours, theirs);
  assertClean(clean);
  assert.equal(clean.text.includes("\r"), false);
  assert.ok(clean.text.includes("is-number@6.0.0"));
});

test("missing trailing newline, marker sizes 7 and 11, and empty alternatives", () => {
  const missingNewlineWorkspaces = (deps: Record<string, string> | null): Record<string, unknown> => ({
    "": {
      name: "root",
      ...(deps !== null ? { dependencies: deps } : {}),
    },
  });
  const base = buildLock({
    workspaces: missingNewlineWorkspaces({ "is-number": "7.0.0" }),
    packages: {},
  }).trimEnd();
  const ours = buildLock({
    workspaces: missingNewlineWorkspaces(null),
    packages: {},
  }).trimEnd();
  const theirs = buildLock({
    workspaces: missingNewlineWorkspaces({ "is-number": "6.0.0" }),
    packages: {},
  }).trimEnd();
  for (const markerSize of [7, 11]) {
    const result = merge(base, ours, theirs, markerSize);
    assertConflict(result);
    assert.equal(result.text.includes("\r"), false);
    for (const conflict of result.conflicts) {
      const block = result.text.slice(conflict.start, conflict.end);
      assert.ok(block.startsWith(`${"<".repeat(markerSize)} ours\n`));
      assert.ok(block.includes(`\n${"=".repeat(markerSize)}\n`));
      assert.ok(block.endsWith(`${">".repeat(markerSize)} theirs\n`));
      assert.ok(conflict.end === result.text.length || block.endsWith("\n"));
      assert.equal(
        conflict.start === 0 || result.text[conflict.start - 1] === "\n",
        true,
      );
    }
    const resolvedOurs = resolveConflict(result, "ours", markerSize);
    const resolvedTheirs = resolveConflict(result, "theirs", markerSize);
    assert.equal(semEqual(parseSem(resolvedOurs), parseSem(ours)), true);
    assert.equal(semEqual(parseSem(resolvedTheirs), parseSem(theirs)), true);
  }
  const result = merge(base, ours, theirs);
  assertConflict(result);
  assert.ok(result.text.includes("<<<<<<< ours\n=======\n"));
});

test("conflicts at first, middle, last, and only members stay valid after resolution", () => {
  const make = (deps: Record<string, string>): string =>
    buildLock({
      workspaces: {
        "": {
          name: "root",
          ...(Object.keys(deps).length > 0 ? { dependencies: deps } : {}),
        },
      },
      packages: {},
    });
  const base = make({ a: "1.0.0", b: "1.0.0", c: "1.0.0" });
  for (const target of ["a", "b", "c"]) {
    const oursDeps = { a: "1.0.0", b: "1.0.0", c: "1.0.0", [target]: "2.0.0" };
    const theirsDeps = { a: "1.0.0", b: "1.0.0", c: "1.0.0", [target]: "3.0.0" };
    const ours = make(oursDeps);
    const theirs = make(theirsDeps);
    const result = merge(base, ours, theirs);
    assertConflict(result);
    assert.equal(result.conflicts.length, 1);
    assert.deepEqual(result.conflicts[0]!.path, [
      "workspaces",
      "",
      "dependencies",
      target,
    ]);
    const block = result.text.slice(result.conflicts[0]!.start, result.conflicts[0]!.end);
    assert.ok(block.startsWith("<<<<<<< ours\n"));
    assertConflictResolvesToSides(result, ours, theirs);
  }
  const onlyBase = make({ only: "1.0.0" });
  const onlyOurs = make({ only: "2.0.0" });
  const onlyTheirs = make({ only: "3.0.0" });
  const onlyResult = merge(onlyBase, onlyOurs, onlyTheirs);
  assertConflict(onlyResult);
  assert.equal(onlyResult.conflicts.length, 1);
  assertConflictResolvesToSides(onlyResult, onlyOurs, onlyTheirs);
});

test("single-line objects place markers at column 0 and resolve to valid JSONC", () => {
  const compact = (spec: string): string =>
    `{"lockfileVersion":2,"workspaces":{"":{"name":"root","dependencies":{"is-number":${JSON.stringify(spec)}}}},"packages":{}}`;
  const base = compact("7.0.0");
  const ours = compact("6.0.0");
  const theirs = compact("3.0.0");
  const result = merge(base, ours, theirs);
  assertConflict(result);
  assert.equal(result.conflicts.length, 1);
  assert.deepEqual(result.conflicts[0]!.path, [
    "workspaces",
    "",
    "dependencies",
    "is-number",
  ]);
  for (const conflict of result.conflicts) {
    assert.equal(conflict.start === 0 || result.text[conflict.start - 1] === "\n", true);
    const block = result.text.slice(conflict.start, conflict.end);
    assert.ok(block.startsWith("<<<<<<< ours\n"));
  }
  assertConflictResolvesToSides(result, ours, theirs);

  const compactComment = (spec: string): string =>
    `{"lockfileVersion":2,"workspaces":{},"packages":{"is-number":["is-number@${spec}","",{}] /* tail */}}`;
  const commentBase = compactComment("7.0.0");
  const commentOurs = compactComment("6.0.0");
  const commentTheirs = compactComment("3.0.0");
  const commentResult = merge(commentBase, commentOurs, commentTheirs);
  assertConflict(commentResult);
  assert.ok(commentResult.text.includes("/* tail */"));
  assertConflictResolvesToSides(commentResult, commentOurs, commentTheirs);
  assert.equal(countOccurrences(commentResult.text, "/* tail */"), 2);
});

test("comment ownership: one-sided comment edits are kept; collisions and comment-vs-change conflicts", () => {
  const base = `{
  "lockfileVersion": 2,
  "configVersion": 1,
  "workspaces": {},
  "packages": {
    "a": ["a@1.0.0", "", {}],

    // base note
    "is-number": ["is-number@7.0.0", "", {}],
    "left-pad": ["left-pad@1.3.0", "", {}],
  },
}
`;
  const withNote = (note: string): string =>
    base.replace("// base note", `// ${note}`);
  const oursComment = withNote("ours note");
  const theirsComment = withNote("theirs note");
  const theirsSemantic = base.replace(
    '"is-number": ["is-number@7.0.0", "", {}]',
    '"is-number": ["is-number@6.0.0", "", {}]',
  );
  const oursSemantic = base.replace(
    '"is-number": ["is-number@7.0.0", "", {}]',
    '"is-number": ["is-number@3.0.0", "", {}]',
  );
  const oursUnrelated = base.replace(
    '"left-pad": ["left-pad@1.3.0", "", {}]',
    '"left-pad": ["left-pad@1.3.1", "", {}]',
  );
  const theirsUnrelated = base.replace(
    '"left-pad": ["left-pad@1.3.0", "", {}]',
    '"left-pad": ["left-pad@1.3.1", "", {}]',
  );

  const oneSided = merge(base, oursComment, theirsUnrelated);
  assertClean(oneSided);
  assert.ok(oneSided.text.includes("// ours note"));
  assert.ok(oneSided.text.includes("left-pad@1.3.1"));
  assert.ok(oneSided.text.includes("is-number@7.0.0"));
  assert.equal(oneSided.text.includes("base note"), false);

  const theirsOneSided = merge(base, oursUnrelated, theirsComment);
  assertClean(theirsOneSided);
  assert.ok(theirsOneSided.text.includes("// theirs note"));
  assert.ok(theirsOneSided.text.includes("left-pad@1.3.1"));
  assert.ok(theirsOneSided.text.includes("is-number@7.0.0"));

  const collision = merge(base, oursComment, theirsComment);
  assertConflict(collision);
  assert.equal(collision.conflicts.length, 1);
  assert.equal(collision.conflicts[0]!.kind, "comment");
  assert.deepEqual(collision.conflicts[0]!.path, ["packages", "is-number"]);
  assert.equal(collision.conflicts[0]!.ours, true);
  assert.equal(collision.conflicts[0]!.theirs, true);
  const collisionBlock = collision.text.slice(
    collision.conflicts[0]!.start,
    collision.conflicts[0]!.end,
  );
  assert.ok(collisionBlock.includes("// ours note"));
  assert.ok(collisionBlock.includes("// theirs note"));
  assert.ok(collision.text.includes("// base note") === false);
  assert.ok(collision.text.includes("is-number@7.0.0"));
  assertConflictResolvesToSides(collision, oursComment, theirsComment);
  const resolvedOurs = resolveConflict(collision, "ours");
  const resolvedTheirs = resolveConflict(collision, "theirs");
  assert.ok(resolvedOurs.includes("// ours note"));
  assert.ok(resolvedTheirs.includes("// theirs note"));

  const commentVsChange = merge(base, oursComment, oursSemantic);
  assertConflict(commentVsChange);
  assert.equal(commentVsChange.conflicts[0]!.kind, "comment");
  assert.deepEqual(commentVsChange.conflicts[0]!.path, ["packages", "is-number"]);
  assertConflictResolvesToSides(commentVsChange, oursComment, oursSemantic);

  const commentVsDeleteTheirs = merge(
    base,
    oursComment,
    base.replace('    // base note\n    "is-number": ["is-number@7.0.0", "", {}],\n', ""),
  );
  assertConflict(commentVsDeleteTheirs);
  assert.equal(commentVsDeleteTheirs.conflicts[0]!.kind, "comment");
  assert.equal(commentVsDeleteTheirs.conflicts[0]!.theirs, false);

  const deleteOursVsCommentTheirs = merge(
    base,
    base.replace('    // base note\n    "is-number": ["is-number@7.0.0", "", {}],\n', ""),
    theirsComment,
  );
  assertConflict(deleteOursVsCommentTheirs);
  assert.equal(deleteOursVsCommentTheirs.conflicts[0]!.kind, "comment");
  assert.equal(deleteOursVsCommentTheirs.conflicts[0]!.ours, false);
});

test("both sides adding same value with different comments conflicts as comment", () => {
  const base = `{
  "lockfileVersion": 2,
  "configVersion": 1,
  "workspaces": {},
  "packages": {},
}
`;
  const add = (note: string): string => `{
  "lockfileVersion": 2,
  "configVersion": 1,
  "workspaces": {},
  "packages": {
    "a": ["a@1.0.0", "", {}],
    // ${note}
    "b": ["b@1.0.0", "", {}],
  },
}
`;
  const ours = add("ours");
  const theirs = add("theirs");
  const result = merge(base, ours, theirs);
  assertConflict(result);
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0]!.kind, "comment");
  assert.deepEqual(result.conflicts[0]!.path, ["packages", "b"]);
  assertConflictResolvesToSides(result, ours, theirs);
});

test("wrapper prefix and tail comments follow comment-only rules and conflicts cover the container member", () => {
  const make = (tailNote: string, tuple: string, leading = ""): string => `{
  "lockfileVersion": 2,
  "configVersion": 1,
  "workspaces": {},
${leading}  "packages": {
    "a": ["a@1.0.0", "", {}],
    "is-number": ["is-number@${tuple}", "", {}],
    // ${tailNote}
  },
}
`;
  const base = make("base tail", "7.0.0");
  const ours = make("ours tail", "7.0.0");
  const theirs = make("base tail", "6.0.0");
  const oneSided = merge(base, ours, theirs);
  assertClean(oneSided);
  assert.ok(oneSided.text.includes("// ours tail"));
  assert.ok(oneSided.text.includes("is-number@6.0.0"));
  assert.equal(oneSided.text.includes("base tail"), false);

  const theirsTail = make("theirs tail", "7.0.0");
  const oursSemantic = make("base tail", "3.0.0");
  const theirsOneSided = merge(base, oursSemantic, theirsTail);
  assertClean(theirsOneSided);
  assert.ok(theirsOneSided.text.includes("// theirs tail"));
  assert.ok(theirsOneSided.text.includes("is-number@3.0.0"));

  const wrapperConflict = merge(
    base,
    make("ours tail", "7.0.0"),
    make("theirs tail", "7.0.0"),
  );
  assertConflict(wrapperConflict);
  assert.equal(wrapperConflict.conflicts.length, 1);
  assert.equal(wrapperConflict.conflicts[0]!.kind, "comment");
  assert.deepEqual(wrapperConflict.conflicts[0]!.path, ["packages"]);
  assertConflictResolvesToSides(
    wrapperConflict,
    make("ours tail", "7.0.0"),
    make("theirs tail", "7.0.0"),
  );

  const leadingBase = make("base tail", "7.0.0");
  const leadingOurs = make("base tail", "7.0.0", "  // ours leading\n");
  const leadingTheirs = make("base tail", "6.0.0");
  const leadingClean = merge(leadingBase, leadingOurs, leadingTheirs);
  assertClean(leadingClean);
  assert.ok(leadingClean.text.includes("// ours leading"));
  assert.ok(leadingClean.text.includes("is-number@6.0.0"));
});

test("marker-looking comment text is ordinary content and is never parsed as markers", () => {
  const base = `{
  "lockfileVersion": 2,
  "configVersion": 1,
  "workspaces": {},
  "packages": {
    "a": ["a@1.0.0", "", {}],

    // <<<<<<< ours
    "is-number": ["is-number@7.0.0", "", {}],
    "left-pad": ["left-pad@1.3.0", "", {}],
  },
}
`;
  const ours = base.replace(
    '"left-pad": ["left-pad@1.3.0", "", {}]',
    '"left-pad": ["left-pad@1.3.1", "", {}]',
  );
  const theirs = base.replace(
    '"is-number": ["is-number@7.0.0", "", {}]',
    '"is-number": ["is-number@6.0.0", "", {}]',
  );
  const result = merge(base, ours, theirs);
  assertClean(result);
  assert.ok(result.text.includes("// <<<<<<< ours"));
  assert.ok(result.text.includes("is-number@6.0.0"));
  assert.ok(result.text.includes("left-pad@1.3.1"));
});

test("workspace membership guards: clean delete-vs-unchanged and clean recursive union pass; delete-vs-edit and add/add conflict are whole-file ambiguous", () => {
  const base = buildLock({
    workspaces: {
      "": { name: "root" },
      "packages/app": { name: "@fixture/app", version: "1.0.0" },
      "packages/lib": { name: "@fixture/lib", version: "1.0.0" },
    },
    packages: {
      "@fixture/app": ["@fixture/app@workspace:packages/app", "", {}],
      "@fixture/lib": ["@fixture/lib@workspace:packages/lib", "", {}],
    },
  });
  const oursDelete = buildLock({
    workspaces: {
      "": { name: "root" },
      "packages/app": { name: "@fixture/app", version: "1.0.0" },
    },
    packages: {
      "@fixture/app": ["@fixture/app@workspace:packages/app", "", {}],
    },
  });
  const theirsChangesApp = buildLock({
    workspaces: {
      "": { name: "root" },
      "packages/app": { name: "@fixture/app", version: "1.1.0" },
      "packages/lib": { name: "@fixture/lib", version: "1.0.0" },
    },
    packages: {
      "@fixture/app": ["@fixture/app@workspace:packages/app", "", {}],
      "@fixture/lib": ["@fixture/lib@workspace:packages/lib", "", {}],
    },
  });
  const cleanDeleteVsUnchanged = merge(base, oursDelete, theirsChangesApp);
  assertClean(cleanDeleteVsUnchanged);
  assert.equal(cleanDeleteVsUnchanged.text.includes("packages/lib"), false);
  assert.ok(cleanDeleteVsUnchanged.text.includes('"version": "1.1.0"'));

  const theirsEditsLib = buildLock({
    workspaces: {
      "": { name: "root" },
      "packages/app": { name: "@fixture/app", version: "1.0.0" },
      "packages/lib": { name: "@fixture/lib", version: "2.0.0" },
    },
    packages: {
      "@fixture/app": ["@fixture/app@workspace:packages/app", "", {}],
      "@fixture/lib": ["@fixture/lib@workspace:packages/lib", "", {}],
    },
  });
  const deleteVsEdit = merge(base, oursDelete, theirsEditsLib);
  assertConflict(deleteVsEdit);
  assert.equal(deleteVsEdit.conflicts.length, 1);
  assert.equal(deleteVsEdit.conflicts[0]!.kind, "ambiguous");
  assert.deepEqual(deleteVsEdit.conflicts[0]!.path, ["workspaces", "packages/lib"]);
  assert.equal(deleteVsEdit.conflicts[0]!.start, 0);
  assert.equal(deleteVsEdit.conflicts[0]!.end, deleteVsEdit.text.length);
  assert.equal(deleteVsEdit.conflicts[0]!.ours, true);
  assert.equal(deleteVsEdit.conflicts[0]!.theirs, true);
  assert.deepEqual(deleteVsEdit.issues, []);
  assertConflictResolvesToSides(deleteVsEdit, oursDelete, theirsEditsLib);

  const addBase = buildLock({
    workspaces: { "": { name: "root" } },
    packages: {},
  });
  const addOurs = buildLock({
    workspaces: {
      "": { name: "root" },
      "packages/new": { name: "@fixture/new", version: "1.0.0" },
    },
    packages: {
      "@fixture/new": ["@fixture/new@workspace:packages/new", "", {}],
    },
  });
  const addTheirs = buildLock({
    workspaces: {
      "": { name: "root" },
      "packages/new": {
        name: "@fixture/new",
        version: "1.0.0",
        dependencies: { "left-pad": "1.3.0" },
      },
    },
    packages: {
      "@fixture/new": ["@fixture/new@workspace:packages/new", "", {}],
    },
  });
  const recursiveUnion = merge(addBase, addOurs, addTheirs);
  assertClean(recursiveUnion);
  assert.ok(recursiveUnion.text.includes('"left-pad": "1.3.0"'));
  assert.ok(recursiveUnion.text.includes("@fixture/new@workspace:packages/new"));

  const addConflictTheirs = buildLock({
    workspaces: {
      "": { name: "root" },
      "packages/new": { name: "@fixture/new", version: "2.0.0" },
    },
    packages: {
      "@fixture/new": ["@fixture/new@workspace:packages/new", "", {}],
    },
  });
  const addConflict = merge(addBase, addOurs, addConflictTheirs);
  assertConflict(addConflict);
  assert.equal(addConflict.conflicts.length, 1);
  assert.equal(addConflict.conflicts[0]!.kind, "ambiguous");
  assert.deepEqual(addConflict.conflicts[0]!.path, ["workspaces", "packages/new"]);
  assert.deepEqual(addConflict.issues, []);
  assertConflictResolvesToSides(addConflict, addOurs, addConflictTheirs);
});

test("clean deletion vs new reference guard triggers on aliases and scoped names, but not unrelated additions or direct conflicts", () => {
  const base = buildLock({
    workspaces: {
      "": { name: "root" },
      "packages/app": {
        name: "@fixture/app",
        version: "1.0.0",
        dependencies: { "is-number": "7.0.0", "left-pad": "1.3.0" },
      },
      "packages/other": { name: "@fixture/other", version: "1.0.0" },
    },
    packages: {
      "@fixture/app": ["@fixture/app@workspace:packages/app", "", {}],
      "@fixture/other": ["@fixture/other@workspace:packages/other", "", {}],
      "is-number": ["is-number@7.0.0", "", {}],
      "left-pad": ["left-pad@1.3.0", "", {}],
    },
  });
  const oursDelete = buildLock({
    workspaces: {
      "": { name: "root" },
      "packages/app": {
        name: "@fixture/app",
        version: "1.0.0",
        dependencies: { "left-pad": "1.3.0" },
      },
      "packages/other": { name: "@fixture/other", version: "1.0.0" },
    },
    packages: {
      "@fixture/app": ["@fixture/app@workspace:packages/app", "", {}],
      "@fixture/other": ["@fixture/other@workspace:packages/other", "", {}],
      "left-pad": ["left-pad@1.3.0", "", {}],
    },
  });
  const theirsAddsNumber = buildLock({
    workspaces: {
      "": { name: "root" },
      "packages/app": {
        name: "@fixture/app",
        version: "1.0.0",
        dependencies: { "is-number": "7.0.0", "left-pad": "1.3.0" },
      },
      "packages/other": {
        name: "@fixture/other",
        version: "1.0.0",
        dependencies: { "is-number": "7.0.0" },
      },
    },
    packages: {
      "@fixture/app": ["@fixture/app@workspace:packages/app", "", {}],
      "@fixture/other": ["@fixture/other@workspace:packages/other", "", {}],
      "is-number": ["is-number@7.0.0", "", {}],
      "left-pad": ["left-pad@1.3.0", "", {}],
    },
  });
  const guard = merge(base, oursDelete, theirsAddsNumber);
  assertConflict(guard);
  assert.equal(guard.conflicts.length, 1);
  assert.equal(guard.conflicts[0]!.kind, "ambiguous");
  assert.deepEqual(guard.conflicts[0]!.path, ["packages", "is-number"]);
  assert.deepEqual(guard.issues, []);
  assertConflictResolvesToSides(guard, oursDelete, theirsAddsNumber);

  const theirsUnrelated = buildLock({
    workspaces: {
      "": { name: "root" },
      "packages/app": {
        name: "@fixture/app",
        version: "1.0.0",
        dependencies: { "is-number": "7.0.0", "left-pad": "1.3.0" },
      },
      "packages/other": {
        name: "@fixture/other",
        version: "1.0.0",
        dependencies: { "is-even": "1.0.0" },
      },
    },
    packages: {
      "@fixture/app": ["@fixture/app@workspace:packages/app", "", {}],
      "@fixture/other": ["@fixture/other@workspace:packages/other", "", {}],
      "is-number": ["is-number@7.0.0", "", {}],
      "left-pad": ["left-pad@1.3.0", "", {}],
      "is-even": ["is-even@1.0.0", "", {}],
    },
  });
  const unrelated = merge(base, oursDelete, theirsUnrelated);
  assertClean(unrelated);
  assert.equal(unrelated.text.includes('"is-number"'), false);
  assert.ok(unrelated.text.includes('"is-even": "1.0.0"'));

  const aliasTheirs = buildLock({
    workspaces: {
      "": { name: "root" },
      "packages/app": {
        name: "@fixture/app",
        version: "1.0.0",
        dependencies: { "is-number": "7.0.0", "left-pad": "1.3.0" },
      },
      "packages/other": {
        name: "@fixture/other",
        version: "1.0.0",
        dependencies: { num: "npm:is-number@7.0.0" },
      },
    },
    packages: {
      "@fixture/app": ["@fixture/app@workspace:packages/app", "", {}],
      "@fixture/other": ["@fixture/other@workspace:packages/other", "", {}],
      "is-number": ["is-number@7.0.0", "", {}],
      "left-pad": ["left-pad@1.3.0", "", {}],
    },
  });
  const aliasGuard = merge(base, oursDelete, aliasTheirs);
  assertConflict(aliasGuard);
  assert.equal(aliasGuard.conflicts[0]!.kind, "ambiguous");
  assert.deepEqual(aliasGuard.conflicts[0]!.path, ["packages", "is-number"]);

  const scopedBase = buildLock({
    workspaces: {
      "": { name: "root" },
      "packages/app": {
        name: "@fixture/app",
        version: "1.0.0",
        dependencies: { "@scope/pkg": "1.0.0" },
      },
      "packages/other": { name: "@fixture/other", version: "1.0.0" },
    },
    packages: {
      "@fixture/app": ["@fixture/app@workspace:packages/app", "", {}],
      "@fixture/other": ["@fixture/other@workspace:packages/other", "", {}],
      "@scope/pkg": ["@scope/pkg@1.0.0", "", {}],
    },
  });
  const scopedOurs = buildLock({
    workspaces: {
      "": { name: "root" },
      "packages/app": { name: "@fixture/app", version: "1.0.0" },
      "packages/other": { name: "@fixture/other", version: "1.0.0" },
    },
    packages: {
      "@fixture/app": ["@fixture/app@workspace:packages/app", "", {}],
      "@fixture/other": ["@fixture/other@workspace:packages/other", "", {}],
    },
  });
  const scopedTheirs = buildLock({
    workspaces: {
      "": { name: "root" },
      "packages/app": {
        name: "@fixture/app",
        version: "1.0.0",
        dependencies: { "@scope/pkg": "1.0.0" },
      },
      "packages/other": {
        name: "@fixture/other",
        version: "1.0.0",
        dependencies: { "@scope/pkg": "1.0.0" },
      },
    },
    packages: {
      "@fixture/app": ["@fixture/app@workspace:packages/app", "", {}],
      "@fixture/other": ["@fixture/other@workspace:packages/other", "", {}],
      "@scope/pkg": ["@scope/pkg@1.0.0", "", {}],
    },
  });
  const scopedGuard = merge(scopedBase, scopedOurs, scopedTheirs);
  assertConflict(scopedGuard);
  assert.equal(scopedGuard.conflicts[0]!.kind, "ambiguous");
  assert.deepEqual(scopedGuard.conflicts[0]!.path, ["packages", "@scope/pkg"]);

  const directConflict = merge(
    base,
    oursDelete,
    buildLock({
      workspaces: {
        "": { name: "root" },
        "packages/app": {
          name: "@fixture/app",
          version: "1.0.0",
          dependencies: { "is-number": "7.0.0", "left-pad": "1.3.0" },
        },
        "packages/other": { name: "@fixture/other", version: "1.0.0" },
      },
      packages: {
        "@fixture/app": ["@fixture/app@workspace:packages/app", "", {}],
        "@fixture/other": ["@fixture/other@workspace:packages/other", "", {}],
        "is-number": ["is-number@6.0.0", "", {}],
        "left-pad": ["left-pad@1.3.0", "", {}],
      },
    }),
  );
  assertConflict(directConflict);
  const packageConflict = directConflict.conflicts.find(
    (conflict) =>
      conflict.kind === "content" &&
      conflict.path.length === 2 &&
      conflict.path[0] === "packages" &&
      conflict.path[1] === "is-number",
  );
  assert.ok(packageConflict !== undefined);
  assert.equal(packageConflict!.start > 0, true);
});

test("clean structural merge preserves untouched ours bytes (comments, trailing commas, indentation, CRLF)", () => {
  const make = (
    isNumberSpec: string,
    leftPadSpec: string,
    leftPadTupleVersion: string,
  ): string => `{
  "lockfileVersion": 2,
  "configVersion": 1,
  "workspaces": {
    "": {
      "name": "root",
    },
    "packages/app": {
      "name": "@fixture/app",
      "version": "1.0.0",
      "dependencies": {
        "is-number": "${isNumberSpec}",
        "left-pad": "${leftPadSpec}",
      },
    },
  },
  "packages": {
    // app workspace tuple comment
    "@fixture/app": ["@fixture/app@workspace:packages/app"],

    "is-number": ["is-number@${isNumberSpec}", "", {}],

    "left-pad": ["left-pad@${leftPadTupleVersion}", "", {}], // pad note
  },
}
`;
  const base = make("7.0.0", "1.3.0", "1.3.0");
  const ours = make("6.0.0", "1.3.0", "1.3.0").replace(/\n/g, "\r\n");
  const theirs = make("7.0.0", "1.3.1", "1.3.1");
  const result = merge(base, ours, theirs);
  assertClean(result);
  assert.equal(result.text.includes("\r\n"), true);
  assert.equal(/(^|[^\r])\n/.test(result.text), false);
  const untouchedTuple = [
    "    // app workspace tuple comment",
    '    "@fixture/app": ["@fixture/app@workspace:packages/app"],',
    "",
  ].join("\r\n");
  assert.ok(result.text.includes(untouchedTuple));
  assert.ok(result.text.includes('  "configVersion": 1,\r\n'));
  assert.ok(result.text.includes('        "left-pad": "1.3.1"\r\n'));
  assert.ok(result.text.includes('        "is-number": "6.0.0",\r\n'));
  assert.ok(result.text.includes("left-pad@1.3.1"));
  assert.ok(result.text.includes("is-number@6.0.0"));
  assert.ok(result.text.includes("// pad note"));
  parseSem(result.text);
});

test("clean merge keeps theirs line comments valid in our compact inline objects", () => {
  const make = (deps: string): string => `{
  "lockfileVersion": 2,
  "configVersion": 1,
  "workspaces": {
    "": { "name": "root" },
    "packages/app": {
      "name": "@fixture/app",
      "version": "1.0.0",
      "dependencies": ${deps},
    },
  },
  "packages": {
    "@fixture/app": ["@fixture/app@workspace:packages/app"],
  },
}
`;
  const base = make(`{
        "a": "1.0.0",
        "b": "1.0.0",
      }`);
  const ours = make(`{ "a": "1.0.0", "b": "1.0.0" }`);
  const theirsCases = [
    {
      note: "a note",
      text: make(`{
        "a": "1.0.0", // a note
        "b": "1.0.0",
      }`),
    },
    {
      note: "b note",
      text: make(`{
        "a": "1.0.0",
        "b": "1.0.0", // b note
      }`),
    },
  ];
  for (const theirs of theirsCases) {
    const result = merge(base, ours, theirs.text);
    assertClean(result);
    const parsed = parseSem(result.text);
    assert.equal(semEqual(parsed, parseSem(ours)), true);
    assert.match(result.text, new RegExp(`// ${theirs.note}\\r?\\n`));
  }
});

test("root comments before and after the root object participate in merge", () => {
  const body = (name: string, spec: string): string => `{
  "lockfileVersion": 2,
  "configVersion": 1,
  "workspaces": {
    "": { "name": "${name}" },
    "packages/app": {
      "name": "@fixture/app",
      "version": "1.0.0",
      "dependencies": {
        "a": "${spec}",
      },
    },
  },
  "packages": {
    "@fixture/app": ["@fixture/app@workspace:packages/app"],
  },
}
`;
  const base = `// base header\n${body("root", "1.0.0")}// base footer\n`;
  const oursHeader = `// base header\n${body("root-ours", "2.0.0")}// base footer\n`;
  const theirsHeader = `// theirs header\n${body("root", "1.0.0")}// theirs footer\n`;

  const oneSided = merge(base, oursHeader, theirsHeader);
  assertClean(oneSided);
  assert.equal(oneSided.text.startsWith("// theirs header\n{"), true);
  assert.equal(oneSided.text.endsWith("}\n// theirs footer\n"), true);
  assert.equal(oneSided.text.includes("// base header"), false);
  assert.equal(oneSided.text.includes("// base footer"), false);
  assert.equal(semEqual(parseSem(oneSided.text), parseSem(oursHeader)), true);

  const bothChangedHeader = merge(
    base,
    `// ours header\n${body("root-ours", "2.0.0")}// base footer\n`,
    theirsHeader,
  );
  assertConflict(bothChangedHeader);
  assert.equal(bothChangedHeader.conflicts.length, 1);
  assert.equal(bothChangedHeader.conflicts[0]!.kind, "comment");
  assert.deepEqual(bothChangedHeader.conflicts[0]!.path, []);
});

test("root wrapper comments from theirs follow the target line ending across LF and CRLF", () => {
  const body = (name: string, spec: string, rootTailComment?: string): string => `{
  "lockfileVersion": 2,
  "configVersion": 1,
  "workspaces": {
    "": { "name": "${name}" },
    "packages/app": {
      "name": "@fixture/app",
      "version": "1.0.0",
      "dependencies": {
        "a": "${spec}",
      },
    },
  },
  "packages": {
    "@fixture/app": ["@fixture/app@workspace:packages/app"],
  },${rootTailComment !== undefined ? `\n  // ${rootTailComment}` : ""}
}
`;
  const withEol = (text: string, eol: "\n" | "\r\n"): string =>
    eol === "\n" ? text : text.replace(/\n/g, "\r\n");
  const assertOnlyEol = (text: string, eol: "\n" | "\r\n"): void => {
    if (eol === "\n") {
      assert.equal(text.includes("\r"), false);
    } else {
      assert.equal(/(^|[^\r])\n/.test(text), false);
      assert.equal(/\r(?!\n)/.test(text), false);
    }
  };
  const directions: ReadonlyArray<{
    target: "\n" | "\r\n";
    oursEol: "\n" | "\r\n";
    theirsEol: "\n" | "\r\n";
  }> = [
    { target: "\n", oursEol: "\n", theirsEol: "\r\n" },
    { target: "\r\n", oursEol: "\r\n", theirsEol: "\n" },
  ];
  for (const dir of directions) {
    const base = `// base header\n${body("root", "1.0.0")}// base footer\n`;
    const ours = withEol(
      `// base header\n${body("root-ours", "2.0.0")}// base footer\n`,
      dir.oursEol,
    );
    const theirs = withEol(
      `// theirs header\n${body("root", "1.0.0")}// theirs footer\n`,
      dir.theirsEol,
    );
    const headerFooter = merge(base, ours, theirs);
    assertClean(headerFooter);
    assertOnlyEol(headerFooter.text, dir.target);
    assert.equal(
      headerFooter.text.startsWith(`// theirs header${dir.target}{`),
      true,
    );
    assert.equal(
      headerFooter.text.endsWith(`}${dir.target}// theirs footer${dir.target}`),
      true,
    );
    assert.equal(
      semEqual(parseSem(headerFooter.text), parseSem(ours)),
      true,
    );

    const wrapperBase = withEol(
      `// base header\n${body("root", "1.0.0", "base root note")}// base footer\n`,
      "\n",
    );
    const wrapperOurs = withEol(
      `// base header\n${body("root-ours", "2.0.0", "base root note")}// base footer\n`,
      dir.oursEol,
    );
    const wrapperTheirs = withEol(
      `// base header\n${body("root", "1.0.0", "theirs root note")}// base footer\n`,
      dir.theirsEol,
    );
    const innerWrapper = merge(wrapperBase, wrapperOurs, wrapperTheirs);
    assertClean(innerWrapper);
    assertOnlyEol(innerWrapper.text, dir.target);
    assert.equal(
      innerWrapper.text.includes(
        `  // theirs root note${dir.target}}`,
      ),
      true,
    );
    assert.equal(innerWrapper.text.includes("// base root note"), false);
    assert.equal(
      semEqual(parseSem(innerWrapper.text), parseSem(wrapperOurs)),
      true,
    );
  }
});

test("wrapper comments on empty containers survive one-sided comment edits", () => {
  const make = (name: string, comment: string): string => `{
  "lockfileVersion": 2,
  "configVersion": 1,
  "workspaces": {
    "": { "name": "${name}" },
    "packages/app": {
      "name": "@fixture/app",
      "version": "1.0.0",
    },
  },
  "overrides": {
    // ${comment}
  },
  "packages": {
    "@fixture/app": ["@fixture/app@workspace:packages/app"],
  },
}
`;
  const base = make("root", "base note");
  const ours = make("root-ours", "base note");
  const theirs = make("root", "theirs note");
  const theirsComment = merge(base, ours, theirs);
  assertClean(theirsComment);
  parseSem(theirsComment.text);
  assert.equal(theirsComment.text.includes("// theirs note"), true);
  assert.equal(theirsComment.text.includes("// base note"), false);
  assert.equal(semEqual(parseSem(theirsComment.text), parseSem(ours)), true);

  const oursComment = merge(base, make("root", "ours note"), make("root-theirs", "base note"));
  assertClean(oursComment);
  parseSem(oursComment.text);
  assert.equal(oursComment.text.includes("// ours note"), true);
  assert.equal(oursComment.text.includes("// base note"), false);
  assert.equal(
    semEqual(parseSem(oursComment.text), parseSem(make("root-theirs", "base note"))),
    true,
  );
});

test("excessive JSON nesting returns invalid-input instead of throwing", () => {
  let nested = "[]";
  for (let i = 0; i < 3000; i += 1) {
    nested = `[${nested}]`;
  }
  const deep = `{"lockfileVersion":2,"configVersion":1,"workspaces":{"":{"name":"root"}},"packageExtensions":{"pkg":${nested}},"packages":{}}`;
  const valid = simpleLock();
  const result = merge(valid, deep, valid);
  assertConflict(result);
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0]!.kind, "invalid-input");
  assert.deepEqual(result.conflicts[0]!.path, []);
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0]!.side, "ours");
  assert.equal(result.issues[0]!.code, "syntax");
  assert.match(result.issues[0]!.message, /nesting depth/i);
  assert.equal(result.text.startsWith("<<<<<<< ours\n"), true);
});

test("deleting every member keeps container wrapper comments", () => {
  const make = (overrides: string, rootName: string): string => `{
  "lockfileVersion": 2,
  "configVersion": 1,
  "workspaces": {
    "": { "name": "${rootName}" },
  },
  "overrides": {
${overrides}  },
  "packages": {},
}
`;
  const base = make('    "a": "1.0.0",\n    // tail note\n', "root");
  const ours = make('    "a": "1.0.0",\n    // tail note\n', "root-ours");
  const theirs = make('    // tail note\n', "root");
  const result = merge(base, ours, theirs);
  assertClean(result);
  parseSem(result.text);
  assert.equal(result.text.includes("// tail note"), true);
  assert.equal(result.text.includes('"a"'), false);
  assert.equal(result.text.includes('"root-ours"'), true);
});

test("filling an empty ours container keeps theirs wrapper comments, indentation, and compact lead comments", () => {
  const make = (overrides: string, rootName = "root"): string => `{
  "lockfileVersion": 2,
  "configVersion": 1,
  "workspaces": {
    "": { "name": "${rootName}" },
  },
  "overrides": ${overrides},
  "packages": {},
}
`;
  const base = make("{}");
  const ours = make("{}", "root-ours");
  const theirs = make('{\n    "a": "1.0.0",\n    // theirs tail\n  }');
  const result = merge(base, ours, theirs);
  assertClean(result);
  parseSem(result.text);
  assert.ok(result.text.includes('"a": "1.0.0"'));
  assert.ok(result.text.includes(`"overrides": {
    "a": "1.0.0"
    // theirs tail
  },`));

  const compactTheirs = make('{/* lead note */"a": "1.0.0"}');
  const compact = merge(base, ours, compactTheirs);
  assertClean(compact);
  parseSem(compact.text);
  assert.ok(compact.text.includes("/* lead note */"));
  assert.ok(compact.text.includes('"a": "1.0.0"'));
});

test("comments before the first container member belong to that member and conflict with edits or deletion", () => {
  const make = (
    lead: string,
    aVersion: string,
    bVersion = "1.0.0",
    includeA = true,
  ): string => `{
  "lockfileVersion": 2,
  "configVersion": 1,
  "workspaces": {},
  "packages": {
${includeA ? `    // ${lead}\n    "a": ["a@${aVersion}", "", {}],\n` : ""}    "b": ["b@${bVersion}", "", {}],
  },
}
`;
  const base = make("base note", "1.0.0");
  const oursComment = make("ours note", "1.0.0");
  const theirsValue = make("base note", "1.0.1");
  const result = merge(base, oursComment, theirsValue);
  assertConflict(result);
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0]!.kind, "comment");
  assert.deepEqual(result.conflicts[0]!.path, ["packages", "a"]);
  assert.ok(result.text.includes("// ours note"));
  assert.ok(result.text.includes("// base note"));
  assertConflictResolvesToSides(result, oursComment, theirsValue);
  assert.equal(resolveConflict(result, "ours").includes("// ours note"), true);
  assert.equal(resolveConflict(result, "theirs").includes("// ours note"), false);
  assert.equal(resolveConflict(result, "theirs").includes("// base note"), true);

  const theirsDelete = make("base note", "1.0.0", "1.0.0", false);
  const deleted = merge(base, oursComment, theirsDelete);
  assertConflict(deleted);
  assert.equal(deleted.conflicts.length, 1);
  assert.equal(deleted.conflicts[0]!.kind, "comment");
  assert.deepEqual(deleted.conflicts[0]!.path, ["packages", "a"]);
  assert.equal(deleted.conflicts[0]!.ours, true);
  assert.equal(deleted.conflicts[0]!.theirs, false);
  assertConflictResolvesToSides(deleted, oursComment, theirsDelete);
  assert.equal(resolveConflict(deleted, "ours").includes("// ours note"), true);
  assert.equal(resolveConflict(deleted, "theirs").includes("// ours note"), false);

  const theirsOther = make("base note", "1.0.0", "1.0.1");
  const clean = merge(base, oursComment, theirsOther);
  assertClean(clean);
  parseSem(clean.text);
  assert.ok(clean.text.includes("// ours note"));
  assert.ok(clean.text.includes("b@1.0.1"));
});

test("clean deletion vs new reference guard handles peer-qualified package tuples and npm aliases", () => {
  const base = buildLock({
    workspaces: {
      "": { name: "root" },
      "packages/app": {
        name: "@fixture/app",
        version: "1.0.0",
        dependencies: { "react-dom": "19.0.0" },
      },
      "packages/other": { name: "@fixture/other", version: "1.0.0" },
    },
    packages: {
      "@fixture/app": WORKSPACE_TUPLE,
      "@fixture/other": ["@fixture/other@workspace:packages/other", "", {}],
      "react-dom": ["react-dom@19.0.0(react@19.0.0)", "", {}],
    },
  });
  const oursDelete = buildLock({
    workspaces: {
      "": { name: "root" },
      "packages/app": { name: "@fixture/app", version: "1.0.0" },
      "packages/other": { name: "@fixture/other", version: "1.0.0" },
    },
    packages: {
      "@fixture/app": WORKSPACE_TUPLE,
      "@fixture/other": ["@fixture/other@workspace:packages/other", "", {}],
    },
  });
  const theirsNewRef = buildLock({
    workspaces: {
      "": { name: "root" },
      "packages/app": {
        name: "@fixture/app",
        version: "1.0.0",
        dependencies: { "react-dom": "19.0.0" },
      },
      "packages/other": {
        name: "@fixture/other",
        version: "1.0.0",
        dependencies: { "react-dom": "19.0.0" },
      },
    },
    packages: {
      "@fixture/app": WORKSPACE_TUPLE,
      "@fixture/other": ["@fixture/other@workspace:packages/other", "", {}],
      "react-dom": ["react-dom@19.0.0(react@19.0.0)", "", {}],
    },
  });
  const guard = merge(base, oursDelete, theirsNewRef);
  assertConflict(guard);
  assert.equal(guard.conflicts.length, 1);
  assert.equal(guard.conflicts[0]!.kind, "ambiguous");
  assert.deepEqual(guard.conflicts[0]!.path, ["packages", "react-dom"]);
  assert.ok(guard.conflicts[0]!.message.includes("(react-dom)"));

  const theirsAlias = buildLock({
    workspaces: {
      "": { name: "root" },
      "packages/app": {
        name: "@fixture/app",
        version: "1.0.0",
        dependencies: { "react-dom": "19.0.0" },
      },
      "packages/other": {
        name: "@fixture/other",
        version: "1.0.0",
        dependencies: { rd: "npm:react-dom@19.0.0(react@19.0.0)" },
      },
    },
    packages: {
      "@fixture/app": WORKSPACE_TUPLE,
      "@fixture/other": ["@fixture/other@workspace:packages/other", "", {}],
      "react-dom": ["react-dom@19.0.0(react@19.0.0)", "", {}],
    },
  });
  const aliasGuard = merge(base, oursDelete, theirsAlias);
  assertConflict(aliasGuard);
  assert.equal(aliasGuard.conflicts.length, 1);
  assert.equal(aliasGuard.conflicts[0]!.kind, "ambiguous");
  assert.deepEqual(aliasGuard.conflicts[0]!.path, ["packages", "react-dom"]);
});

test("explicit fixture 1 surgical preservation keeps unrelated package entries byte-identical to ours", () => {
  const dir = path.resolve(
    process.cwd(),
    "fixtures",
    "dep-same-package-different-version",
  );
  const read = (side: string): string =>
    fs.readFileSync(path.join(dir, side, "bun.lock"), "utf8");
  const base = read("base");
  const ours = read("ours");
  const theirs = read("theirs");
  const result = merge(base, ours, theirs);
  assertConflict(result);
  assert.equal(result.conflicts.length, 2);
  assert.deepEqual(result.conflicts[0]!.path, [
    "workspaces",
    "packages/app",
    "dependencies",
    "is-number",
  ]);
  assert.deepEqual(result.conflicts[1]!.path, ["packages", "is-number"]);
  const leftPadLine =
    '    "left-pad": ["left-pad@1.3.0", "", {}, "sha512-XI5MPzVNApjAyhQzphX8BkmKsKUxD4LdyK24iZeQGinBN9yTQT3bFlCBy/aVx2HrNcqQGsdot8ghrjyrvMCoEA=="],';
  assert.ok(ours.includes(leftPadLine));
  assert.ok(result.text.includes(leftPadLine));
  assert.ok(result.text.includes('"@fixture/app": ["@fixture/app@workspace:packages/app"]'));
  assert.ok(result.text.startsWith("{\n") && result.text.endsWith("}\n"));
});
