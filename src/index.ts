import { runMerge } from "./merge.js";

export const VERSION = "0.1.0";

export interface MergeInput {
  readonly base: string;
  readonly ours: string;
  readonly theirs: string;
}

/** Options for mergeLockfile. Unknown keys are rejected with TypeError. */
export interface MergeOptions {
  /** Marker character count. Integer 7..64. Default 7. */
  readonly markerSize?: number;
}

export type InputSide = "base" | "ours" | "theirs";

export type InputIssueCode =
  | "lexical"
  | "syntax"
  | "duplicate-key"
  | "unsupported-version"
  | "unsupported-shape";

export interface InputIssue {
  readonly side: InputSide;
  readonly code: InputIssueCode;
  readonly message: string;
  /** UTF-16 code unit offset in the offending input. */
  readonly offset: number;
  /** 1-based line and UTF-16 column in the offending input. */
  readonly line: number;
  readonly column: number;
}

export type MergeConflictKind =
  | "content"
  | "comment"
  | "ambiguous"
  | "invalid-input";

export interface MergeConflict {
  readonly kind: MergeConflictKind;
  /** Raw decoded key segments from root; [] for whole-file invalid input. */
  readonly path: readonly string[];
  readonly message: string;
  /** Whether the block has a non-empty ours/theirs alternative. */
  readonly ours: boolean;
  readonly theirs: boolean;
  /** UTF-16 span of the complete conflict block in result.text. */
  readonly start: number;
  readonly end: number;
}

export interface CleanMergeResult {
  readonly status: "clean";
  readonly text: string;
  readonly conflicts: readonly [];
  readonly issues: readonly [];
}

export interface ConflictMergeResult {
  readonly status: "conflict";
  readonly text: string;
  readonly conflicts: readonly [MergeConflict, ...MergeConflict[]];
  readonly issues: readonly InputIssue[];
}

export type MergeResult = CleanMergeResult | ConflictMergeResult;

export function mergeLockfile(
  input: MergeInput,
  options?: MergeOptions,
): MergeResult {
  return runMerge(input, options);
}
