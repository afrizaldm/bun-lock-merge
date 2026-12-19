import type {
  CleanMergeResult,
  ConflictMergeResult,
  InputIssue,
  MergeConflict,
  MergeInput,
  MergeOptions,
  MergeResult,
} from "./index.js";
import { commentsInRange } from "./jsonc.js";
import type { JsonObject, MemberNode } from "./jsonc.js";
import {
  closingMarker,
  detectTargetEol,
  endsWithLineEnding,
  ensureTrailingEol,
  normalizeEol,
  openingMarker,
  renderWholeFileConflict,
  separatorMarker,
} from "./markers.js";
import {
  buildSide,
  nodeFullEqual,
  nodeSemEqual,
  semEqual,
  stringArrayEqual,
  type ChildEntry,
  type LeafNode,
  type ObjectNodeVal,
  type SchemaKind,
  type SideDoc,
  type SourceDoc,
} from "./schema.js";

interface WrapperOverride {
  readonly doc: SourceDoc;
  readonly member: MemberNode | null;
  readonly ast: JsonObject;
}

interface PlanObject {
  readonly kind: "object";
  readonly ast: JsonObject;
  readonly doc: SourceDoc;
  readonly path: readonly string[];
  readonly schema: SchemaKind;
  readonly entries: PlanEntry[];
  readonly wrapperOverride: WrapperOverride | null;
  hasConflict: boolean;
}

interface KeepEntry {
  readonly op: "keep";
  readonly key: string;
  readonly path: readonly string[];
  readonly member: MemberNode;
  readonly inner: PlanObject | null;
}

interface ReplaceEntry {
  readonly op: "replace";
  readonly key: string;
  readonly path: readonly string[];
  readonly member: MemberNode;
  readonly theirsMember: MemberNode;
  readonly theirsDoc: SourceDoc;
}

interface InsertEntry {
  readonly op: "insert";
  readonly key: string;
  readonly path: readonly string[];
  readonly member: null;
  readonly theirsMember: MemberNode;
  readonly theirsDoc: SourceDoc;
}

interface ConflictEntry {
  readonly op: "conflict";
  readonly key: string;
  readonly path: readonly string[];
  readonly member: MemberNode | null;
  readonly conflictKind: "content" | "comment";
  readonly message: string;
  readonly oursMember: MemberNode | null;
  readonly oursDoc: SourceDoc | null;
  readonly theirsMember: MemberNode | null;
  readonly theirsDoc: SourceDoc | null;
  readonly hasOurs: boolean;
  readonly hasTheirs: boolean;
}

type PlanEntry = KeepEntry | ReplaceEntry | InsertEntry | ConflictEntry;

interface DeletionInfo {
  readonly deletedByOurs: boolean;
  readonly deletedByTheirs: boolean;
}

type Decision =
  | { readonly action: "keep"; readonly inner: PlanObject | null }
  | {
      readonly action: "replace";
      readonly theirsMember: MemberNode;
      readonly theirsDoc: SourceDoc;
    }
  | {
      readonly action: "insert";
      readonly theirsMember: MemberNode;
      readonly theirsDoc: SourceDoc;
    }
  | { readonly action: "delete"; readonly deletion: DeletionInfo | null }
  | {
      readonly action: "conflict";
      readonly conflictKind: "content" | "comment";
      readonly message: string;
      readonly slotMember: MemberNode | null;
      readonly hasOurs: boolean;
      readonly hasTheirs: boolean;
      readonly oursMember: MemberNode | null;
      readonly oursDoc: SourceDoc | null;
      readonly theirsMember: MemberNode | null;
      readonly theirsDoc: SourceDoc | null;
    };

interface GuardTrigger {
  readonly path: readonly string[];
  readonly order: number;
  readonly message: string;
}

interface PackageDeletion {
  readonly key: string;
  readonly baseLeaf: LeafNode;
  readonly order: number;
  readonly deletedByOurs: boolean;
  readonly deletedByTheirs: boolean;
}

class MergeContext {
  private orderCounter = 0;
  readonly guardTriggers: GuardTrigger[] = [];
  readonly packageDeletions: PackageDeletion[] = [];

  constructor(
    readonly markerSize: number,
    readonly eol: string,
    readonly base: SideDoc,
    readonly ours: SideDoc,
    readonly theirs: SideDoc,
  ) {}

  nextOrder(): number {
    const value = this.orderCounter;
    this.orderCounter += 1;
    return value;
  }

  addGuardTrigger(
    path: readonly string[],
    order: number,
    message: string,
  ): void {
    this.guardTriggers.push({ path, order, message });
  }
}

function pathLabel(path: readonly string[]): string {
  return path.length === 0 ? "<root>" : path.join(".");
}

function resolveCommentOnly(
  base: readonly string[],
  ours: readonly string[],
  theirs: readonly string[],
): "ours" | "theirs" | "conflict" {
  if (stringArrayEqual(ours, theirs)) return "ours";
  if (stringArrayEqual(base, ours) && !stringArrayEqual(base, theirs)) {
    return "theirs";
  }
  if (stringArrayEqual(base, theirs) && !stringArrayEqual(base, ours)) {
    return "ours";
  }
  return "conflict";
}

function semEqLeaves(a: LeafNode | null, b: LeafNode | null): boolean {
  if (a === null || b === null) return a === b;
  return semEqual(a.sem, b.sem);
}

function commentsEqLeaves(a: LeafNode | null, b: LeafNode | null): boolean {
  if (a === null || b === null) return a === b;
  return stringArrayEqual(a.comments, b.comments);
}

