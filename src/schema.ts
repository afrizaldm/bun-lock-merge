import type {
  InputIssue,
  InputIssueCode,
  InputSide,
} from "./index.js";
import {
  commentsInRange,
  offsetToLineColumn,
  parseJsonc,
  type CommentToken,
  type JsonNode,
  type JsonObject,
  type MemberNode,
} from "./jsonc.js";

export type Sem =
  | null
  | boolean
  | number
  | string
  | readonly Sem[]
  | ReadonlyMap<string, Sem>;

export type SchemaKind =
  | "root"
  | "workspaces"
  | "workspace"
  | "depMap"
  | "strMap"
  | "catalogs"
  | "catalog"
  | "packages";

export interface SourceDoc {
  readonly side: InputSide;
  readonly text: string;
  readonly comments: readonly CommentToken[];
}

export interface LeafNode {
  readonly kind: "leaf";
  readonly member: MemberNode;
  readonly doc: SourceDoc;
  readonly sem: Sem;
  readonly comments: readonly string[];
}

export interface ChildEntry {
  readonly key: string;
  readonly member: MemberNode;
  readonly val: NodeVal;
}

export interface ObjectNodeVal {
  readonly kind: "object";
  readonly member: MemberNode | null;
  readonly doc: SourceDoc;
  readonly ast: JsonObject;
  readonly wrapperComments: readonly string[];
  readonly children: ReadonlyMap<string, ChildEntry>;
  readonly schema: SchemaKind;
}

export type NodeVal = LeafNode | ObjectNodeVal;

export interface SideDoc extends SourceDoc {
  readonly rootAst: JsonObject;
  readonly root: ObjectNodeVal;
}

export type BuildSideResult =
  | { readonly ok: true; readonly doc: SideDoc }
  | { readonly ok: false; readonly issue: InputIssue };

class SchemaError extends Error {
  readonly code: InputIssueCode;
  readonly offset: number;

  constructor(code: InputIssueCode, message: string, offset: number) {
    super(message);
    this.code = code;
    this.offset = offset;
  }
}

function fail(
  code: InputIssueCode,
  message: string,
  offset: number,
): never {
  throw new SchemaError(code, message, offset);
}

export function semFromNode(node: JsonNode): Sem {
  switch (node.kind) {
    case "null":
      return null;
    case "boolean":
      return node.value;
    case "number":
      return node.value;
    case "string":
      return node.value;
    case "array":
      return node.elements.map((element) => semFromNode(element));
    case "object": {
      const map = new Map<string, Sem>();
      for (const member of node.members) {
        map.set(member.key, semFromNode(member.value));
      }
      return map;
    }
  }
}

export function semEqual(a: Sem, b: Sem): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!semEqual(a[i]!, b[i]!)) return false;
    }
    return true;
  }
  if (a instanceof Map) {
    if (!(b instanceof Map)) return false;
    if (a.size !== b.size) return false;
    for (const [key, value] of a) {
      if (!b.has(key)) return false;
      if (!semEqual(value, b.get(key)!)) return false;
    }
    return true;
  }
  if (b instanceof Map) return false;
  return false;
}

