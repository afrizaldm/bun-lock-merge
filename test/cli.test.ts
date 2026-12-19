import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { mergeLockfile, VERSION } from "../src/index.js";

const cliPath = path.resolve(process.cwd(), ".test-dist", "src", "cli.js");

const packageVersion = (
  JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), "package.json"), "utf8"),
  ) as { readonly version: string }
).version;

interface RunResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function runCli(args: readonly string[], cwd = process.cwd()): RunResult {
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    timeout: 30000,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function tempDir(t: { after: (fn: () => void) => void }, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function fixturePaths(name: string): {
  base: string;
  ours: string;
  theirs: string;
} {
  const root = path.resolve(process.cwd(), "fixtures", name);
  return {
    base: path.join(root, "base", "bun.lock"),
    ours: path.join(root, "ours", "bun.lock"),
    theirs: path.join(root, "theirs", "bun.lock"),
  };
}

const cleanBase = `{
  "lockfileVersion": 2,
  "configVersion": 1,
  "workspaces": {
    "": {
      "name": "root",
    },
    "packages/app": {
      "name": "@fixture/app",
      "version": "1.0.0",
    },
  },
  "packages": {
    "@fixture/app": ["@fixture/app@workspace:packages/app"],
  },
}
`;

test("--help and --version follow the CLI contract", () => {
  const help = runCli(["--help"]);
  assert.equal(help.status, 0);
  assert.equal(help.stderr, "");
  for (const needle of [
    "merge",
    "merge-driver",
    "%O %A %B %L",
    "ours",
    "theirs",
    "7",
    "0",
    "1",
    "2",
  ]) {
    assert.ok(help.stdout.includes(needle), `help should mention ${needle}`);
  }
  assert.ok(help.stdout.includes("ignored-pathname"));
  const version = runCli(["--version"]);
  assert.equal(version.status, 0);
  assert.equal(version.stdout, `${packageVersion}\n`);
  assert.equal(version.stderr, "");
});

test("package version, exported VERSION, and CLI --version stay in sync", () => {
  assert.match(packageVersion, /^\d+\.\d+\.\d+(?:[-+].+)?$/);
  assert.equal(VERSION, packageVersion);
  const version = runCli(["--version"]);
  assert.equal(version.status, 0);
  assert.equal(version.stdout, `${packageVersion}\n`);
  assert.equal(version.stderr, "");
});

test("usage errors exit 2 with empty stdout and a help hint", () => {
  const bad: string[][] = [
    [],
    ["unknown"],
    ["help"],
    ["-h"],
    ["-v"],
    ["--help", "extra"],
    ["--version", "extra"],
    ["merge"],
    ["merge", "a", "b"],
    ["merge", "a", "b", "c", "d"],
    ["merge", "a", "b", "c", "--unknown"],
    ["merge", "a", "b", "c", "--output"],
    ["merge", "a", "b", "c", "--marker-size"],
    ["merge", "a", "b", "c", "--output", "x", "--output", "y"],
    ["merge", "a", "b", "c", "--marker-size", "7", "--marker-size", "8"],
    ["merge", "a", "b", "c", "--marker-size", "6"],
    ["merge", "a", "b", "c", "--marker-size", "65"],
    ["merge", "a", "b", "c", "--marker-size", "abc"],
    ["merge", "a", "b", "c", "--marker-size", "7.5"],
    ["merge-driver"],
    ["merge-driver", "a", "b", "c"],
    ["merge-driver", "a", "b", "c", "7", "p", "extra"],
  ];
  for (const args of bad) {
    const result = runCli(args);
    assert.equal(result.status, 2, `args: ${args.join(" ")}`);
    assert.equal(result.stdout, "", `stdout for: ${args.join(" ")}`);
    assert.ok(result.stderr.startsWith("bun-lock-merge: "));
    assert.ok(result.stderr.includes("--help") || args[0] === "merge-driver");
  }
});

test("direct clean merge prints only result text and exits 0; options work before or after positionals", (t) => {
  const dir = tempDir(t, "bun-lock-merge-cli-clean-");
  const baseFile = path.join(dir, "base file.lock");
  const oursFile = path.join(dir, "ours file.lock");
  const theirsFile = path.join(dir, "theirs file.lock");
  const ours = cleanBase.replace(
    '"name": "@fixture/app",\n      "version": "1.0.0",',
    '"name": "@fixture/app",\n      "version": "1.1.0",',
  );
  const theirs = `${cleanBase}\n// trailing comment\n`;
  fs.writeFileSync(baseFile, cleanBase);
  fs.writeFileSync(oursFile, ours);
  fs.writeFileSync(theirsFile, theirs);
  const expected = mergeLockfile({ base: cleanBase, ours, theirs });
  assert.equal(expected.status, "clean");
  const result = runCli([
    "merge",
    "--marker-size",
    "7",
    baseFile,
    oursFile,
    "--output",
    path.join(dir, "out file.lock"),
    theirsFile,
  ]);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(
    fs.readFileSync(path.join(dir, "out file.lock"), "utf8"),
    expected.text,
  );
  const stdoutResult = runCli([
    "merge",
    "--marker-size",
    "11",
    baseFile,
    oursFile,
    theirsFile,
  ]);
  assert.equal(stdoutResult.status, 0);
  assert.equal(stdoutResult.stderr, "");
  assert.equal(stdoutResult.stdout, expected.text);
});

test("direct conflict prints markers, exits 1, reports exact stderr summary, and writes --output", (t) => {
  const fixture = fixturePaths("dep-same-package-different-version");
  const base = fs.readFileSync(fixture.base, "utf8");
  const ours = fs.readFileSync(fixture.ours, "utf8");
  const theirs = fs.readFileSync(fixture.theirs, "utf8");
  const expected = mergeLockfile({ base, ours, theirs });
  assert.equal(expected.status, "conflict");

  const stdoutResult = runCli([
    "merge",
    fixture.base,
    fixture.ours,
    fixture.theirs,
  ]);
  assert.equal(stdoutResult.status, 1);
  assert.equal(stdoutResult.stdout, expected.text);
  assert.equal(
    stdoutResult.stderr,
    "bun-lock-merge: 2 conflict(s); conflict markers written\n",
  );
  assert.ok(stdoutResult.stdout.includes("<<<<<<< ours\n"));
  assert.ok(stdoutResult.stdout.includes(">>>>>>> theirs\n"));

  const dir = tempDir(t, "bun-lock-merge-cli-conflict-");
  const outFile = path.join(dir, "result lock.txt");
  fs.writeFileSync(outFile, "old content");
  const outputResult = runCli([
    "merge",
    fixture.base,
    fixture.ours,
    fixture.theirs,
    "--output",
    outFile,
  ]);
  assert.equal(outputResult.status, 1);
  assert.equal(outputResult.stdout, "");
  assert.equal(
    outputResult.stderr,
    "bun-lock-merge: 2 conflict(s); conflict markers written\n",
  );
  assert.equal(fs.readFileSync(outFile, "utf8"), expected.text);
});

test("invalid lockfile content is a conflict exit 1, not a usage error", (t) => {
  const fixture = fixturePaths("duplicate-key-in-ours");
  const result = runCli([
    "merge",
    fixture.base,
    fixture.ours,
    fixture.theirs,
  ]);
  assert.equal(result.status, 1);
  assert.ok(result.stdout.includes("<<<<<<< ours\n"));
  assert.ok(result.stdout.includes(">>>>>>> theirs\n"));
  assert.equal(
    result.stderr,
    "bun-lock-merge: 1 conflict(s); conflict markers written\n",
  );

  const dir = tempDir(t, "bun-lock-merge-cli-bom-");
  const bomFile = path.join(dir, "bom.lock");
  fs.writeFileSync(bomFile, Buffer.from(`\uFEFF${cleanBase}`, "utf8"));
  fs.writeFileSync(path.join(dir, "base.lock"), cleanBase);
  fs.writeFileSync(path.join(dir, "theirs.lock"), cleanBase);
  const bom = runCli([
    "merge",
    path.join(dir, "base.lock"),
    bomFile,
    path.join(dir, "theirs.lock"),
  ]);
  assert.equal(bom.status, 1);
  assert.ok(bom.stdout.includes("<<<<<<< ours\n"));
  assert.equal(
    bom.stderr,
    "bun-lock-merge: 1 conflict(s); conflict markers written\n",
  );
});

test("operational errors exit 2, keep stdout empty, and leave destinations untouched", (t) => {
  const dir = tempDir(t, "bun-lock-merge-cli-errors-");
  const baseFile = path.join(dir, "base.lock");
  const oursFile = path.join(dir, "ours.lock");
  const theirsFile = path.join(dir, "theirs.lock");
  const outputFile = path.join(dir, "out.lock");
  fs.writeFileSync(baseFile, cleanBase);
  fs.writeFileSync(oursFile, cleanBase);
  fs.writeFileSync(theirsFile, cleanBase);
  fs.writeFileSync(outputFile, "KEEP-ME");

  const missing = runCli([
    "merge",
    path.join(dir, "missing.lock"),
    oursFile,
    theirsFile,
  ]);
  assert.equal(missing.status, 2);
  assert.equal(missing.stdout, "");
  assert.ok(missing.stderr.startsWith("bun-lock-merge: "));

  const badMarker = runCli([
    "merge",
    baseFile,
    oursFile,
    theirsFile,
    "--output",
    outputFile,
    "--marker-size",
    "6",
  ]);
  assert.equal(badMarker.status, 2);
  assert.equal(badMarker.stdout, "");
  assert.equal(fs.readFileSync(outputFile, "utf8"), "KEEP-ME");

  const sameAsInput = runCli([
    "merge",
    baseFile,
    oursFile,
    theirsFile,
    "--output",
    path.join(dir, "sub", "..", "base.lock"),
  ]);
  assert.equal(sameAsInput.status, 2);
  assert.equal(sameAsInput.stdout, "");
  assert.equal(fs.readFileSync(baseFile, "utf8"), cleanBase);

  const badUtf8 = Buffer.from([0x7b, 0xff, 0xfe, 0x7d]);
  const utf8File = path.join(dir, "bad-utf8.lock");
  fs.writeFileSync(utf8File, badUtf8);
  const decodeError = runCli([
    "merge",
    baseFile,
    utf8File,
    theirsFile,
    "--output",
    outputFile,
  ]);
  assert.equal(decodeError.status, 2);
  assert.equal(decodeError.stdout, "");
  assert.ok(decodeError.stderr.includes("UTF-8"));
  assert.equal(fs.readFileSync(outputFile, "utf8"), "KEEP-ME");
  assert.deepEqual(fs.readFileSync(utf8File), badUtf8);

  const missingOutputDir = runCli([
    "merge",
    baseFile,
    oursFile,
    theirsFile,
    "--output",
    path.join(dir, "does-not-exist", "out.lock"),
  ]);
  assert.equal(missingOutputDir.status, 2);
  assert.equal(missingOutputDir.stdout, "");
  assert.equal(fs.existsSync(path.join(dir, "does-not-exist")), false);

  const directoryOutput = path.join(dir, "out-dir");
  fs.mkdirSync(directoryOutput);
  const outputIsDirectory = runCli([
    "merge",
    baseFile,
    oursFile,
    theirsFile,
    "--output",
    directoryOutput,
  ]);
  assert.equal(outputIsDirectory.status, 2);
  assert.equal(outputIsDirectory.stdout, "");
  assert.equal(fs.statSync(directoryOutput).isDirectory(), true);
  const leftovers = fs
    .readdirSync(dir)
    .filter((entry) => entry.endsWith(".tmp"));
  assert.deepEqual(leftovers, []);
});

test("--output rejects an input path that differs only by case on case-insensitive filesystems", { skip: process.platform !== "win32" }, (t) => {
  const dir = tempDir(t, "bun-lock-merge-cli-case-");
  const fixture = fixturePaths("dep-same-package-different-version");
  const baseFile = path.join(dir, "base.lock");
  const oursFile = path.join(dir, "ours.lock");
  const theirsFile = path.join(dir, "theirs.lock");
  fs.copyFileSync(fixture.base, baseFile);
  fs.copyFileSync(fixture.ours, oursFile);
  fs.copyFileSync(fixture.theirs, theirsFile);
  const beforeOurs = fs.readFileSync(oursFile, "utf8");
  const result = runCli([
    "merge",
    baseFile,
    oursFile,
    theirsFile,
    "--output",
    path.join(dir, "OURS.LOCK"),
  ]);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.ok(
    result.stderr.includes("--output must not be the same file as an input"),
  );
  assert.equal(fs.readFileSync(oursFile, "utf8"), beforeOurs);
  assert.deepEqual(
    fs.readdirSync(dir).filter((name) => name.endsWith(".tmp")),
    [],
  );
});

test("deeply nested lockfile content is a conflict exit 1, not an operational error", (t) => {
  const dir = tempDir(t, "bun-lock-merge-cli-deep-");
  let nested = "[]";
  for (let i = 0; i < 3000; i += 1) {
    nested = `[${nested}]`;
  }
  const deep = `{"lockfileVersion":2,"configVersion":1,"workspaces":{"":{"name":"root"}},"packageExtensions":{"pkg":${nested}},"packages":{}}`;
  const baseFile = path.join(dir, "base.lock");
  const oursFile = path.join(dir, "ours.lock");
  const theirsFile = path.join(dir, "theirs.lock");
  fs.writeFileSync(baseFile, cleanBase);
  fs.writeFileSync(oursFile, deep);
  fs.writeFileSync(theirsFile, cleanBase);
  const result = runCli(["merge", baseFile, oursFile, theirsFile]);
  assert.equal(result.status, 1);
  assert.equal(result.stdout.startsWith("<<<<<<< ours\n"), true);
  assert.ok(result.stdout.includes(deep));
  assert.equal(
    result.stderr,
    "bun-lock-merge: 1 conflict(s); conflict markers written\n",
  );
});

test("merge-driver CLI accepts four arguments, ignores an optional fifth, writes only the current file, and uses a constant diagnostic", (t) => {
  const dir = tempDir(t, "bun-lock-merge-cli-driver-");
  const spacedDir = path.join(dir, "path with spaces");
  fs.mkdirSync(spacedDir);
  const ancestor = path.join(spacedDir, "ancestor.lock");
  const current = path.join(spacedDir, "current.lock");
  const other = path.join(spacedDir, "other.lock");
  const ours = cleanBase.replace(
    '"name": "@fixture/app",\n      "version": "1.0.0",',
    '"name": "@fixture/app",\n      "version": "1.1.0",',
  );
  const theirs = cleanBase.replace(
    '"name": "@fixture/app",\n      "version": "1.0.0",',
    '"name": "@fixture/app",\n      "version": "2.0.0",',
  );
  fs.writeFileSync(ancestor, cleanBase);
  fs.writeFileSync(current, cleanBase);
  fs.writeFileSync(other, cleanBase);

  const clean = runCli(["merge-driver", ancestor, current, other, "7"]);
  assert.equal(clean.status, 0);
  assert.equal(clean.stdout, "");
  assert.equal(clean.stderr, "");
  assert.equal(fs.readFileSync(ancestor, "utf8"), cleanBase);
  assert.equal(fs.readFileSync(other, "utf8"), cleanBase);

  fs.writeFileSync(current, cleanBase);
  const cleanWithIgnoredPathname = runCli([
    "merge-driver",
    ancestor,
    current,
    other,
    "7",
    'nested "dir"/bun.lock',
  ]);
  assert.equal(cleanWithIgnoredPathname.status, 0);
  assert.equal(cleanWithIgnoredPathname.stdout, "");
  assert.equal(cleanWithIgnoredPathname.stderr, "");

  const fixture = fixturePaths("dep-same-package-different-version");
  const base = fs.readFileSync(fixture.base, "utf8");
  const fixtureOurs = fs.readFileSync(fixture.ours, "utf8");
  const fixtureTheirs = fs.readFileSync(fixture.theirs, "utf8");
  fs.writeFileSync(ancestor, base);
  fs.writeFileSync(current, fixtureOurs);
  fs.writeFileSync(other, fixtureTheirs);
  const expected = mergeLockfile({
    base,
    ours: fixtureOurs,
    theirs: fixtureTheirs,
  });
  assert.equal(expected.status, "conflict");
  const conflict = runCli(["merge-driver", ancestor, current, other, "7"]);
  assert.equal(conflict.status, 1);
  assert.equal(conflict.stdout, "");
  assert.equal(
    conflict.stderr,
    "bun-lock-merge: 2 conflict(s); conflict markers written\n",
  );
  assert.equal(fs.readFileSync(current, "utf8"), expected.text);
  assert.equal(fs.readFileSync(ancestor, "utf8"), base);
  assert.equal(fs.readFileSync(other, "utf8"), fixtureTheirs);
  assert.equal(
    fs.readdirSync(spacedDir).filter((name) => name.endsWith(".tmp")).length,
    0,
  );

  fs.writeFileSync(current, fixtureOurs);
  const maliciousPathname = 'dir with spaces/$(touch pwned)/`touch pwned2`/"bun.lock"';
  const conflictWithIgnoredPathname = runCli([
    "merge-driver",
    ancestor,
    current,
    other,
    "7",
    maliciousPathname,
  ]);
  assert.equal(conflictWithIgnoredPathname.status, 1);
  assert.equal(conflictWithIgnoredPathname.stdout, "");
  assert.equal(conflictWithIgnoredPathname.stderr, conflict.stderr);
  assert.equal(
    conflictWithIgnoredPathname.stderr.includes("pwned"),
    false,
  );
  assert.equal(fs.readFileSync(current, "utf8"), expected.text);

  const before = fs.readFileSync(current, "utf8");
  const badSize = runCli(["merge-driver", ancestor, current, other, "6"]);
  assert.equal(badSize.status, 2);
  assert.equal(badSize.stdout, "");
  assert.equal(fs.readFileSync(current, "utf8"), before);

  fs.writeFileSync(other, Buffer.from([0xff, 0xfe, 0x00]));
  const badOtherBytes = fs.readFileSync(other);
  const badUtf8 = runCli(["merge-driver", ancestor, current, other, "7"]);
  assert.equal(badUtf8.status, 2);
  assert.equal(badUtf8.stdout, "");
  assert.equal(fs.readFileSync(current, "utf8"), before);
  assert.deepEqual(fs.readFileSync(other), badOtherBytes);
});