function decideLeaf(
  b: LeafNode | null,
  o: LeafNode | null,
  t: LeafNode | null,
  path: readonly string[],
): Decision {
  const label = pathLabel(path);
  if (semEqLeaves(o, t)) {
    if (o === null && t === null) {
      return {
        action: "delete",
        deletion: { deletedByOurs: true, deletedByTheirs: true },
      };
    }
    if (o !== null && t !== null) {
      if (commentsEqLeaves(o, t)) {
        return { action: "keep", inner: null };
      }
      if (
        b !== null &&
        commentsEqLeaves(b, o) &&
        !commentsEqLeaves(b, t)
      ) {
        return {
          action: "replace",
          theirsMember: t.member,
          theirsDoc: t.doc,
        };
      }
      if (
        b !== null &&
        commentsEqLeaves(b, t) &&
        !commentsEqLeaves(b, o)
      ) {
        return { action: "keep", inner: null };
      }
      return {
        action: "conflict",
        conflictKind: "comment",
        message: `Both sides changed comments on ${label} differently`,
        slotMember: o.member,
        hasOurs: true,
        hasTheirs: true,
        oursMember: o.member,
        oursDoc: o.doc,
        theirsMember: t.member,
        theirsDoc: t.doc,
      };
    }
  } else {
    if (semEqLeaves(b, o)) {
      if (b !== null && o !== null && !commentsEqLeaves(b, o)) {
        return {
          action: "conflict",
          conflictKind: "comment",
          message: `Ours changed comments on ${label} while theirs changed its value`,
          slotMember: o.member,
          hasOurs: true,
          hasTheirs: t !== null,
          oursMember: o.member,
          oursDoc: o.doc,
          theirsMember: t !== null ? t.member : null,
          theirsDoc: t !== null ? t.doc : null,
        };
      }
      if (t !== null) {
        if (o !== null) {
          return {
            action: "replace",
            theirsMember: t.member,
            theirsDoc: t.doc,
          };
        }
        return {
          action: "insert",
          theirsMember: t.member,
          theirsDoc: t.doc,
        };
      }
      return {
        action: "delete",
        deletion: { deletedByOurs: false, deletedByTheirs: true },
      };
    }
    if (semEqLeaves(b, t)) {
      if (b !== null && t !== null && !commentsEqLeaves(b, t)) {
        return {
          action: "conflict",
          conflictKind: "comment",
          message: `Theirs changed comments on ${label} while ours changed its value`,
          slotMember: o !== null ? o.member : null,
          hasOurs: o !== null,
          hasTheirs: true,
          oursMember: o !== null ? o.member : null,
          oursDoc: o !== null ? o.doc : null,
          theirsMember: t.member,
          theirsDoc: t.doc,
        };
      }
      if (o !== null) {
        return { action: "keep", inner: null };
      }
      return {
        action: "delete",
        deletion: { deletedByOurs: true, deletedByTheirs: false },
      };
    }
    return {
      action: "conflict",
      conflictKind: "content",
      message: `Both sides changed ${label} differently`,
      slotMember: o !== null ? o.member : null,
      hasOurs: o !== null,
      hasTheirs: t !== null,
      oursMember: o !== null ? o.member : null,
      oursDoc: o !== null ? o.doc : null,
      theirsMember: t !== null ? t.member : null,
      theirsDoc: t !== null ? t.doc : null,
    };
  }
  return {
    action: "delete",
    deletion: { deletedByOurs: false, deletedByTheirs: false },
  };
}

function createPlanObject(
  o: ObjectNodeVal,
  path: readonly string[],
  wrapperOverride: WrapperOverride | null,
): PlanObject {
  return {
    kind: "object",
    ast: o.ast,
    doc: o.doc,
    path,
    schema: o.schema,
    entries: [],
    wrapperOverride,
    hasConflict: false,
  };
}

