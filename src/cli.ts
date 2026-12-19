#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { TextDecoder } from "node:util";
import { mergeLockfile, VERSION } from "./index.js";
import type { MergeResult } from "./index.js";

const HELPTEXT = `bun-lock-merge ${VERSION}

Usage:
  bun-lock-merge merge <base> <ours> <theirs> [--output <file>] [--marker-size <n>]
  bun-lock-merge merge-driver <ancestor> <current> <other> <marker-size> [ignored-pathname]
  bun-lock-merge --help
  bun-lock-merge --version

Direct merge:
  merge reads base, ours, and theirs as UTF-8 files and writes the merged
  bun.lock text to stdout, or atomically to --output <file> when given.
  --marker-size <n> sets the marker character count (integer 7..64, default 7).

Git merge driver:
  merge-driver takes four required arguments in Git placeholder order:
    %O %A %B %L
  ancestor (%O), current (%A, ours and the only output file), other (%B),
  and marker size (%L as an integer 7..64). An optional fifth pathname
  argument is accepted and ignored; it is never used or printed.
  It writes the result atomically to %A only and prints nothing to stdout.

Conflict markers:
  Conflicts use two-way Git-style markers at column 0 with fixed labels:
    <<<<<<< ours
    =======
    >>>>>>> theirs
  Labels are always ours and theirs; marker size defaults to 7.

Exit codes:
  0  Clean merge, or --help/--version.
  1  Conflict result produced; markers were written to the destination.
  2  Usage or operational error; the destination was left untouched.
`;

