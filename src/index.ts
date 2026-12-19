import { runMerge } from "./merge.js";

/** The published `bun-lock-merge` package version. */
export const VERSION = "0.1.1";

/**
 * The three `bun.lock` JSONC texts to merge.
 *
 * Missing or non-string fields, or a non-object input, cause `mergeLockfile` to
 * throw `TypeError`. Malformed lockfile text does not throw; it produces a
 * conflict result with `kind: "invalid-input"`.
 */
export interface MergeInput {
  /** Common ancestor lockfile text (`%O` in the Git driver). */
  readonly base: string;
  /**
   * Current side lockfile text (`%A` in the Git driver). Clean results are built
   * from this text, and its first line ending selects the target line ending.
   */
  readonly ours: string;
  /** Other side lockfile text (`%B` in the Git driver). Treated as read-only. */
  readonly theirs: string;
}

/**
 * Options for `mergeLockfile`.
 *
 * Only `markerSize` is accepted; unknown keys throw `TypeError`. `undefined` and
 * `null` select the defaults, while other non-object values throw `TypeError`.
 */
export interface MergeOptions {
  /**
   * Marker character count, an integer from 7 to 64. Defaults to 7.
   * Any other value throws `RangeError`.
   */
  readonly markerSize?: number;
}

/**
 * Identifies which input side an {@link InputIssue} describes:
 * `base` (common ancestor), `ours` (current side), or `theirs` (other side).
 */
export type InputSide = "base" | "ours" | "theirs";

/**
 * Machine-readable category of an {@link InputIssue}:
 *
 * - `lexical`: invalid JSONC token or character, such as a BOM, unterminated
 *   comment or string, invalid escape, or non-finite number.
 * - `syntax`: JSONC grammar error such as trailing content, a missing colon or
 *   separator, or an unexpected comma.
 * - `duplicate-key`: the same object key appears more than once at any depth.
 * - `unsupported-version`: `lockfileVersion` is not `2`, or `configVersion` is
 *   not `0` or `1`.
 * - `unsupported-shape`: the document is not the supported `bun.lock` shape.
 */
export type InputIssueCode =
  | "lexical"
  | "syntax"
  | "duplicate-key"
  | "unsupported-version"
  | "unsupported-shape";

/** First validation failure found on one side of the merge. */
export interface InputIssue {
  /** Which input side failed validation. */
  readonly side: InputSide;
  /** Machine-readable category of the failure. */
  readonly code: InputIssueCode;
  /** Human-readable description of the failure. */
  readonly message: string;
  /** UTF-16 code unit offset in the offending input. */
  readonly offset: number;
  /** 1-based line number in the offending input; CRLF counts as one line break. */
  readonly line: number;
  /** 1-based UTF-16 column in the offending input. */
  readonly column: number;
}

/**
 * Category of a {@link MergeConflict}:
 *
 * - `content`: conflicting edits to lockfile content, localized to the
 *   affected entry or field.
 * - `comment`: conflicting comment edits, localized or whole-file for root
 *   wrapper comments.
 * - `ambiguous`: whole-file conflict for cases the merger cannot resolve
 *   safely, such as workspace membership delete-vs-edit/add-add or clean
 *   deletion versus a new package reference.
 * - `invalid-input`: whole-file conflict because at least one side is invalid
 *   or unsupported; details are in `issues`.
 */
export type MergeConflictKind =
  | "content"
  | "comment"
  | "ambiguous"
  | "invalid-input";

/** Metadata for one conflict block in a conflict result's `text`. */
export interface MergeConflict {
  /** Category of the conflict. */
  readonly kind: MergeConflictKind;
  /**
   * Decoded key segments from the root object to the affected entry. Empty for
   * root-level conflicts and whole-file `invalid-input` conflicts.
   */
  readonly path: readonly string[];
  /** Human-readable description of the conflict. */
  readonly message: string;
  /** Whether the conflict block has a non-empty `ours` alternative. */
  readonly ours: boolean;
  /** Whether the conflict block has a non-empty `theirs` alternative. */
  readonly theirs: boolean;
  /**
   * Inclusive start offset of the complete conflict block in `result.text`,
   * counted in UTF-16 code units.
   */
  readonly start: number;
  /**
   * Exclusive end offset of the complete conflict block in `result.text`,
   * counted in UTF-16 code units.
   */
  readonly end: number;
}

/** A clean merge result; `status` is `"clean"`. */
export interface CleanMergeResult {
  /** Discriminant for a clean merge. */
  readonly status: "clean";
  /** Merged lockfile text, preserving untouched bytes from `ours`. */
  readonly text: string;
  /** Always empty for a clean merge. */
  readonly conflicts: readonly [];
  /** Always empty for a clean merge. */
  readonly issues: readonly [];
}

/** A merge result containing at least one conflict; `status` is `"conflict"`. */
export interface ConflictMergeResult {
  /** Discriminant for a conflicted merge. */
  readonly status: "conflict";
  /** Result text with two-way Git-style conflict marker blocks. */
  readonly text: string;
  /** Non-empty conflict metadata in ascending `start` offset order in `text`. */
  readonly conflicts: readonly [MergeConflict, ...MergeConflict[]];
  /**
   * Validation issues for an `invalid-input` conflict: at most one first issue
   * per failing side, in `base`, `ours`, `theirs` order. Empty for other
   * conflict kinds.
   */
  readonly issues: readonly InputIssue[];
}

/**
 * Result of `mergeLockfile`: either a clean merge or a conflict result. Narrow
 * with `result.status`.
 */
export type MergeResult = CleanMergeResult | ConflictMergeResult;

/**
 * Pure, deterministic structural three-way merge of three `bun.lock` JSONC texts.
 *
 * Malformed, invalid, or unsupported lockfile text does not throw; it returns a
 * conflict result with `kind: "invalid-input"` and whole-file conflict markers.
 * Argument errors throw synchronously: a non-object input, missing or non-string
 * input fields, or unknown option keys throw `TypeError`; an invalid
 * `markerSize` throws `RangeError`.
 *
 * The function performs no filesystem, network, process, clock, locale, or
 * environment access.
 *
 * @param input - The base, ours, and theirs lockfile texts.
 * @param options - Optional merge settings; `undefined` or `null` selects the defaults.
 * @returns A clean or conflict result; inspect `status` to narrow the union.
 */
export function mergeLockfile(
  input: MergeInput,
  options?: MergeOptions,
): MergeResult {
  return runMerge(input, options);
}