function decideStructured(
  ctx: MergeContext,
  b: ObjectNodeVal | null,
  o: ObjectNodeVal | null,
  t: ObjectNodeVal | null,
  path: readonly string[],
): Decision {
  const label = pathLabel(path);
  if (b !== null && o !== null && t !== null) {
    const wrapper = resolveCommentOnly(
      b.wrapperComments,
      o.wrapperComments,
      t.wrapperComments,
    );
    if (wrapper === "conflict") {
      return {
        action: "conflict",
        conflictKind: "comment",
        message: `Both sides changed comments around container ${label} differently`,
        slotMember: o.member,
        hasOurs: true,
        hasTheirs: true,
        oursMember: o.member,
        oursDoc: o.doc,
        theirsMember: t.member,
        theirsDoc: t.doc,
      };
    }
    const override =
      wrapper === "theirs" &&
      !stringArrayEqual(o.wrapperComments, t.wrapperComments) &&
      t.member !== null
        ? { doc: t.doc, member: t.member, ast: t.ast }
        : null;
    const plan = createPlanObject(o, path, override);
    mergeChildren(ctx, plan, b.children, o.children, t.children);
    return { action: "keep", inner: plan };
  }
  if (b === null && o !== null && t !== null) {
    if (!stringArrayEqual(o.wrapperComments, t.wrapperComments)) {
      return {
        action: "conflict",
        conflictKind: "comment",
        message: `Both sides added container ${label} with different wrapper comments`,
        slotMember: o.member,
        hasOurs: true,
        hasTheirs: true,
        oursMember: o.member,
        oursDoc: o.doc,
        theirsMember: t.member,
        theirsDoc: t.doc,
      };
    }
    const plan = createPlanObject(o, path, null);
    mergeChildren(ctx, plan, null, o.children, t.children);
    return { action: "keep", inner: plan };
  }
  if (b === null && o !== null && t === null) {
    const plan = createPlanObject(o, path, null);
    mergeChildren(ctx, plan, null, o.children, null);
    return { action: "keep", inner: plan };
  }
  if (b === null && o === null && t !== null) {
    if (t.member === null) {
      return {
        action: "conflict",
        conflictKind: "content",
        message: `Cannot insert root object ${label}`,
        slotMember: null,
        hasOurs: false,
        hasTheirs: true,
        oursMember: null,
        oursDoc: null,
        theirsMember: null,
        theirsDoc: null,
      };
    }
    return {
      action: "insert",
      theirsMember: t.member,
      theirsDoc: t.doc,
    };
  }
  if (b !== null && o !== null && t === null) {
    if (nodeFullEqual(o, b)) {
      return {
        action: "delete",
        deletion: { deletedByOurs: false, deletedByTheirs: true },
      };
    }
    const commentOnly = nodeSemEqual(o, b);
    if (o.member === null) {
      return {
        action: "delete",
        deletion: { deletedByOurs: false, deletedByTheirs: true },
      };
    }
    return {
      action: "conflict",
      conflictKind: commentOnly ? "comment" : "content",
      message: commentOnly
        ? `Theirs deleted ${label} while ours changed only its comments`
        : `Theirs deleted ${label} while ours changed it`,
      slotMember: o.member,
      hasOurs: true,
      hasTheirs: false,
      oursMember: o.member,
      oursDoc: o.doc,
      theirsMember: null,
      theirsDoc: null,
    };
  }
  if (b !== null && o === null && t !== null) {
    if (nodeFullEqual(t, b)) {
      return {
        action: "delete",
        deletion: { deletedByOurs: true, deletedByTheirs: false },
      };
    }
    if (t.member === null) {
      return {
        action: "delete",
        deletion: { deletedByOurs: true, deletedByTheirs: false },
      };
    }
    const commentOnly = nodeSemEqual(t, b);
    return {
      action: "conflict",
      conflictKind: commentOnly ? "comment" : "content",
      message: commentOnly
        ? `Ours deleted ${label} while theirs changed only its comments`
        : `Ours deleted ${label} while theirs changed it`,
      slotMember: null,
      hasOurs: false,
      hasTheirs: true,
      oursMember: null,
      oursDoc: null,
      theirsMember: t.member,
      theirsDoc: t.doc,
    };
  }
  if (b !== null && o === null && t === null) {
    return {
      action: "delete",
      deletion: { deletedByOurs: true, deletedByTheirs: true },
    };
  }
  return {
    action: "delete",
    deletion: { deletedByOurs: false, deletedByTheirs: false },
  };
}

function decideChild(
  ctx: MergeContext,
  b: ChildEntry | null,
  o: ChildEntry | null,
  t: ChildEntry | null,
  path: readonly string[],
): Decision {
  const bVal = b !== null ? b.val : null;
  const oVal = o !== null ? o.val : null;
  const tVal = t !== null ? t.val : null;
  if (
    (bVal !== null && bVal.kind === "leaf") ||
    (oVal !== null && oVal.kind === "leaf") ||
    (tVal !== null && tVal.kind === "leaf")
  ) {
    return decideLeaf(
      bVal !== null && bVal.kind === "leaf" ? bVal : null,
      oVal !== null && oVal.kind === "leaf" ? oVal : null,
      tVal !== null && tVal.kind === "leaf" ? tVal : null,
      path,
    );
  }
  return decideStructured(
    ctx,
    bVal !== null && bVal.kind === "object" ? bVal : null,
    oVal !== null && oVal.kind === "object" ? oVal : null,
    tVal !== null && tVal.kind === "object" ? tVal : null,
    path,
  );
}

function applyOursDecision(
  ctx: MergeContext,
  plan: PlanObject,
  key: string,
  keyPath: readonly string[],
  order: number,
  decision: Decision,
  o: ChildEntry,
  b: ChildEntry | null,
): void {
  switch (decision.action) {
    case "keep":
      plan.entries.push({
        op: "keep",
        key,
        path: keyPath,
        member: o.member,
        inner: decision.inner,
      });
      break;
    case "replace":
      plan.entries.push({
        op: "replace",
        key,
        path: keyPath,
        member: o.member,
        theirsMember: decision.theirsMember,
        theirsDoc: decision.theirsDoc,
      });
      break;
    case "insert":
      plan.entries.push({
        op: "insert",
        key,
        path: keyPath,
        member: null,
        theirsMember: decision.theirsMember,
        theirsDoc: decision.theirsDoc,
      });
      break;
    case "delete":
      recordPackageDeletion(ctx, plan, key, order, decision.deletion, b);
      break;
    case "conflict":
      plan.entries.push({
        op: "conflict",
        key,
        path: keyPath,
        member: decision.slotMember,
        conflictKind: decision.conflictKind,
        message: decision.message,
        oursMember: decision.oursMember,
        oursDoc: decision.oursDoc,
        theirsMember: decision.theirsMember,
        theirsDoc: decision.theirsDoc,
        hasOurs: decision.hasOurs,
        hasTheirs: decision.hasTheirs,
      });
      plan.hasConflict = true;
      break;
  }
}

