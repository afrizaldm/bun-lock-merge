import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { mergeLockfile } from "../src/index.js";

const cliPath = path.resolve(process.cwd(), ".test-dist", "src", "cli.js");
const gitProbe = spawnSync("git", ["--version"], {
  encoding: "utf8",
  windowsHide: true,
});
const gitAvailable = gitProbe.status === 0;
const skipReason = gitAvailable
  ? false
  : "git is unavailable; git merge driver integration test skipped";

interface GitResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function git(cwd: string, args: readonly string[]): GitResult {
  const result = spawnSync("git", args, {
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

function gitOk(cwd: string, args: readonly string[]): string {
  const result = git(cwd, args);
  assert.equal(
    result.status,
    0,
    `git ${args.join(" ")} failed: ${result.stderr}\n${result.stdout}`,
  );
  return result.stdout;
}

function quoteCommandPath(filePath: string): string {
  return `"${filePath.replace(/\\/g, "/")}"`;
}

function tempRepo(t: { after: (fn: () => void) => void }, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function initRepo(dir: string): void {
  gitOk(dir, ["init", "-b", "main"]);
  gitOk(dir, ["config", "--local", "user.name", "Test User"]);
  gitOk(dir, ["config", "--local", "user.email", "test@example.invalid"]);
  gitOk(dir, ["config", "--local", "core.autocrlf", "false"]);
  const driver = `${quoteCommandPath(process.execPath)} ${quoteCommandPath(cliPath)} merge-driver %O %A %B %L`;
  gitOk(dir, [
    "config",
    "--local",
    "merge.bun-lock-merge.name",
    "bun.lock three-way merge driver",
  ]);
  gitOk(dir, [
    "config",
    "--local",
    "merge.bun-lock-merge.driver",
    driver,
  ]);
  const configured = gitOk(dir, [
    "config",
    "--local",
    "--get",
    "merge.bun-lock-merge.driver",
  ]).trim();
  assert.equal(configured, driver);
  assert.equal(configured.includes("merge-driver %O %A %B %L"), true);
  assert.equal(gitOk(dir, ["remote"]).trim(), "");
  fs.writeFileSync(
    path.join(dir, ".gitattributes"),
    "bun.lock merge=bun-lock-merge\n",
  );
  gitOk(dir, ["add", ".gitattributes"]);
  gitOk(dir, ["commit", "-m", "configure bun.lock merge driver"]);
}

function writeAndCommit(
  dir: string,
  relativePath: string,
  content: string,
  message: string,
): void {
  const filePath = path.join(dir, ...relativePath.split("/"));
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
  gitOk(dir, ["add", relativePath]);
  gitOk(dir, ["commit", "-m", message]);
}

function unmergedStages(dir: string): number[] {
  const output = gitOk(dir, ["ls-files", "-u"]);
  const stages = new Set<number>();
  for (const line of output.split(/\r?\n/)) {
    if (line.trim().length === 0) continue;
    const tab = line.indexOf("\t");
    const left = (tab >= 0 ? line.slice(0, tab) : line).trim().split(/\s+/);
    const stage = Number(left[2]);
    stages.add(stage);
  }
  return [...stages].sort((a, b) => a - b);
}

test(
  "Git merge driver: clean two-branch merge exits 0 and contains both changes",
  { skip: skipReason },
  (t) => {
    const repo = tempRepo(t, "bun-lock-merge-git-clean-");
    initRepo(repo);
    const demoRoot = path.resolve(process.cwd(), "demo", "clean");
    const base = fs.readFileSync(
      path.join(demoRoot, "base", "bun.lock"),
      "utf8",
    );
    const ours = fs.readFileSync(
      path.join(demoRoot, "ours", "bun.lock"),
      "utf8",
    );
    const theirs = fs.readFileSync(
      path.join(demoRoot, "theirs", "bun.lock"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(repo, ".gitattributes"),
      "bun.lock merge=bun-lock-merge\n",
    );
    writeAndCommit(repo, "bun.lock", base, "base lockfile");
    gitOk(repo, ["checkout", "-b", "ours"]);
    writeAndCommit(repo, "bun.lock", ours, "ours: add is-number");
    gitOk(repo, ["checkout", "main"]);
    gitOk(repo, ["checkout", "-b", "theirs"]);
    writeAndCommit(repo, "bun.lock", theirs, "theirs: add left-pad");
    gitOk(repo, ["checkout", "ours"]);
    const merge = git(repo, ["merge", "--no-edit", "theirs"]);
    assert.equal(
      merge.status,
      0,
      `clean merge should exit 0: ${merge.stderr}\n${merge.stdout}`,
    );
    const merged = fs.readFileSync(path.join(repo, "bun.lock"), "utf8");
    const expected = mergeLockfile({ base, ours, theirs });
    assert.equal(expected.status, "clean");
    assert.equal(merged, expected.text);
    assert.ok(merged.includes('"is-number": "7.0.0"'));
    assert.ok(merged.includes('"left-pad": "1.3.0"'));
    assert.ok(merged.includes("is-number@7.0.0"));
    assert.ok(merged.includes("left-pad@1.3.0"));
    assert.equal(gitOk(repo, ["status", "--porcelain"]).trim(), "");
    assert.equal(gitOk(repo, ["remote"]).trim(), "");
  },
);

test(
  "Git merge driver: conflicting merge exits non-zero, keeps our markers in %A, and records stages 1/2/3",
  { skip: skipReason },
  (t) => {
    const repo = tempRepo(t, "bun-lock-merge-git-conflict-");
    initRepo(repo);
    const fixtureRoot = path.resolve(
      process.cwd(),
      "fixtures",
      "dep-same-package-different-version",
    );
    const base = fs.readFileSync(
      path.join(fixtureRoot, "base", "bun.lock"),
      "utf8",
    );
    const ours = fs.readFileSync(
      path.join(fixtureRoot, "ours", "bun.lock"),
      "utf8",
    );
    const theirs = fs.readFileSync(
      path.join(fixtureRoot, "theirs", "bun.lock"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(repo, ".gitattributes"),
      "bun.lock merge=bun-lock-merge\n",
    );
    writeAndCommit(repo, "bun.lock", base, "base lockfile");
    gitOk(repo, ["checkout", "-b", "ours"]);
    writeAndCommit(repo, "bun.lock", ours, "ours changes is-number");
    gitOk(repo, ["checkout", "main"]);
    gitOk(repo, ["checkout", "-b", "theirs"]);
    writeAndCommit(repo, "bun.lock", theirs, "theirs changes is-number");
    gitOk(repo, ["checkout", "ours"]);
    const merge = git(repo, ["merge", "--no-edit", "theirs"]);
    assert.notEqual(merge.status, 0);
    const expected = mergeLockfile({ base, ours, theirs });
    assert.equal(expected.status, "conflict");
    const working = fs.readFileSync(path.join(repo, "bun.lock"), "utf8");
    assert.equal(working, expected.text);
    assert.equal(working.includes("<<<<<<< HEAD"), false);
    assert.equal(working.includes("<<<<<<< ours"), true);
    assert.equal(working.includes(">>>>>>> theirs"), true);
    const openingCount = working.split("<<<<<<< ours").length - 1;
    assert.equal(openingCount, expected.conflicts.length);
    assert.equal(openingCount, 2);
    assert.ok(working.includes("======="));
    assert.deepEqual(unmergedStages(repo), [1, 2, 3]);
    const stageLines = gitOk(repo, ["ls-files", "-u"])
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0);
    assert.equal(stageLines.length, 3);
    assert.ok(stageLines.every((line) => line.endsWith("\tbun.lock")));
    assert.equal(gitOk(repo, ["remote"]).trim(), "");
  },
);

test(
  "Git merge driver: path in a subdirectory containing spaces merges and prints the constant diagnostic",
  { skip: skipReason },
  (t) => {
    const repo = tempRepo(t, "bun-lock-merge-git-spaces-");
    initRepo(repo);
    const fixtureRoot = path.resolve(
      process.cwd(),
      "fixtures",
      "dep-same-package-different-version",
    );
    const base = fs.readFileSync(
      path.join(fixtureRoot, "base", "bun.lock"),
      "utf8",
    );
    const ours = fs.readFileSync(
      path.join(fixtureRoot, "ours", "bun.lock"),
      "utf8",
    );
    const theirs = fs.readFileSync(
      path.join(fixtureRoot, "theirs", "bun.lock"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(repo, ".gitattributes"),
      "bun.lock merge=bun-lock-merge\n",
    );
    const relativePath = "packages/my app/bun.lock";
    writeAndCommit(repo, relativePath, base, "base lockfile in spaced path");
    gitOk(repo, ["checkout", "-b", "ours"]);
    writeAndCommit(repo, relativePath, ours, "ours changes is-number");
    gitOk(repo, ["checkout", "main"]);
    gitOk(repo, ["checkout", "-b", "theirs"]);
    writeAndCommit(repo, relativePath, theirs, "theirs changes is-number");
    gitOk(repo, ["checkout", "ours"]);
    const merge = git(repo, ["merge", "--no-edit", "theirs"]);
    assert.notEqual(merge.status, 0);
    const expected = mergeLockfile({ base, ours, theirs });
    assert.equal(expected.status, "conflict");
    const working = fs.readFileSync(
      path.join(repo, "packages", "my app", "bun.lock"),
      "utf8",
    );
    assert.equal(working, expected.text);
    assert.ok(working.includes("<<<<<<< ours"));
    assert.equal(working.includes("<<<<<<< HEAD"), false);
    assert.deepEqual(unmergedStages(repo), [1, 2, 3]);
    const combined = `${merge.stdout}\n${merge.stderr}`;
    const diagnosticLine = combined
      .split(/\r?\n/)
      .find((line) => line.startsWith("bun-lock-merge: "));
    assert.equal(
      diagnosticLine,
      "bun-lock-merge: 2 conflict(s); conflict markers written",
    );
    assert.equal(
      fs.existsSync(path.join(repo, "packages", "my app", "bun.lock")),
      true,
    );
    assert.deepEqual(
      fs.readdirSync(path.join(repo, "packages", "my app")).sort(),
      ["bun.lock"],
    );
  },
);

test(
  "Git merge driver: shell metacharacters in a path are not executed and the conflict still merges",
  { skip: skipReason },
  (t) => {
    const repo = tempRepo(t, "bun-lock-merge-git-injection-");
    initRepo(repo);
    const fixtureRoot = path.resolve(
      process.cwd(),
      "fixtures",
      "dep-same-package-different-version",
    );
    const base = fs.readFileSync(
      path.join(fixtureRoot, "base", "bun.lock"),
      "utf8",
    );
    const ours = fs.readFileSync(
      path.join(fixtureRoot, "ours", "bun.lock"),
      "utf8",
    );
    const theirs = fs.readFileSync(
      path.join(fixtureRoot, "theirs", "bun.lock"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(repo, ".gitattributes"),
      "*.lock merge=bun-lock-merge\n",
    );
    const weirdSegment = "$(touch pwned) `touch pwned2`";
    const relativePath = `packages/${weirdSegment}/bun.lock`;
    writeAndCommit(repo, relativePath, base, "base lockfile in odd path");
    gitOk(repo, ["checkout", "-b", "ours"]);
    writeAndCommit(repo, relativePath, ours, "ours changes is-number");
    gitOk(repo, ["checkout", "main"]);
    gitOk(repo, ["checkout", "-b", "theirs"]);
    writeAndCommit(repo, relativePath, theirs, "theirs changes is-number");
    gitOk(repo, ["checkout", "ours"]);
    const merge = git(repo, ["merge", "--no-edit", "theirs"]);
    assert.notEqual(merge.status, 0);
    const expected = mergeLockfile({ base, ours, theirs });
    assert.equal(expected.status, "conflict");
    const filePath = path.join(repo, "packages", weirdSegment, "bun.lock");
    assert.equal(fs.readFileSync(filePath, "utf8"), expected.text);
    assert.deepEqual(unmergedStages(repo), [1, 2, 3]);
    const combined = `${merge.stdout}\n${merge.stderr}`;
    const diagnosticLine = combined
      .split(/\r?\n/)
      .find((line) => line.startsWith("bun-lock-merge: "));
    assert.equal(
      diagnosticLine,
      "bun-lock-merge: 2 conflict(s); conflict markers written",
    );
    assert.equal(fs.existsSync(path.join(repo, "pwned")), false);
    assert.equal(fs.existsSync(path.join(repo, "pwned2")), false);
    assert.deepEqual(
      fs.readdirSync(path.join(repo, "packages", weirdSegment)).sort(),
      ["bun.lock"],
    );
  },
);
