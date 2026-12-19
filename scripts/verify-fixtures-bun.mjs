#!/usr/bin/env node
// Dev-only helper: verify fixture side projects accept their bun.lock with Bun.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const fixturesDir = path.join(repoRoot, "fixtures");
const sides = ["base", "ours", "theirs"];
const SUPPORTED_BUN_VERSION = /^1\.(?:4\.5|5\.\d+)(?:[-+].*)?$/;

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120000,
    ...options,
  });
}

function main() {
  let bunVersion = "";
  try {
    bunVersion = run("bun", ["--version"]).trim();
  } catch (error) {
    console.error(
      `FAIL bun is not available: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
  console.log(`Bun version: ${bunVersion}`);
  if (!SUPPORTED_BUN_VERSION.test(bunVersion)) {
    console.error(
      `FAIL expected Bun 1.4.5 or 1.5.x for fixture verification, found ${bunVersion}`,
    );
    return 1;
  }

  if (!fs.existsSync(fixturesDir)) {
    console.error(`FAIL fixtures directory not found: ${fixturesDir}`);
    return 1;
  }
  const fixtureNames = fs
    .readdirSync(fixturesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) =>
      fs.existsSync(path.join(fixturesDir, name, "fixture.json")),
    )
    .sort();

  if (fixtureNames.length === 0) {
    console.error("FAIL no fixtures found");
    return 1;
  }

  let passed = 0;
  let failed = 0;
  let skipped = 0;

  for (const name of fixtureNames) {
    const fixtureRoot = path.join(fixturesDir, name);
    let fixture;
    try {
      fixture = JSON.parse(
        fs.readFileSync(path.join(fixtureRoot, "fixture.json"), "utf8"),
      );
    } catch (error) {
      failed += 1;
      const message =
        error instanceof Error ? error.message : String(error);
      console.log(`FAIL ${name} fixture.json could not be read: ${message}`);
      continue;
    }
    const validSides = new Set(
      Array.isArray(fixture.bunValidSides) ? fixture.bunValidSides : [],
    );
    for (const side of sides) {
      if (!validSides.has(side)) {
        skipped += 1;
        console.log(`SKIP ${name} ${side} (not listed in bunValidSides)`);
        continue;
      }
      const sideDir = path.join(fixtureRoot, side);
      if (!fs.existsSync(path.join(sideDir, "bun.lock"))) {
        failed += 1;
        console.log(`FAIL ${name} ${side} bun.lock is missing`);
        continue;
      }
      const tempDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "bun-lock-merge-fixture-"),
      );
      try {
        fs.cpSync(sideDir, tempDir, { recursive: true });
        run(
          "bun",
          ["install", "--frozen-lockfile", "--ignore-scripts"],
          { cwd: tempDir },
        );
        passed += 1;
        console.log(
          `PASS ${name} ${side} (bun install --frozen-lockfile --ignore-scripts)`,
        );
      } catch (error) {
        failed += 1;
        const stdout =
          error !== null &&
          typeof error === "object" &&
          "stdout" in error &&
          typeof error.stdout === "string"
            ? error.stdout.trim()
            : "";
        const stderr =
          error !== null &&
          typeof error === "object" &&
          "stderr" in error &&
          typeof error.stderr === "string"
            ? error.stderr.trim()
            : "";
        const detail =
          [stdout, stderr].filter((part) => part.length > 0).join("\n") ||
          (error instanceof Error ? error.message : String(error));
        console.log(`FAIL ${name} ${side} (bun frozen install failed)`);
        console.log(
          detail
            .split(/\r?\n/)
            .map((line) => `    ${line}`)
            .join("\n"),
        );
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    }
  }

  console.log(
    `Summary: ${passed} passed, ${failed} failed, ${skipped} skipped`,
  );
  return failed === 0 ? 0 : 1;
}

process.exitCode = main();