function applyTheirsOnlyDecision(
  ctx: MergeContext,
  plan: PlanObject,
  key: string,
  keyPath: readonly string[],
  order: number,
  decision: Decision,
  b: ChildEntry | null,
): PlanEntry | null {
  switch (decision.action) {
    case "insert":
      return {
        op: "insert",
        key,
        path: keyPath,
        member: null,
        theirsMember: decision.theirsMember,
        theirsDoc: decision.theirsDoc,
      };
    case "conflict":
      plan.hasConflict = true;
      return {
        op: "conflict",
        key,
        path: keyPath,
        member: null,
        conflictKind: decision.conflictKind,
        message: decision.message,
        oursMember: decision.oursMember,
        oursDoc: decision.oursDoc,
        theirsMember: decision.theirsMember,
        theirsDoc: decision.theirsDoc,
        hasOurs: decision.hasOurs,
        hasTheirs: decision.hasTheirs,
      };
    case "delete":
      recordPackageDeletion(ctx, plan, key, order, decision.deletion, b);
      return null;
    case "keep":
    case "replace":
      return null;
  }
}

function recordPackageDeletion(
  ctx: MergeContext,
  plan: PlanObject,
  key: string,
  order: number,
  deletion: DeletionInfo | null,
  b: ChildEntry | null,
): void {
  if (plan.schema !== "packages" || b === null || b.val.kind !== "leaf") {
    return;
  }
  ctx.packageDeletions.push({
    key,
    baseLeaf: b.val,
    order,
    deletedByOurs: deletion !== null ? deletion.deletedByOurs : false,
    deletedByTheirs: deletion !== null ? deletion.deletedByTheirs : false,
  });
}

function mergeChildren(
  ctx: MergeContext,
  plan: PlanObject,
  baseMap: ReadonlyMap<string, ChildEntry> | null,
  oursMap: ReadonlyMap<string, ChildEntry>,
  theirsMap: ReadonlyMap<string, ChildEntry> | null,
): void {
  const oursKeys = [...oursMap.keys()];
  const theirsKeys = theirsMap !== null ? [...theirsMap.keys()] : [];
  const baseKeys = baseMap !== null ? [...baseMap.keys()] : [];
  const oursKeySet = new Set(oursKeys);
  const theirsKeySet = new Set(theirsKeys);

  for (const key of oursKeys) {
    const b = baseMap !== null ? (baseMap.get(key) ?? null) : null;
    const o = oursMap.get(key)!;
    const t = theirsMap !== null ? (theirsMap.get(key) ?? null) : null;
    const keyPath = [...plan.path, key];
    const order = ctx.nextOrder();
    let decision = decideChild(ctx, b, o, t, keyPath);

    if (plan.schema === "workspaces") {
      if (b === null && o !== null && t !== null) {
        const failed =
          decision.action === "conflict" ||
          (decision.action === "keep" &&
            decision.inner !== null &&
            decision.inner.hasConflict);
        if (failed) {
          ctx.addGuardTrigger(
            keyPath,
            order,
            `Workspace membership guard: add/add for ${pathLabel(keyPath)} does not merge cleanly`,
          );
          decision = { action: "delete", deletion: null };
        }
      } else if (b !== null && o !== null && t === null) {
        if (decision.action === "conflict") {
          ctx.addGuardTrigger(
            keyPath,
            order,
            `Workspace membership guard: delete-vs-edit for ${pathLabel(keyPath)}`,
          );
          decision = { action: "delete", deletion: null };
        }
      }
    }

    applyOursDecision(ctx, plan, key, keyPath, order, decision, o, b);
  }

  const pending: Array<{ key: string; entry: PlanEntry }> = [];
  for (const key of theirsKeys) {
    if (oursKeySet.has(key)) continue;
    const b = baseMap !== null ? (baseMap.get(key) ?? null) : null;
    const t = theirsMap !== null ? theirsMap.get(key) : undefined;
    if (t === undefined) continue;
    const keyPath = [...plan.path, key];
    const order = ctx.nextOrder();
    let decision = decideChild(ctx, b, null, t, keyPath);

    if (plan.schema === "workspaces" && b !== null) {
      if (decision.action === "conflict") {
        ctx.addGuardTrigger(
          keyPath,
          order,
          `Workspace membership guard: delete-vs-edit for ${pathLabel(keyPath)}`,
        );
        decision = { action: "delete", deletion: null };
      }
    }

    const entry = applyTheirsOnlyDecision(
      ctx,
      plan,
      key,
      keyPath,
      order,
      decision,
      b,
    );
    if (entry !== null) {
      pending.push({ key, entry });
    }
  }

  if (plan.schema === "packages") {
    for (const key of baseKeys) {
      if (oursKeySet.has(key) || theirsKeySet.has(key)) continue;
      const b = baseMap !== null ? (baseMap.get(key) ?? null) : null;
      const order = ctx.nextOrder();
      ctx.packageDeletions.push({
        key,
        baseLeaf:
          b !== null && b.val.kind === "leaf"
            ? b.val
            : ({
                kind: "leaf",
                member: b!.member,
                doc: plan.doc,
                sem: null,
                comments: [],
              } satisfies LeafNode),
        order,
        deletedByOurs: true,
        deletedByTheirs: true,
      });
    }
  }

  if (pending.length > 0) {
    const oursSurvivorKeys = new Set(plan.entries.map((entry) => entry.key));
    const theirsIndexByKey = new Map<string, number>();
    for (let i = 0; i < theirsKeys.length; i += 1) {
      theirsIndexByKey.set(theirsKeys[i]!, i);
    }
    const nextSurvivor: Array<string | null> = new Array(
      theirsKeys.length + 1,
    ).fill(null);
    let next: string | null = null;
    for (let i = theirsKeys.length - 1; i >= 0; i -= 1) {
      const key = theirsKeys[i]!;
      if (oursSurvivorKeys.has(key)) next = key;
      nextSurvivor[i] = next;
    }
    const anchorBuckets = new Map<string, PlanEntry[]>();
    const appendEntries: PlanEntry[] = [];
    for (const item of pending) {
      const theirsIndex = theirsIndexByKey.get(item.key);
      const anchorKey =
        theirsIndex !== undefined && theirsIndex + 1 < nextSurvivor.length
          ? nextSurvivor[theirsIndex + 1]!
          : null;
      if (anchorKey !== null && oursSurvivorKeys.has(anchorKey)) {
        const bucket = anchorBuckets.get(anchorKey);
        if (bucket !== undefined) {
          bucket.push(item.entry);
        } else {
          anchorBuckets.set(anchorKey, [item.entry]);
        }
      } else {
        appendEntries.push(item.entry);
      }
    }
    const newEntries: PlanEntry[] = [];
    for (const entry of plan.entries) {
      const bucket = anchorBuckets.get(entry.key);
      if (bucket !== undefined) {
        newEntries.push(...bucket);
        anchorBuckets.delete(entry.key);
      }
      newEntries.push(entry);
    }
    for (const bucket of anchorBuckets.values()) {
      newEntries.push(...bucket);
    }
    newEntries.push(...appendEntries);
    plan.entries.splice(0, plan.entries.length, ...newEntries);
  }

  let hasConflict = false;
  for (const entry of plan.entries) {
    if (entry.op === "conflict") {
      hasConflict = true;
      break;
    }
    if (entry.op === "keep" && entry.inner !== null && entry.inner.hasConflict) {
      hasConflict = true;
      break;
    }
  }
  plan.hasConflict = hasConflict;
}

