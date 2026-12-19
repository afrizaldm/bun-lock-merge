import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { mergeLockfile } from "../src/index.js";
import { parseJsonc } from "../src/jsonc.js";

const minimal = `{
  "lockfileVersion": 2,
  "workspaces": {
    "": {}
  },
  "packages": {}
}`;

function mergeValidOurs(text: string): void {
  const result = mergeLockfile({ base: minimal, ours: text, theirs: minimal });
  assert.equal(result.status, "clean");
  assert.equal(result.text, text);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.conflicts, []);
}

function lineColOf(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let column = 1;
  for (let i = 0; i < offset; i += 1) {
    if (text[i] === "\n") {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
  }
  return { line, column };
}

test("real Bun 1.4.5 fixture lockfile is accepted and copied verbatim", () => {
  const fixtureLock = fs.readFileSync(
    path.resolve(
      process.cwd(),
      "fixtures",
      "dep-same-package-different-version",
      "base",
      "bun.lock",
    ),
    "utf8",
  );
  const result = mergeLockfile({
    base: fixtureLock,
    ours: fixtureLock,
    theirs: fixtureLock,
  });
  assert.equal(result.status, "clean");
  assert.equal(result.text, fixtureLock);
});

test("parser accepts comments, block comments, trailing commas, and comments after root", () => {
  const text = `// leading document comment
  {
    /* block
       comment */
    "lockfileVersion": 2,
    "workspaces": {
      "": {
        "name": "app", // same-line comment
      },
    },
    "packages": {
      "is-number": ["is-number@7.0.0", "", {}, "sha512-x"], /* trailing */
    },
  }
  // trailing document comment
  `;
  mergeValidOurs(text);
  const parsed = parseJsonc(text);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.ok(parsed.comments.length >= 4);
    assert.equal(parsed.root.members.length, 3);
  }
});

test("parser accepts CRLF, reordered keys, compact single-line objects, and no trailing newline", () => {
  const crlf = minimal.replace(/\n/g, "\r\n");
  mergeValidOurs(crlf);
  const reordered = `{
  "packages": {},
  "configVersion": 0,
  "workspaces": { "": {} },
  "lockfileVersion": 2
}`;
  mergeValidOurs(reordered);
  const compact =
    '{"lockfileVersion":2,"workspaces":{"":{"name":"app"}},"packages":{"a":["a@1.0.0","",{}]}}';
  mergeValidOurs(compact);
  const compactSpaced =
    '{ "lockfileVersion" : 2 , "workspaces" : { "" : { } } , "packages" : { "a" : [ "a@1.0.0" ] } }';
  mergeValidOurs(compactSpaced);
});

test("parser decodes escaped quotes, backslashes, unicode escapes, and treats __proto__ as data", () => {
  const text = String.raw`{
  "lockfileVersion": 2,
  "workspaces": {
    "packages/a\"b\\c": {
      "name": "weird",
      "dependencies": {
        "d\u0065p": "1.0.0"
      }
    }
  },
  "overrides": {
    "is-number": "7.0.0"
  },
  "packageExtensions": {
    "__proto__": { "constructor": "value" },
    "constructor": { "__proto__": [1, 2, 3] }
  },
  "packages": {
    "__proto__": ["__proto__@1.0.0", "", {}, "sha512-x"],
    "a": ["a@1.0.0"]
  }
}`;
  mergeValidOurs(text);
  const parsed = parseJsonc(text);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    const workspaces = parsed.root.members.find((m) => m.key === "workspaces")!;
    assert.equal(workspaces.value.kind, "object");
    if (workspaces.value.kind === "object") {
      assert.equal(workspaces.value.members[0]!.key, 'packages/a"b\\c');
      assert.equal(workspaces.value.members[0]!.value.kind, "object");
      if (workspaces.value.members[0]!.value.kind === "object") {
        const deps = workspaces.value.members[0]!.value.members.find(
          (member) => member.key === "dependencies",
        )!;
        assert.equal(deps.key, "dependencies");
        if (deps.value.kind === "object") {
          assert.equal(deps.value.members[0]!.key, "dep");
        }
      }
    }
  }
  const unicodeOnly = `{"lockfileVersion":2,"workspaces":{"\\u0061":{}},"packages":{}}`;
  mergeValidOurs(unicodeOnly);
});