export function stringArrayEqual(
  a: readonly string[],
  b: readonly string[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function nodeSemEqual(a: NodeVal, b: NodeVal): boolean {
  if (a.kind === "leaf" && b.kind === "leaf") {
    return semEqual(a.sem, b.sem);
  }
  if (a.kind === "object" && b.kind === "object") {
    if (a.children.size !== b.children.size) return false;
    for (const [key, entry] of a.children) {
      const other = b.children.get(key);
      if (other === undefined) return false;
      if (!nodeSemEqual(entry.val, other.val)) return false;
    }
    return true;
  }
  return false;
}

export function nodeFullEqual(a: NodeVal, b: NodeVal): boolean {
  if (a.kind === "leaf" && b.kind === "leaf") {
    return semEqual(a.sem, b.sem) && stringArrayEqual(a.comments, b.comments);
  }
  if (a.kind === "object" && b.kind === "object") {
    if (!stringArrayEqual(a.wrapperComments, b.wrapperComments)) return false;
    if (a.children.size !== b.children.size) return false;
    for (const [key, entry] of a.children) {
      const other = b.children.get(key);
      if (other === undefined) return false;
      if (!nodeFullEqual(entry.val, other.val)) return false;
    }
    return true;
  }
  return false;
}

function commentSig(doc: SourceDoc, start: number, end: number): string[] {
  return commentsInRange(doc.comments, start, end).map(
    (token) => token.normalized,
  );
}

function wrapperSignature(
  doc: SourceDoc,
  ast: JsonObject,
  outer: MemberNode | null,
): string[] {
  const parts: string[] = [];
  if (outer !== null) {
    parts.push(...commentSig(doc, outer.snippetStart, ast.start));
  } else {
    parts.push(...commentSig(doc, 0, ast.start));
  }
  if (ast.members.length === 0) {
    parts.push(...commentSig(doc, ast.openBrace + 1, ast.closeBrace));
  } else {
    parts.push(
      ...commentSig(doc, ast.openBrace + 1, ast.members[0]!.snippetStart),
    );
    parts.push(
      ...commentSig(
        doc,
        ast.members[ast.members.length - 1]!.rawEnd,
        ast.closeBrace,
      ),
    );
  }
  if (outer !== null) {
    parts.push(...commentSig(doc, ast.end, outer.rawEnd));
  } else {
    parts.push(...commentSig(doc, ast.end, doc.text.length));
  }
  return parts;
}

function makeLeaf(doc: SourceDoc, member: MemberNode): LeafNode {
  return {
    kind: "leaf",
    member,
    doc,
    sem: semFromNode(member.value),
    comments: commentSig(doc, member.snippetStart, member.rawEnd),
  };
}

function makeObject(
  doc: SourceDoc,
  ast: JsonObject,
  member: MemberNode | null,
  wrapperComments: readonly string[],
  children: Map<string, ChildEntry>,
  schema: SchemaKind,
): ObjectNodeVal {
  return {
    kind: "object",
    member,
    doc,
    ast,
    wrapperComments,
    children,
    schema,
  };
}

function requireObjectValue(
  member: MemberNode,
  context: string,
): JsonObject {
  if (member.value.kind !== "object") {
    fail(
      "unsupported-shape",
      `${context} must be an object`,
      member.value.start,
    );
  }
  return member.value;
}

function buildStringMapObject(
  doc: SourceDoc,
  ast: JsonObject,
  outer: MemberNode | null,
  schema: SchemaKind,
  context: string,
): ObjectNodeVal {
  const children = new Map<string, ChildEntry>();
  for (const member of ast.members) {
    if (member.value.kind !== "string") {
      fail(
        "unsupported-shape",
        `${context} value for ${JSON.stringify(member.key)} must be a string`,
        member.value.start,
      );
    }
    children.set(member.key, {
      key: member.key,
      member,
      val: makeLeaf(doc, member),
    });
  }
  const wrapperComments = wrapperSignature(doc, ast, outer);
  return makeObject(doc, ast, outer, wrapperComments, children, schema);
}

function buildDepMap(
  doc: SourceDoc,
  ast: JsonObject,
  outer: MemberNode,
): ObjectNodeVal {
  return buildStringMapObject(doc, ast, outer, "depMap", "Dependency spec");
}

function buildWorkspaceObject(
  doc: SourceDoc,
  ast: JsonObject,
  outer: MemberNode,
): ObjectNodeVal {
  const children = new Map<string, ChildEntry>();
  for (const member of ast.members) {
    switch (member.key) {
      case "name":
      case "version":
      case "binDir": {
        if (member.value.kind !== "string") {
          fail(
            "unsupported-shape",
            `Workspace field ${JSON.stringify(member.key)} must be a string`,
            member.value.start,
          );
        }
        children.set(member.key, {
          key: member.key,
          member,
          val: makeLeaf(doc, member),
        });
        break;
      }
      case "bin": {
        if (member.value.kind === "string") {
          children.set(member.key, {
            key: member.key,
            member,
            val: makeLeaf(doc, member),
          });
          break;
        }
        if (member.value.kind === "object") {
          for (const binEntry of member.value.members) {
            if (binEntry.value.kind !== "string") {
              fail(
                "unsupported-shape",
                "Workspace field \"bin\" must contain only string values",
                binEntry.value.start,
              );
            }
          }
          children.set(member.key, {
            key: member.key,
            member,
            val: makeLeaf(doc, member),
          });
          break;
        }
        fail(
          "unsupported-shape",
          "Workspace field \"bin\" must be a string or an object of strings",
          member.value.start,
        );
        break;
      }
      case "dependencies":
      case "devDependencies":
      case "optionalDependencies":
      case "peerDependencies": {
        const valueObj = requireObjectValue(
          member,
          `Workspace field ${JSON.stringify(member.key)}`,
        );
        children.set(member.key, {
          key: member.key,
          member,
          val: buildDepMap(doc, valueObj, member),
        });
        break;
      }
      case "optionalPeers": {
        validateStringArrayField(member, "optionalPeers");
        children.set(member.key, {
          key: member.key,
          member,
          val: makeLeaf(doc, member),
        });
        break;
      }
      default:
        fail(
          "unsupported-shape",
          `Unknown workspace field ${JSON.stringify(member.key)}`,
          member.keyStart,
        );
    }
  }
  const wrapperComments = wrapperSignature(doc, ast, outer);
  return makeObject(doc, ast, outer, wrapperComments, children, "workspace");
}

function buildWorkspacesObject(
  doc: SourceDoc,
  ast: JsonObject,
  outer: MemberNode,
): ObjectNodeVal {
  const children = new Map<string, ChildEntry>();
  for (const member of ast.members) {
    const valueObj = requireObjectValue(
      member,
      `Workspace ${JSON.stringify(member.key)}`,
    );
    children.set(member.key, {
      key: member.key,
      member,
      val: buildWorkspaceObject(doc, valueObj, member),
    });
  }
  const wrapperComments = wrapperSignature(doc, ast, outer);
  return makeObject(doc, ast, outer, wrapperComments, children, "workspaces");
}

function buildCatalogsObject(
  doc: SourceDoc,
  ast: JsonObject,
  outer: MemberNode,
): ObjectNodeVal {
  const children = new Map<string, ChildEntry>();
  for (const member of ast.members) {
    const valueObj = requireObjectValue(
      member,
      `Catalog ${JSON.stringify(member.key)}`,
    );
    children.set(member.key, {
      key: member.key,
      member,
      val: buildStringMapObject(
        doc,
        valueObj,
        member,
        "catalog",
        "Catalog dependency spec",
      ),
    });
  }
  const wrapperComments = wrapperSignature(doc, ast, outer);
  return makeObject(doc, ast, outer, wrapperComments, children, "catalogs");
}

function buildStringMapTopLevel(
  doc: SourceDoc,
  ast: JsonObject,
  outer: MemberNode,
  schema: SchemaKind,
  context: string,
): ObjectNodeVal {
  return buildStringMapObject(doc, ast, outer, schema, context);
}

function validateStringArrayField(
  member: MemberNode,
  fieldName: string,
): void {
  if (member.value.kind !== "array") {
    fail(
      "unsupported-shape",
      `"${fieldName}" must be an array of strings`,
      member.value.start,
    );
  }
  for (const element of member.value.elements) {
    if (element.kind !== "string") {
      fail(
        "unsupported-shape",
        `"${fieldName}" must contain only strings`,
        element.start,
      );
    }
  }
}

function buildPackagesObject(
  doc: SourceDoc,
  ast: JsonObject,
  outer: MemberNode,
): ObjectNodeVal {
  const children = new Map<string, ChildEntry>();
  for (const member of ast.members) {
    if (member.value.kind !== "array") {
      fail(
        "unsupported-shape",
        `Package entry ${JSON.stringify(member.key)} must be an array`,
        member.value.start,
      );
    }
    const first = member.value.elements[0];
    if (member.value.elements.length === 0 || first === undefined || first.kind !== "string") {
      fail(
        "unsupported-shape",
        `Package entry ${JSON.stringify(member.key)} must be a non-empty array whose first element is a string`,
        member.value.start,
      );
    }
    children.set(member.key, {
      key: member.key,
      member,
      val: makeLeaf(doc, member),
    });
  }
  const wrapperComments = wrapperSignature(doc, ast, outer);
  return makeObject(doc, ast, outer, wrapperComments, children, "packages");
}

const TOP_LEVEL_FIELDS = new Set([
  "lockfileVersion",
  "configVersion",
  "workspaces",
  "trustedDependencies",
  "patchedDependencies",
  "overrides",
  "catalog",
  "catalogs",
  "packageExtensions",
  "packages",
]);

function buildRootObject(doc: SourceDoc, ast: JsonObject): ObjectNodeVal {
  const children = new Map<string, ChildEntry>();
  for (const member of ast.members) {
    if (!TOP_LEVEL_FIELDS.has(member.key)) {
      fail(
        "unsupported-shape",
        `Unknown top-level field ${JSON.stringify(member.key)}`,
        member.keyStart,
      );
    }
    switch (member.key) {
      case "lockfileVersion": {
        if (
          member.value.kind !== "number" ||
          !Number.isInteger(member.value.value)
        ) {
          fail(
            "unsupported-shape",
            "\"lockfileVersion\" must be an integer",
            member.value.start,
          );
        }
        if (member.value.value !== 2) {
          fail(
            "unsupported-version",
            `Unsupported lockfileVersion ${String(member.value.value)}; only 2 is supported`,
            member.value.start,
          );
        }
        children.set(member.key, {
          key: member.key,
          member,
          val: makeLeaf(doc, member),
        });
        break;
      }
      case "configVersion": {
        if (
          member.value.kind !== "number" ||
          !Number.isInteger(member.value.value)
        ) {
          fail(
            "unsupported-shape",
            "\"configVersion\" must be an integer",
            member.value.start,
          );
        }
        if (member.value.value !== 0 && member.value.value !== 1) {
          fail(
            "unsupported-version",
            `Unsupported configVersion ${String(member.value.value)}; only 0 or 1 is supported`,
            member.value.start,
          );
        }
        children.set(member.key, {
          key: member.key,
          member,
          val: makeLeaf(doc, member),
        });
        break;
      }
      case "workspaces": {
        const valueObj = requireObjectValue(member, "\"workspaces\"");
        children.set(member.key, {
          key: member.key,
          member,
          val: buildWorkspacesObject(doc, valueObj, member),
        });
        break;
      }
      case "trustedDependencies": {
        validateStringArrayField(member, "trustedDependencies");
        children.set(member.key, {
          key: member.key,
          member,
          val: makeLeaf(doc, member),
        });
        break;
      }
      case "patchedDependencies":
      case "overrides":
      case "catalog": {
        const valueObj = requireObjectValue(member, JSON.stringify(member.key));
        children.set(member.key, {
          key: member.key,
          member,
          val: buildStringMapTopLevel(
            doc,
            valueObj,
            member,
            "strMap",
            JSON.stringify(member.key),
          ),
        });
        break;
      }
      case "catalogs": {
        const valueObj = requireObjectValue(member, "\"catalogs\"");
        children.set(member.key, {
          key: member.key,
          member,
          val: buildCatalogsObject(doc, valueObj, member),
        });
        break;
      }
      case "packageExtensions": {
        const valueObj = requireObjectValue(member, "\"packageExtensions\"");
        const extChildren = new Map<string, ChildEntry>();
        for (const extMember of valueObj.members) {
          extChildren.set(extMember.key, {
            key: extMember.key,
            member: extMember,
            val: makeLeaf(doc, extMember),
          });
        }
        const wrapperComments = wrapperSignature(doc, valueObj, member);
        children.set(member.key, {
          key: member.key,
          member,
          val: makeObject(
            doc,
            valueObj,
            member,
            wrapperComments,
            extChildren,
            "strMap",
          ),
        });
        break;
      }
      case "packages": {
        const valueObj = requireObjectValue(member, "\"packages\"");
        children.set(member.key, {
          key: member.key,
          member,
          val: buildPackagesObject(doc, valueObj, member),
        });
        break;
      }
      default:
        break;
    }
  }
  if (!children.has("lockfileVersion")) {
    fail(
      "unsupported-shape",
      "Missing required top-level field \"lockfileVersion\"",
      ast.start,
    );
  }
  if (!children.has("workspaces")) {
    fail(
      "unsupported-shape",
      "Missing required top-level field \"workspaces\"",
      ast.start,
    );
  }
  if (!children.has("packages")) {
    fail(
      "unsupported-shape",
      "Missing required top-level field \"packages\"",
      ast.start,
    );
  }
  const wrapperComments = wrapperSignature(doc, ast, null);
  return makeObject(doc, ast, null, wrapperComments, children, "root");
}

function issueAt(
  side: InputSide,
  text: string,
  code: InputIssueCode,
  message: string,
  offset: number,
): InputIssue {
  const { line, column } = offsetToLineColumn(text, offset);
  return { side, code, message, offset, line, column };
}

export function buildSide(side: InputSide, text: string): BuildSideResult {
  const parsed = parseJsonc(text);
  if (!parsed.ok) {
    return {
      ok: false,
      issue: issueAt(
        side,
        text,
        parsed.issue.code,
        parsed.issue.message,
        parsed.issue.offset,
      ),
    };
  }
  const source: SourceDoc = {
    side,
    text,
    comments: parsed.comments,
  };
  try {
    const root = buildRootObject(source, parsed.root);
    return {
      ok: true,
      doc: {
        side,
        text,
        comments: parsed.comments,
        rootAst: parsed.root,
        root,
      },
    };
  } catch (error) {
    if (error instanceof SchemaError) {
      return {
        ok: false,
        issue: issueAt(side, text, error.code, error.message, error.offset),
      };
    }
    throw error;
  }
}