function packageNameFromTupleString(value: string): string {
  const paren = value.indexOf("(");
  const core = paren >= 0 ? value.slice(0, paren) : value;
  const searchFrom = core.startsWith("@") ? 1 : 0;
  const idx = core.indexOf("@", searchFrom);
  if (idx <= 0) return core;
  return core.slice(0, idx);
}

interface Ref {
  readonly owner: string;
  readonly name: string;
  readonly spec: string;
}

function addRef(refs: Ref[], owner: string, name: string, spec: string): void {
  refs.push({ owner, name, spec });
  if (spec.startsWith("npm:")) {
    const alias = packageNameFromTupleString(spec.slice(4));
    if (alias.length > 0) {
      refs.push({ owner, name: alias, spec });
    }
  }
}

function refsForDoc(doc: SideDoc): Ref[] {
  const refs: Ref[] = [];
  const workspacesEntry = doc.root.children.get("workspaces");
  if (
    workspacesEntry !== undefined &&
    workspacesEntry.val.kind === "object"
  ) {
    for (const [wsPath, wsChild] of workspacesEntry.val.children) {
      if (wsChild.val.kind !== "object") continue;
      for (const groupName of [
        "dependencies",
        "devDependencies",
        "optionalDependencies",
        "peerDependencies",
      ]) {
        const group = wsChild.val.children.get(groupName);
        if (group === undefined || group.val.kind !== "object") continue;
        for (const [depName, depChild] of group.val.children) {
          if (
            depChild.val.kind === "leaf" &&
            typeof depChild.val.sem === "string"
          ) {
            addRef(refs, wsPath, depName, depChild.val.sem);
          }
        }
      }
    }
  }
  const packagesEntry = doc.root.children.get("packages");
  if (packagesEntry !== undefined && packagesEntry.val.kind === "object") {
    for (const [pkgKey, pkgChild] of packagesEntry.val.children) {
      if (pkgChild.val.kind !== "leaf") continue;
      const tuple = pkgChild.member.value;
      if (tuple.kind !== "array") continue;
      let metadata: JsonObject | null = null;
      for (let i = 1; i < tuple.elements.length; i += 1) {
        const element = tuple.elements[i]!;
        if (element.kind === "object") {
          metadata = element;
          break;
        }
      }
      if (metadata === null) continue;
      for (const metaMember of metadata.members) {
        if (
          metaMember.key !== "dependencies" &&
          metaMember.key !== "optionalDependencies" &&
          metaMember.key !== "peerDependencies"
        ) {
          continue;
        }
        if (metaMember.value.kind !== "object") continue;
        for (const depMember of metaMember.value.members) {
          if (depMember.value.kind === "string") {
            addRef(
              refs,
              pkgKey,
              depMember.key,
              depMember.value.value,
            );
          }
        }
      }
    }
  }
  return refs;
}

function refKey(ref: Ref): string {
  return `${ref.owner}\u0000${ref.name}\u0000${ref.spec}`;
}

function baseTupleName(leaf: LeafNode): string | null {
  const value = leaf.member.value;
  if (value.kind !== "array") return null;
  const first = value.elements[0];
  if (first === undefined || first.kind !== "string") return null;
  return packageNameFromTupleString(first.value);
}

function evaluateReferenceGuard(ctx: MergeContext): void {
  if (ctx.packageDeletions.length === 0) return;
  const baseRefs = refsForDoc(ctx.base);
  const baseKeys = new Set(baseRefs.map(refKey));
  const newOurs = refsForDoc(ctx.ours).filter(
    (ref) => !baseKeys.has(refKey(ref)),
  );
  const newTheirs = refsForDoc(ctx.theirs).filter(
    (ref) => !baseKeys.has(refKey(ref)),
  );
  for (const deletion of ctx.packageDeletions) {
    const name = baseTupleName(deletion.baseLeaf);
    if (name === null) continue;
    let triggering = false;
    if (
      deletion.deletedByOurs &&
      newTheirs.some((ref) => ref.name === name)
    ) {
      triggering = true;
    }
    if (
      deletion.deletedByTheirs &&
      newOurs.some((ref) => ref.name === name)
    ) {
      triggering = true;
    }
    if (triggering) {
      ctx.addGuardTrigger(
        ["packages", deletion.key],
        deletion.order,
        `Clean deletion vs new reference guard: package ${deletion.key} (${name}) is deleted while the other side adds a new reference`,
      );
    }
  }
}