test("invalid inputs return invalid-input conflicts with side, code, offset, line, and column", () => {
  const cases: Array<{
    name: string;
    text: string;
    side: "base" | "ours" | "theirs";
    code: "lexical" | "syntax" | "duplicate-key" | "unsupported-version" | "unsupported-shape";
    needle: string;
    occurrence?: number;
  }> = [
    { name: "empty", text: "", side: "ours", code: "syntax", needle: "" },
    { name: "non-object root", text: "[]", side: "ours", code: "syntax", needle: "[" },
    { name: "BOM", text: `\uFEFF${minimal}`, side: "ours", code: "lexical", needle: "" },
    {
      name: "unterminated block comment",
      text: `{\n  "lockfileVersion": 2, /* nope\n  "workspaces": {},\n  "packages": {}\n}`,
      side: "ours",
      code: "lexical",
      needle: "/* nope",
    },
    {
      name: "unterminated string",
      text: `{\n  "lockfileVersion": "abc`,
      side: "ours",
      code: "lexical",
      needle: '"abc',
    },
    { name: "single quotes", text: `{'lockfileVersion': 2}`, side: "ours", code: "lexical", needle: "'" },
    { name: "unquoted key", text: `{lockfileVersion: 2}`, side: "base", code: "lexical", needle: "lockfileVersion" },
    {
      name: "leading comma",
      text: `{,"lockfileVersion": 2, "workspaces": {}, "packages": {}}`,
      side: "ours",
      code: "syntax",
      needle: ",",
    },
    {
      name: "double trailing comma",
      text: `{"lockfileVersion": 2, "workspaces": {}, "packages": {},,}`,
      side: "theirs",
      code: "syntax",
      needle: ",,",
    },
    {
      name: "trailing content",
      text: `${minimal}\n{}`,
      side: "ours",
      code: "syntax",
      needle: "{}",
      occurrence: 1,
    },
    {
      name: "duplicate decoded key",
      text: `{\n  "lockfileVersion": 2,\n  "workspaces": { "a": {}, "\\u0061": {} },\n  "packages": {}\n}`,
      side: "ours",
      code: "duplicate-key",
      needle: '"\\u0061"',
    },
    {
      name: "duplicate nested key",
      text: `{"lockfileVersion":2,"workspaces":{},"packages":{},"packageExtensions":{"x":{"a":1,"a":2}}}`,
      side: "base",
      code: "duplicate-key",
      needle: '"a":2',
    },
    {
      name: "unknown top-level key",
      text: `{"lockfileVersion":2,"workspaces":{},"packages":{},"futureField":{}}`,
      side: "theirs",
      code: "unsupported-shape",
      needle: '"futureField"',
    },
    {
      name: "missing required field",
      text: `{"lockfileVersion":2,"workspaces":{}}`,
      side: "ours",
      code: "unsupported-shape",
      needle: "{\"lockfileVersion\"",
      occurrence: -1,
    },
    {
      name: "wrong workspaces type",
      text: `{"lockfileVersion":2,"workspaces":[],"packages":{}}`,
      side: "ours",
      code: "unsupported-shape",
      needle: "[]",
    },
    {
      name: "wrong packages entry type",
      text: `{"lockfileVersion":2,"workspaces":{},"packages":{"a":[]}}`,
      side: "ours",
      code: "unsupported-shape",
      needle: "[]",
    },
    {
      name: "wrong trustedDependencies element type",
      text: `{"lockfileVersion":2,"workspaces":{},"packages":{},"trustedDependencies":["ok",1]}`,
      side: "ours",
      code: "unsupported-shape",
      needle: "1]",
    },
    {
      name: "wrong optionalPeers type",
      text: `{"lockfileVersion":2,"workspaces":{"":{"optionalPeers":"react"}},"packages":{}}`,
      side: "ours",
      code: "unsupported-shape",
      needle: '"react"',
    },
    {
      name: "wrong optionalPeers element type",
      text: `{"lockfileVersion":2,"workspaces":{"":{"optionalPeers":["react",1]}},"packages":{}}`,
      side: "ours",
      code: "unsupported-shape",
      needle: "1]",
    },
    {
      name: "lockfileVersion other than 2",
      text: `{"lockfileVersion":3,"workspaces":{},"packages":{}}`,
      side: "ours",
      code: "unsupported-version",
      needle: "3",
    },
    {
      name: "configVersion other than 0 or 1",
      text: `{"lockfileVersion":2,"configVersion":2,"workspaces":{},"packages":{}}`,
      side: "theirs",
      code: "unsupported-version",
      needle: "2,\"workspaces\"",
    },
    {
      name: "configVersion wrong type",
      text: `{"lockfileVersion":2,"configVersion":"1","workspaces":{},"packages":{}}`,
      side: "base",
      code: "unsupported-shape",
      needle: '"1"',
    },
    {
      name: "unknown workspace key",
      text: `{"lockfileVersion":2,"workspaces":{"":{"wat":true}},"packages":{}}`,
      side: "ours",
      code: "unsupported-shape",
      needle: '"wat"',
    },
    {
      name: "non-finite number",
      text: `{"lockfileVersion":1e999,"workspaces":{},"packages":{}}`,
      side: "ours",
      code: "lexical",
      needle: "1e999",
    },
    {
      name: "NaN token",
      text: `{"lockfileVersion":NaN,"workspaces":{},"packages":{}}`,
      side: "ours",
      code: "lexical",
      needle: "NaN",
    },
    {
      name: "unescaped control character",
      text: `{"lockfileVersion":2,"workspaces":{"a\u0001":{}},"packages":{}}`,
      side: "ours",
      code: "lexical",
      needle: "\u0001",
    },
    {
      name: "bad escape",
      text: `{"lockfileVersion":2,"workspaces":{"\\x":{}},"packages":{}}`,
      side: "ours",
      code: "lexical",
      needle: "\\x",
    },
  ];

  for (const testCase of cases) {
    const expectedOffset =
      testCase.name === "empty"
        ? 0
        : testCase.name === "trailing content"
          ? testCase.text.indexOf("{}", minimal.length)
          : testCase.name === "missing required field" || testCase.name === "non-object root"
            ? 0
            : testCase.occurrence === -1
              ? 0
              : testCase.text.indexOf(testCase.needle);
    let actualOffset = expectedOffset;
    if (testCase.name === "double trailing comma") {
      actualOffset = testCase.text.indexOf(",,") + 1;
    } else if (testCase.name === "configVersion other than 0 or 1") {
      actualOffset = testCase.text.indexOf("2,\"workspaces\"");
    }
    const offset = actualOffset;
    const result =
      testCase.side === "base"
        ? mergeLockfile({ base: testCase.text, ours: minimal, theirs: minimal })
        : testCase.side === "ours"
          ? mergeLockfile({ base: minimal, ours: testCase.text, theirs: minimal })
          : mergeLockfile({ base: minimal, ours: minimal, theirs: testCase.text });
    assert.equal(result.status, "conflict", testCase.name);
    assert.equal(result.issues.length, 1, testCase.name);
    const issue = result.issues[0]!;
    assert.equal(issue.side, testCase.side, testCase.name);
    assert.equal(issue.code, testCase.code, `${testCase.name}: ${issue.message}`);
    assert.equal(issue.offset, offset, `${testCase.name}: ${issue.message}`);
    const expectedCol = lineColOf(testCase.text, offset);
    assert.equal(issue.line, expectedCol.line, testCase.name);
    assert.equal(issue.column, expectedCol.column, testCase.name);
    assert.ok(issue.message.length > 0, testCase.name);
  }
});