interface IoResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function readUtf8File(file: string): string {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(file);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot read ${JSON.stringify(file)}: ${message}`);
  }
  try {
    return utf8Decoder.decode(bytes);
  } catch {
    throw new Error(
      `File ${JSON.stringify(file)} is not valid UTF-8`,
    );
  }
}

function writeFileAtomic(destination: string, content: string): void {
  const dir = path.dirname(destination);
  const base = path.basename(destination);
  let existingMode: number | null = null;
  try {
    const stat = fs.statSync(destination);
    if (stat.isFile()) {
      existingMode = stat.mode & 0o777;
    }
  } catch (error) {
    const code =
      error !== null && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code)
        : "";
    if (code !== "ENOENT") {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Cannot inspect destination: ${message}`);
    }
  }
  const tempName = `.${base}.${process.pid}.${Date.now().toString(36)}.${randomBytes(6).toString("hex")}.tmp`;
  const tempPath = path.join(dir, tempName);
  let fd: number | null = null;
  let tempCreated = false;
  try {
    fd = fs.openSync(tempPath, "wx", existingMode ?? 0o666);
    tempCreated = true;
    fs.writeFileSync(fd, Buffer.from(content, "utf8"));
    fs.closeSync(fd);
    fd = null;
    if (existingMode !== null) {
      try {
        fs.chmodSync(tempPath, existingMode);
      } catch {
        // Mode preservation is best-effort on platforms without chmod support.
      }
    }
    fs.renameSync(tempPath, destination);
    tempCreated = false;
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors while cleaning up.
      }
    }
    if (tempCreated) {
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // Ignore cleanup errors.
      }
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot write ${JSON.stringify(destination)}: ${message}`);
  }
}

function parseMarkerSize(value: string): number | null {
  if (!/^[0-9]+$/.test(value)) return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 7 || parsed > 64) return null;
  return parsed;
}

function comparablePath(filePath: string): string {
  let resolved = path.resolve(filePath);
  try {
    resolved = fs.realpathSync.native(resolved);
  } catch {
    // A destination that does not exist yet keeps its resolved spelling.
  }
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function sameFile(a: string, b: string): boolean {
  if (comparablePath(a) === comparablePath(b)) {
    return true;
  }
  try {
    const statA = fs.statSync(a);
    const statB = fs.statSync(b);
    return (
      statA.ino !== 0 &&
      statA.dev === statB.dev &&
      statA.ino === statB.ino
    );
  } catch {
    return false;
  }
}

function usageError(message: string): IoResult {
  return {
    code: 2,
    stdout: "",
    stderr:
      `bun-lock-merge: ${message}\n` +
      "Run 'bun-lock-merge --help' for usage.\n",
  };
}

function operationalError(message: string): IoResult {
  return {
    code: 2,
    stdout: "",
    stderr: `bun-lock-merge: ${message}\n`,
  };
}

function runDirectMerge(args: readonly string[]): IoResult {
  const positionals: string[] = [];
  let outputFile: string | null = null;
  let markerSizeText: string | null = null;
  let i = 0;
  while (i < args.length) {
    const arg = args[i]!;
    if (arg === "--output") {
      if (outputFile !== null) {
        return usageError("option --output was given more than once");
      }
      if (i + 1 >= args.length) {
        return usageError("option --output requires a value");
      }
      outputFile = args[i + 1]!;
      i += 2;
      continue;
    }
    if (arg === "--marker-size") {
      if (markerSizeText !== null) {
        return usageError("option --marker-size was given more than once");
      }
      if (i + 1 >= args.length) {
        return usageError("option --marker-size requires a value");
      }
      markerSizeText = args[i + 1]!;
      i += 2;
      continue;
    }
    if (arg.startsWith("-")) {
      return usageError(`unknown option ${JSON.stringify(arg)}`);
    }
    positionals.push(arg);
    i += 1;
  }
  if (positionals.length !== 3) {
    return usageError(
      "merge expects exactly three file arguments: <base> <ours> <theirs>",
    );
  }
  let markerSize = 7;
  if (markerSizeText !== null) {
    const parsed = parseMarkerSize(markerSizeText);
    if (parsed === null) {
      return usageError(
        `invalid marker size ${JSON.stringify(markerSizeText)}; expected an integer in 7..64`,
      );
    }
    markerSize = parsed;
  }
  const [baseFile, oursFile, theirsFile] = positionals as [
    string,
    string,
    string,
  ];
  let resolvedOutput: string | null = null;
  if (outputFile !== null) {
    resolvedOutput = path.resolve(outputFile);
    if (
      sameFile(outputFile, baseFile) ||
      sameFile(outputFile, oursFile) ||
      sameFile(outputFile, theirsFile)
    ) {
      return usageError("--output must not be the same file as an input");
    }
  }
  let base: string;
  let ours: string;
  let theirs: string;
  try {
    base = readUtf8File(baseFile);
    ours = readUtf8File(oursFile);
    theirs = readUtf8File(theirsFile);
  } catch (error) {
    return operationalError(
      error instanceof Error ? error.message : String(error),
    );
  }
  let result: MergeResult;
  try {
    result = mergeLockfile({ base, ours, theirs }, { markerSize });
  } catch (error) {
    return operationalError(
      error instanceof Error ? error.message : String(error),
    );
  }
  if (resolvedOutput !== null) {
    try {
      writeFileAtomic(resolvedOutput, result.text);
    } catch (error) {
      return operationalError(
        error instanceof Error ? error.message : String(error),
      );
    }
    if (result.status === "conflict") {
      return {
        code: 1,
        stdout: "",
        stderr: `bun-lock-merge: ${result.conflicts.length} conflict(s); conflict markers written\n`,
      };
    }
    return { code: 0, stdout: "", stderr: "" };
  }
  if (result.status === "conflict") {
    return {
      code: 1,
      stdout: result.text,
      stderr: `bun-lock-merge: ${result.conflicts.length} conflict(s); conflict markers written\n`,
    };
  }
  return { code: 0, stdout: result.text, stderr: "" };
}

function runMergeDriver(args: readonly string[]): IoResult {
  if (args.length !== 4 && args.length !== 5) {
    return operationalError(
      "merge-driver expects four arguments (<ancestor> <current> <other> <marker-size>) and accepts an optional ignored pathname",
    );
  }
  const [ancestorFile, currentFile, otherFile, markerSizeText] = args as [
    string,
    string,
    string,
    string,
  ];
  const markerSize = parseMarkerSize(markerSizeText);
  if (markerSize === null) {
    return operationalError(
      `invalid marker size ${JSON.stringify(markerSizeText)}; expected an integer in 7..64`,
    );
  }
  let base: string;
  let ours: string;
  let theirs: string;
  try {
    base = readUtf8File(ancestorFile);
    ours = readUtf8File(currentFile);
    theirs = readUtf8File(otherFile);
  } catch (error) {
    return operationalError(
      error instanceof Error ? error.message : String(error),
    );
  }
  let result: MergeResult;
  try {
    result = mergeLockfile({ base, ours, theirs }, { markerSize });
  } catch (error) {
    return operationalError(
      error instanceof Error ? error.message : String(error),
    );
  }
  try {
    writeFileAtomic(currentFile, result.text);
  } catch (error) {
    return operationalError(
      error instanceof Error ? error.message : String(error),
    );
  }
  if (result.status === "conflict") {
    return {
      code: 1,
      stdout: "",
      stderr: `bun-lock-merge: ${result.conflicts.length} conflict(s); conflict markers written\n`,
    };
  }
  return { code: 0, stdout: "", stderr: "" };
}

function runCli(argv: readonly string[]): IoResult {
  if (argv.length === 0) {
    return usageError("no command given");
  }
  const command = argv[0]!;
  if (command === "--help") {
    if (argv.length !== 1) {
      return usageError("--help does not accept other arguments");
    }
    return { code: 0, stdout: HELPTEXT, stderr: "" };
  }
  if (command === "--version") {
    if (argv.length !== 1) {
      return usageError("--version does not accept other arguments");
    }
    return { code: 0, stdout: `${VERSION}\n`, stderr: "" };
  }
  if (command === "merge") {
    return runDirectMerge(argv.slice(1));
  }
  if (command === "merge-driver") {
    return runMergeDriver(argv.slice(1));
  }
  if (command === "help" || command === "-h" || command === "-v") {
    return usageError(`unsupported alias ${JSON.stringify(command)}`);
  }
  return usageError(`unknown command ${JSON.stringify(command)}`);
}

function main(): void {
  const result = runCli(process.argv.slice(2));
  if (result.stdout.length > 0) {
    process.stdout.write(result.stdout);
  }
  if (result.stderr.length > 0) {
    process.stderr.write(result.stderr);
  }
  process.exitCode = result.code;
}

main();