function wholeFileConflictResult(
  kind: "ambiguous" | "comment",
  path: readonly string[],
  message: string,
  ours: string,
  theirs: string,
  markerSize: number,
  eol: string,
  issues: readonly InputIssue[],
): ConflictMergeResult {
  const text = renderWholeFileConflict(ours, theirs, markerSize, eol);
  const conflicts = [
    {
      kind,
      path,
      message,
      ours: true,
      theirs: true,
      start: 0,
      end: text.length,
    },
  ] as unknown as readonly [MergeConflict, ...MergeConflict[]];
  return {
    status: "conflict",
    text,
    conflicts,
    issues,
  };
}

function cleanResult(text: string): CleanMergeResult {
  return {
    status: "clean",
    text,
    conflicts: [],
    issues: [],
  };
}

function memberPostWithoutComma(member: MemberNode, text: string): string {
  if (member.commaOffset !== null) {
    return (
      text.slice(member.value.end, member.commaOffset) +
      text.slice(member.commaOffset + 1, member.rawEnd)
    );
  }
  return text.slice(member.value.end, member.rawEnd);
}

function memberEndsWithLineComment(
  member: MemberNode,
  doc: SourceDoc,
): boolean {
  const inMember = commentsInRange(
    doc.comments,
    member.snippetStart,
    member.rawEnd,
  );
  const last = inMember.length > 0 ? inMember[inMember.length - 1]! : null;
  if (last === null || last.block || last.end < member.value.end) {
    return false;
  }
  return /^[ \t]*$/.test(doc.text.slice(last.end, member.rawEnd));
}

function renderMemberSnippet(
  member: MemberNode,
  doc: SourceDoc,
  comma: boolean,
  eol: string,
): string {
  const head = doc.text.slice(member.snippetStart, member.value.end);
  const post = memberPostWithoutComma(member, doc.text);
  return normalizeEol(head + (comma ? "," : "") + post, eol);
}

class Emitter {
  private out = "";
  private readonly conflicts: MergeConflict[] = [];

  constructor(
    private readonly markerSize: number,
    private readonly eol: string,
  ) {}

  append(text: string): void {
    this.out += text;
  }

  text(): string {
    return this.out;
  }

  conflictList(): MergeConflict[] {
    return this.conflicts;
  }

  emitConflictBlock(
    kind: "content" | "comment",
    path: readonly string[],
    message: string,
    oursAlternative: string | null,
    theirsAlternative: string | null,
    hasOurs: boolean,
    hasTheirs: boolean,
  ): void {
    if (!endsWithLineEnding(this.out)) {
      this.out += this.eol;
    }
    const start = this.out.length;
    this.out += openingMarker(this.markerSize) + this.eol;
    if (oursAlternative !== null) {
      this.out += ensureTrailingEol(oursAlternative, this.eol);
    }
    this.out += separatorMarker(this.markerSize) + this.eol;
    if (theirsAlternative !== null) {
      this.out += ensureTrailingEol(theirsAlternative, this.eol);
    }
    this.out += closingMarker(this.markerSize) + this.eol;
    const end = this.out.length;
    this.conflicts.push({
      kind,
      path,
      message,
      ours: hasOurs,
      theirs: hasTheirs,
      start,
      end,
    });
  }
}

function stripOneLeadingEol(text: string): string {
  if (text.startsWith("\r\n")) return text.slice(2);
  if (text.startsWith("\n") || text.startsWith("\r")) return text.slice(1);
  return text;
}

function stripLeadingEolOnly(text: string): string {
  if (text.startsWith("\r\n")) return text.slice(2);
  if (text.startsWith("\n") || text.startsWith("\r")) return text.slice(1);
  return text;
}

function emitObjectPrefixSuffix(
  plan: PlanObject,
  emitter: Emitter,
  eol: string,
): { prefix: string; suffix: string } {
  const ast = plan.ast;
  const text = plan.doc.text;
  if (plan.wrapperOverride === null) {
    if (ast.members.length === 0) {
      const interior = text.slice(ast.openBrace + 1, ast.closeBrace);
      if (interior.trim().length === 0) {
        return { prefix: eol, suffix: eol };
      }
      return {
        prefix: normalizeEol(interior, eol),
        suffix: eol,
      };
    }
    return {
      prefix: text.slice(ast.openBrace + 1, ast.members[0]!.snippetStart),
      suffix: text.slice(
        ast.members[ast.members.length - 1]!.rawEnd,
        ast.closeBrace,
      ),
    };
  }
  const override = plan.wrapperOverride;
  const oast = override.ast;
  const otext = override.doc.text;
  if (oast.members.length === 0) {
    return {
      prefix: normalizeEol(
        otext.slice(oast.openBrace + 1, oast.closeBrace),
        eol,
      ),
      suffix: "",
    };
  }
  const theirsPrefix = normalizeEol(
    otext.slice(oast.openBrace + 1, oast.members[0]!.snippetStart),
    eol,
  );
  let theirsSuffix = normalizeEol(
    otext.slice(oast.members[oast.members.length - 1]!.rawEnd, oast.closeBrace),
    eol,
  );
  // Preserve a clean closing when the merged container has children but the
  // selected wrapper came from a side with a different member count.
  if (theirsSuffix.length === 0 && ast.members.length > 0) {
    theirsSuffix = eol;
  }
  return { prefix: theirsPrefix, suffix: theirsSuffix };
}