test("parser rejects excessive JSON nesting as a syntax issue", () => {
  let nested = "[]";
  for (let i = 0; i < 3000; i += 1) {
    nested = `[${nested}]`;
  }
  const deep = `{"lockfileVersion":2,"configVersion":1,"workspaces":{"":{"name":"root"}},"packageExtensions":{"pkg":${nested}},"packages":{}}`;
  const parsed = parseJsonc(deep);
  assert.equal(parsed.ok, false);
  if (!parsed.ok) {
    assert.equal(parsed.issue.code, "syntax");
    assert.match(parsed.issue.message, /nesting depth/i);
  }
});

test("invalid base conflicts even when ours and theirs are valid and identical", () => {
  const result = mergeLockfile({
    base: "not json",
    ours: minimal,
    theirs: minimal,
  });
  assert.equal(result.status, "conflict");
  assert.equal(result.conflicts[0]!.kind, "invalid-input");
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0]!.side, "base");
  assert.equal(result.text.startsWith("<<<<<<< ours\n"), true);
});

test("multiple failing sides produce issues in base, ours, theirs order", () => {
  const badBase = `{"lockfileVersion":3,"workspaces":{},"packages":{}}`;
  const badTheirs = `{"lockfileVersion":2,"workspaces":{},"packages":{},"x":1}`;
  const result = mergeLockfile({
    base: badBase,
    ours: minimal,
    theirs: badTheirs,
  });
  assert.equal(result.status, "conflict");
  assert.deepEqual(
    result.issues.map((issue) => [issue.side, issue.code]),
    [
      ["base", "unsupported-version"],
      ["theirs", "unsupported-shape"],
    ],
  );
});