function emitPlanObject(
  emitter: Emitter,
  plan: PlanObject,
  ctx: MergeContext,
): void {
  const eol = ctx.eol;
  const ast = plan.ast;
  const text = plan.doc.text;
  const entries = plan.entries;
  const memberIndex = new Map<MemberNode, number>();
  for (let i = 0; i < ast.members.length; i += 1) {
    memberIndex.set(ast.members[i]!, i);
  }

  if (entries.length === 0) {
    if (plan.wrapperOverride === null) {
      if (ast.members.length === 0) {
        emitter.append(text.slice(ast.start, ast.end));
      } else {
        const { prefix, suffix } = emitObjectPrefixSuffix(plan, emitter, eol);
        emitter.append(
          "{" + normalizeEol(prefix + suffix, eol) + "}",
        );
      }
      return;
    }
    const override = plan.wrapperOverride;
    const oast = override.ast;
    const otext = override.doc.text;
    let interior: string;
    if (oast.members.length === 0) {
      interior = normalizeEol(
        otext.slice(oast.openBrace + 1, oast.closeBrace),
        eol,
      );
    } else {
      const { prefix, suffix } = emitObjectPrefixSuffix(plan, emitter, eol);
      interior = prefix + suffix;
    }
    emitter.append("{" + interior + "}");
    return;
  }

  let { prefix, suffix } = emitObjectPrefixSuffix(plan, emitter, eol);
  if (ast.members.length === 0 && !endsWithLineEnding(prefix)) {
    prefix += eol;
  }

  emitter.append("{");

  let previousEndedWithEol = false;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    const last = i === entries.length - 1;
    const member = entry.member;
    let separator: string;
    if (i === 0) {
      separator = prefix;
    } else if (member !== null) {
      const idx = memberIndex.get(member);
      if (idx === undefined || idx === 0) {
        separator = eol;
      } else {
        const prev = ast.members[idx - 1]!;
        separator = text.slice(prev.rawEnd, member.snippetStart);
      }
    } else {
      separator = eol;
    }
    if (previousEndedWithEol) {
      separator = stripLeadingEolOnly(separator);
    }
    if (entry.op === "conflict") {
      if (separator.length > 0) {
        emitter.append(separator);
      }
      const oursAlt =
        entry.hasOurs &&
        entry.oursMember !== null &&
        entry.oursDoc !== null
          ? renderMemberSnippet(entry.oursMember, entry.oursDoc, !last, eol)
          : null;
      const theirsAlt =
        entry.hasTheirs &&
        entry.theirsMember !== null &&
        entry.theirsDoc !== null
          ? renderMemberSnippet(entry.theirsMember, entry.theirsDoc, !last, eol)
          : null;
      emitter.emitConflictBlock(
        entry.conflictKind,
        entry.path,
        entry.message,
        oursAlt,
        theirsAlt,
        entry.hasOurs,
        entry.hasTheirs,
      );
      previousEndedWithEol = true;
      continue;
    }
    if (separator.length > 0) {
      emitter.append(separator);
    }
    let endedWithLineComment = false;
    if (entry.op === "keep") {
      if (entry.inner !== null) {
        const inner = entry.inner;
        const m = entry.member;
        const keepComma = m.commaOffset !== null || !last;
        const override = inner.wrapperOverride;
        if (override === null) {
          const pre = text.slice(m.snippetStart, m.value.start);
          const post = memberPostWithoutComma(m, text);
          emitter.append(pre);
          emitPlanObject(emitter, inner, ctx);
          emitter.append((keepComma ? "," : "") + post);
          endedWithLineComment = memberEndsWithLineComment(m, plan.doc);
        } else {
          let pre = text.slice(m.snippetStart, m.value.start);
          let post = memberPostWithoutComma(m, text);
          endedWithLineComment = memberEndsWithLineComment(m, plan.doc);
          if (override.member !== null) {
            const tm = override.member;
            const otext = override.doc.text;
            pre =
              normalizeEol(otext.slice(tm.snippetStart, tm.keyStart), eol) +
              text.slice(m.keyStart, m.value.start);
            post = normalizeEol(memberPostWithoutComma(tm, otext), eol);
            endedWithLineComment = memberEndsWithLineComment(tm, override.doc);
          }
          emitter.append(pre);
          emitPlanObject(emitter, inner, ctx);
          emitter.append((keepComma ? "," : "") + post);
        }
      } else {
        const m = entry.member;
        if (m.commaOffset !== null || last) {
          emitter.append(text.slice(m.snippetStart, m.rawEnd));
        } else {
          emitter.append(renderMemberSnippet(m, plan.doc, true, eol));
        }
        endedWithLineComment = memberEndsWithLineComment(m, plan.doc);
      }
    } else if (entry.op === "replace") {
      emitter.append(
        renderMemberSnippet(
          entry.theirsMember,
          entry.theirsDoc,
          !last,
          eol,
        ),
      );
      endedWithLineComment = memberEndsWithLineComment(
        entry.theirsMember,
        entry.theirsDoc,
      );
    } else if (entry.op === "insert") {
      emitter.append(
        renderMemberSnippet(
          entry.theirsMember,
          entry.theirsDoc,
          !last,
          eol,
        ),
      );
      endedWithLineComment = memberEndsWithLineComment(
        entry.theirsMember,
        entry.theirsDoc,
      );
    }
    if (endedWithLineComment) {
      emitter.append(eol);
    }
    previousEndedWithEol = endedWithLineComment;
  }

  if (previousEndedWithEol) {
    suffix = stripOneLeadingEol(suffix);
  }
  emitter.append(suffix);
  emitter.append("}");
}

export function runMerge(
  input: MergeInput,
  options?: MergeOptions,
): MergeResult {
  if (
    input === null ||
    typeof input !== "object" ||
    typeof input.base !== "string" ||
    typeof input.ours !== "string" ||
    typeof input.theirs !== "string"
  ) {
    throw new TypeError(
      "mergeLockfile expects an object with string base, ours, and theirs",
    );
  }
  if (options !== undefined && options !== null) {
    if (typeof options !== "object" || Array.isArray(options)) {
      throw new TypeError("mergeLockfile options must be an object");
    }
    for (const key of Object.keys(options)) {
      if (key !== "markerSize") {
        throw new TypeError(`Unknown merge option ${JSON.stringify(key)}`);
      }
    }
  }
  const markerSize =
    options !== undefined && options !== null && options.markerSize !== undefined
      ? options.markerSize
      : 7;
  if (
    typeof markerSize !== "number" ||
    !Number.isInteger(markerSize) ||
    markerSize < 7 ||
    markerSize > 64
  ) {
    throw new RangeError("markerSize must be an integer in 7..64");
  }

  const baseBuilt = buildSide("base", input.base);
  const oursBuilt = buildSide("ours", input.ours);
  const theirsBuilt = buildSide("theirs", input.theirs);
  const eol = detectTargetEol(input.ours);

  if (!baseBuilt.ok || !oursBuilt.ok || !theirsBuilt.ok) {
    const issues: InputIssue[] = [];
    if (!baseBuilt.ok) issues.push(baseBuilt.issue);
    if (!oursBuilt.ok) issues.push(oursBuilt.issue);
    if (!theirsBuilt.ok) issues.push(theirsBuilt.issue);
    const text = renderWholeFileConflict(
      input.ours,
      input.theirs,
      markerSize,
      eol,
    );
    const conflicts = [
      {
        kind: "invalid-input",
        path: [],
        message: "Input is not a supported bun.lock JSONC document",
        ours: true,
        theirs: true,
        start: 0,
        end: text.length,
      },
    ] as unknown as readonly [MergeConflict, ...MergeConflict[]];
    return {
      status: "conflict",
      text,
      conflicts,
      issues,
    };
  }

  if (input.ours === input.base && input.theirs === input.base) {
    return cleanResult(input.ours);
  }
  if (input.theirs === input.base) {
    return cleanResult(input.ours);
  }
  if (input.ours === input.base) {
    return cleanResult(input.theirs);
  }

  const baseDoc = baseBuilt.doc;
  const oursDoc = oursBuilt.doc;
  const theirsDoc = theirsBuilt.doc;

  const rootWrapper = resolveCommentOnly(
    baseDoc.root.wrapperComments,
    oursDoc.root.wrapperComments,
    theirsDoc.root.wrapperComments,
  );
  if (rootWrapper === "conflict") {
    return wholeFileConflictResult(
      "comment",
      [],
      "Both sides changed comments around the root object differently",
      input.ours,
      input.theirs,
      markerSize,
      eol,
      [],
    );
  }

  const ctx = new MergeContext(markerSize, eol, baseDoc, oursDoc, theirsDoc);
  const rootOverride =
    rootWrapper === "theirs" &&
    !stringArrayEqual(
      oursDoc.root.wrapperComments,
      theirsDoc.root.wrapperComments,
    )
      ? { doc: theirsDoc, member: null, ast: theirsDoc.root.ast }
      : null;
  const rootPlan = createPlanObject(oursDoc.root, [], rootOverride);
  mergeChildren(
    ctx,
    rootPlan,
    baseDoc.root.children,
    oursDoc.root.children,
    theirsDoc.root.children,
  );

  evaluateReferenceGuard(ctx);

  if (ctx.guardTriggers.length > 0) {
    let first = ctx.guardTriggers[0]!;
    for (const trigger of ctx.guardTriggers) {
      if (trigger.order < first.order) {
        first = trigger;
      }
    }
    return wholeFileConflictResult(
      "ambiguous",
      first.path,
      first.message,
      input.ours,
      input.theirs,
      markerSize,
      eol,
      [],
    );
  }

  const emitter = new Emitter(markerSize, eol);
  if (rootOverride !== null) {
    const rootDoc = rootOverride.doc;
    emitter.append(
      normalizeEol(rootDoc.text.slice(0, rootDoc.rootAst.start), eol),
    );
  } else {
    emitter.append(oursDoc.text.slice(0, oursDoc.rootAst.start));
  }
  emitPlanObject(emitter, rootPlan, ctx);
  if (rootOverride !== null) {
    const rootDoc = rootOverride.doc;
    emitter.append(normalizeEol(rootDoc.text.slice(rootDoc.rootAst.end), eol));
  } else {
    emitter.append(oursDoc.text.slice(oursDoc.rootAst.end));
  }
  const conflicts = emitter.conflictList();
  if (conflicts.length === 0) {
    return cleanResult(emitter.text());
  }
  return {
    status: "conflict",
    text: emitter.text(),
    conflicts: conflicts as unknown as readonly [
      MergeConflict,
      ...MergeConflict[],
    ],
    issues: [],
  };
}
