import type { InputIssueCode } from "./index.js";

export interface CommentToken {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly normalized: string;
  readonly block: boolean;
}

export interface JsonObject {
  readonly kind: "object";
  readonly start: number;
  readonly end: number;
  readonly openBrace: number;
  readonly closeBrace: number;
  readonly members: MemberNode[];
}

export interface MemberNode {
  readonly key: string;
  readonly keyRaw: string;
  readonly keyStart: number;
  readonly keyEnd: number;
  readonly colonOffset: number;
  readonly value: JsonNode;
  commaOffset: number | null;
  snippetStart: number;
  rawEnd: number;
}

export interface JsonArray {
  readonly kind: "array";
  readonly start: number;
  readonly end: number;
  readonly elements: JsonNode[];
}

export interface JsonString {
  readonly kind: "string";
  readonly start: number;
  readonly end: number;
  readonly value: string;
}

export interface JsonNumber {
  readonly kind: "number";
  readonly start: number;
  readonly end: number;
  readonly value: number;
  readonly raw: string;
}

export interface JsonBoolean {
  readonly kind: "boolean";
  readonly start: number;
  readonly end: number;
  readonly value: boolean;
}

export interface JsonNull {
  readonly kind: "null";
  readonly start: number;
  readonly end: number;
}

export type JsonNode =
  | JsonObject
  | JsonArray
  | JsonString
  | JsonNumber
  | JsonBoolean
  | JsonNull;

export interface ParseIssue {
  readonly code: InputIssueCode;
  readonly message: string;
  readonly offset: number;
}

export type ParseResult =
  | {
      readonly ok: true;
      readonly root: JsonObject;
      readonly comments: readonly CommentToken[];
    }
  | { readonly ok: false; readonly issue: ParseIssue };

class JsoncError extends Error {
  readonly code: InputIssueCode;
  readonly offset: number;

  constructor(code: InputIssueCode, message: string, offset: number) {
    super(message);
    this.code = code;
    this.offset = offset;
  }
}

export function offsetToLineColumn(
  text: string,
  offset: number,
): { readonly line: number; readonly column: number } {
  const limit = Math.max(0, Math.min(offset, text.length));
  let line = 1;
  let column = 1;
  let i = 0;
  while (i < limit) {
    const code = text.charCodeAt(i);
    if (code === 0x0d) {
      if (i + 1 < limit && text.charCodeAt(i + 1) === 0x0a) {
        i += 2;
      } else {
        i += 1;
      }
      line += 1;
      column = 1;
    } else if (code === 0x0a) {
      i += 1;
      line += 1;
      column = 1;
    } else {
      i += 1;
      column += 1;
    }
  }
  return { line, column };
}

type TokenKind =
  | "{"
  | "}"
  | "["
  | "]"
  | ":"
  | ","
  | "string"
  | "number"
  | "true"
  | "false"
  | "null"
  | "eof";

interface Token {
  readonly kind: TokenKind;
  readonly start: number;
  readonly end: number;
  readonly raw: string;
  readonly strValue: string | null;
  readonly numValue: number | null;
  readonly boolValue: boolean | null;
}

function isHexDigit(ch: string): boolean {
  return (
    (ch >= "0" && ch <= "9") ||
    (ch >= "a" && ch <= "f") ||
    (ch >= "A" && ch <= "F")
  );
}

function normalizeCommentText(raw: string): string {
  return raw.replace(/\r\n?/g, "\n");
}

class Lexer {
  private pos = 0;
  readonly comments: CommentToken[] = [];

  constructor(private readonly text: string) {}

  private fail(code: InputIssueCode, message: string, offset: number): never {
    throw new JsoncError(code, message, offset);
  }

  private skipTrivia(): void {
    const text = this.text;
    const len = text.length;
    while (this.pos < len) {
      const code = text.charCodeAt(this.pos);
      if (
        code === 0x20 ||
        code === 0x09 ||
        code === 0x0a ||
        code === 0x0d
      ) {
        this.pos += 1;
        continue;
      }
      if (code === 0x2f) {
        const next = this.pos + 1 < len ? text.charCodeAt(this.pos + 1) : -1;
        if (next === 0x2f) {
          const start = this.pos;
          this.pos += 2;
          while (this.pos < len) {
            const c = text.charCodeAt(this.pos);
            if (c === 0x0a || c === 0x0d) break;
            this.pos += 1;
          }
          const raw = text.slice(start, this.pos);
          this.comments.push({
            start,
            end: this.pos,
            text: raw,
            normalized: normalizeCommentText(raw),
            block: false,
          });
          continue;
        }
        if (next === 0x2a) {
          const start = this.pos;
          this.pos += 2;
          let closed = false;
          while (this.pos + 1 < len) {
            if (
              text.charCodeAt(this.pos) === 0x2a &&
              text.charCodeAt(this.pos + 1) === 0x2f
            ) {
              this.pos += 2;
              closed = true;
              break;
            }
            this.pos += 1;
          }
          if (!closed) {
            this.fail("lexical", "Unterminated block comment", start);
          }
          const raw = text.slice(start, this.pos);
          this.comments.push({
            start,
            end: this.pos,
            text: raw,
            normalized: normalizeCommentText(raw),
            block: true,
          });
          continue;
        }
        this.fail("lexical", "Unexpected '/' outside a comment", this.pos);
      }
      break;
    }
  }

  private readString(): Token {
    const text = this.text;
    const len = text.length;
    const start = this.pos;
    this.pos += 1;
    let out = "";
    while (this.pos < len) {
      const code = text.charCodeAt(this.pos);
      if (code === 0x22) {
        this.pos += 1;
        return {
          kind: "string",
          start,
          end: this.pos,
          raw: text.slice(start, this.pos),
          strValue: out,
          numValue: null,
          boolValue: null,
        };
      }
      if (code < 0x20) {
        this.fail(
          "lexical",
          "Unescaped control character in string",
          this.pos,
        );
      }
      if (code === 0x5c) {
        const escPos = this.pos;
        this.pos += 1;
        if (this.pos >= len) {
          this.fail("lexical", "Unterminated string escape", escPos);
        }
        const esc = text[this.pos]!;
        this.pos += 1;
        switch (esc) {
          case '"':
            out += '"';
            break;
          case "\\":
            out += "\\";
            break;
          case "/":
            out += "/";
            break;
          case "b":
            out += "\b";
            break;
          case "f":
            out += "\f";
            break;
          case "n":
            out += "\n";
            break;
          case "r":
            out += "\r";
            break;
          case "t":
            out += "\t";
            break;
          case "u": {
            if (this.pos + 4 > len) {
              this.fail("lexical", "Incomplete unicode escape", escPos);
            }
            const hex = text.slice(this.pos, this.pos + 4);
            for (const ch of hex) {
              if (!isHexDigit(ch)) {
                this.fail("lexical", "Invalid unicode escape", escPos);
              }
            }
            out += String.fromCharCode(parseInt(hex, 16));
            this.pos += 4;
            break;
          }
          default:
            this.fail("lexical", "Invalid string escape", escPos);
        }
        continue;
      }
      out += text[this.pos]!;
      this.pos += 1;
    }
    this.fail("lexical", "Unterminated string", start);
  }

  next(): Token {
    this.skipTrivia();
    const text = this.text;
    const len = text.length;
    if (this.pos >= len) {
      return {
        kind: "eof",
        start: this.pos,
        end: this.pos,
        raw: "",
        strValue: null,
        numValue: null,
        boolValue: null,
      };
    }
    const start = this.pos;
    const ch = text[start]!;
    if (ch === '"') {
      return this.readString();
    }
    switch (ch) {
      case "{":
        this.pos += 1;
        return this.simpleToken("{", start);
      case "}":
        this.pos += 1;
        return this.simpleToken("}", start);
      case "[":
        this.pos += 1;
        return this.simpleToken("[", start);
      case "]":
        this.pos += 1;
        return this.simpleToken("]", start);
      case ":":
        this.pos += 1;
        return this.simpleToken(":", start);
      case ",":
        this.pos += 1;
        return this.simpleToken(",", start);
      default:
        break;
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const rest = text.slice(start);
      const match =
        /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(rest);
      if (!match) {
        this.fail("lexical", "Invalid number", start);
      }
      const raw = match[0]!;
      const value = Number(raw);
      if (!Number.isFinite(value)) {
        this.fail("lexical", "Non-finite number", start);
      }
      this.pos = start + raw.length;
      return {
        kind: "number",
        start,
        end: this.pos,
        raw,
        strValue: null,
        numValue: value,
        boolValue: null,
      };
    }
    if (
      (ch >= "a" && ch <= "z") ||
      (ch >= "A" && ch <= "Z") ||
      ch === "_" ||
      ch === "$"
    ) {
      let end = start + 1;
      while (end < len) {
        const c = text.charCodeAt(end);
        const isIdent =
          (c >= 0x30 && c <= 0x39) ||
          (c >= 0x41 && c <= 0x5a) ||
          (c >= 0x61 && c <= 0x7a) ||
          c === 0x5f ||
          c === 0x24;
        if (!isIdent) break;
        end += 1;
      }
      const raw = text.slice(start, end);
      if (raw === "true" || raw === "false" || raw === "null") {
        this.pos = end;
        return {
          kind: raw,
          start,
          end,
          raw,
          strValue: null,
          numValue: null,
          boolValue: raw === "true" ? true : raw === "false" ? false : null,
        };
      }
      this.fail("lexical", `Unexpected identifier '${raw}'`, start);
    }
    this.fail("lexical", `Unexpected character '${ch}'`, start);
  }

  private simpleToken(kind: TokenKind, start: number): Token {
    return {
      kind,
      start,
      end: start + 1,
      raw: kind,
      strValue: null,
      numValue: null,
      boolValue: null,
    };
  }
}

const MAX_NESTING_DEPTH = 128;

class Parser {
  private lookahead: Token | null = null;

  constructor(private readonly lexer: Lexer) {}

  private peek(): Token {
    if (this.lookahead === null) {
      this.lookahead = this.lexer.next();
    }
    return this.lookahead;
  }

  private consume(): Token {
    const token = this.peek();
    this.lookahead = null;
    return token;
  }

  private fail(code: InputIssueCode, message: string, offset: number): never {
    throw new JsoncError(code, message, offset);
  }

  parseRoot(): JsonObject {
    const token = this.peek();
    if (token.kind !== "{") {
      this.fail("syntax", "Root value must be an object", token.start);
    }
    const root = this.parseObject(1);
    const after = this.peek();
    if (after.kind !== "eof") {
      this.fail("syntax", "Trailing content after root object", after.start);
    }
    return root;
  }

  private checkDepth(depth: number, token: Token): void {
    if (depth > MAX_NESTING_DEPTH) {
      this.fail(
        "syntax",
        `JSON nesting depth exceeds limit of ${MAX_NESTING_DEPTH}`,
        token.start,
      );
    }
  }

  private parseValue(depth: number): JsonNode {
    const token = this.peek();
    switch (token.kind) {
      case "{":
        this.checkDepth(depth, token);
        return this.parseObject(depth);
      case "[":
        this.checkDepth(depth, token);
        return this.parseArray(depth);
      case "string": {
        this.consume();
        return {
          kind: "string",
          start: token.start,
          end: token.end,
          value: token.strValue ?? "",
        };
      }
      case "number": {
        this.consume();
        return {
          kind: "number",
          start: token.start,
          end: token.end,
          value: token.numValue ?? 0,
          raw: token.raw,
        };
      }
      case "true":
      case "false": {
        this.consume();
        return {
          kind: "boolean",
          start: token.start,
          end: token.end,
          value: token.boolValue ?? token.kind === "true",
        };
      }
      case "null": {
        this.consume();
        return { kind: "null", start: token.start, end: token.end };
      }
      default:
        this.fail("syntax", "Expected a JSON value", token.start);
    }
  }

  private parseObject(depth: number): JsonObject {
    const open = this.consume();
    const members: MemberNode[] = [];
    const seen = new Set<string>();
    while (true) {
      const next = this.peek();
      if (next.kind === "}") {
        const close = this.consume();
        return {
          kind: "object",
          start: open.start,
          end: close.end,
          openBrace: open.start,
          closeBrace: close.start,
          members,
        };
      }
      if (next.kind !== "string") {
        this.fail("syntax", "Expected a string key", next.start);
      }
      const keyToken = this.consume();
      const key = keyToken.strValue ?? "";
      if (seen.has(key)) {
        this.fail(
          "duplicate-key",
          `Duplicate object key ${JSON.stringify(key)}`,
          keyToken.start,
        );
      }
      seen.add(key);
      const colon = this.peek();
      if (colon.kind !== ":") {
        this.fail("syntax", "Expected ':' after object key", colon.start);
      }
      this.consume();
      const value = this.parseValue(depth + 1);
      const member: MemberNode = {
        key,
        keyRaw: keyToken.raw,
        keyStart: keyToken.start,
        keyEnd: keyToken.end,
        colonOffset: colon.start,
        value,
        commaOffset: null,
        snippetStart: keyToken.start,
        rawEnd: value.end,
      };
      members.push(member);
      const sep = this.peek();
      if (sep.kind === ",") {
        this.consume();
        member.commaOffset = sep.start;
        const after = this.peek();
        if (after.kind === "}") {
          const close = this.consume();
          return {
            kind: "object",
            start: open.start,
            end: close.end,
            openBrace: open.start,
            closeBrace: close.start,
            members,
          };
        }
        if (after.kind === ",") {
          this.fail("syntax", "Unexpected comma", after.start);
        }
        continue;
      }
      if (sep.kind === "}") {
        const close = this.consume();
        return {
          kind: "object",
          start: open.start,
          end: close.end,
          openBrace: open.start,
          closeBrace: close.start,
          members,
        };
      }
      this.fail("syntax", "Expected ',' or '}' after object member", sep.start);
    }
  }

  private parseArray(depth: number): JsonArray {
    const open = this.consume();
    const elements: JsonNode[] = [];
    while (true) {
      const next = this.peek();
      if (next.kind === "]") {
        const close = this.consume();
        return {
          kind: "array",
          start: open.start,
          end: close.end,
          elements,
        };
      }
      const value = this.parseValue(depth + 1);
      elements.push(value);
      const sep = this.peek();
      if (sep.kind === ",") {
        this.consume();
        const after = this.peek();
        if (after.kind === "]") {
          const close = this.consume();
          return {
            kind: "array",
            start: open.start,
            end: close.end,
            elements,
          };
        }
        if (after.kind === ",") {
          this.fail("syntax", "Unexpected comma", after.start);
        }
        continue;
      }
      if (sep.kind === "]") {
        const close = this.consume();
        return {
          kind: "array",
          start: open.start,
          end: close.end,
          elements,
        };
      }
      this.fail("syntax", "Expected ',' or ']' after array element", sep.start);
    }
  }
}

function finalizeNode(
  node: JsonNode,
  comments: readonly CommentToken[],
  text: string,
): void {
  if (node.kind === "array") {
    for (const element of node.elements) {
      finalizeNode(element, comments, text);
    }
    return;
  }
  if (node.kind !== "object") return;
  for (const member of node.members) {
    finalizeNode(member.value, comments, text);
  }
  for (let i = 0; i < node.members.length; i += 1) {
    const member = node.members[i]!;
    const afterCore =
      member.commaOffset !== null ? member.commaOffset + 1 : member.value.end;
    let lineBreak = text.length;
    for (let p = afterCore; p < text.length; p += 1) {
      const c = text.charCodeAt(p);
      if (c === 0x0a || c === 0x0d) {
        lineBreak = p;
        break;
      }
    }
    const boundary =
      i + 1 < node.members.length
        ? node.members[i + 1]!.keyStart
        : node.closeBrace;
    const trailingLimit = Math.min(lineBreak, boundary);
    let rawEnd = afterCore;
    const trailingStart = lowerBoundComment(comments, member.value.end);
    for (let c = trailingStart; c < comments.length; c += 1) {
      const token = comments[c]!;
      if (token.start >= trailingLimit) break;
      if (token.end > rawEnd) rawEnd = token.end;
    }
    member.rawEnd = rawEnd;

    let ownedStart = member.keyStart;
    const leadingLower = i > 0 ? node.members[i - 1]!.rawEnd : node.openBrace + 1;
    const leadingStart = lowerBoundComment(comments, leadingLower);
    if (
      leadingStart < comments.length &&
      comments[leadingStart]!.start < member.keyStart
    ) {
      ownedStart = comments[leadingStart]!.start;
    }
    let snippetStart = ownedStart;
    while (snippetStart > 0) {
      const c = text.charCodeAt(snippetStart - 1);
      if (c === 0x20 || c === 0x09) {
        snippetStart -= 1;
      } else {
        break;
      }
    }
    member.snippetStart = snippetStart;
  }
}

function lowerBoundComment(
  comments: readonly CommentToken[],
  offset: number,
): number {
  let low = 0;
  let high = comments.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (comments[mid]!.start < offset) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}

export function commentsInRange(
  comments: readonly CommentToken[],
  start: number,
  end: number,
): CommentToken[] {
  const result: CommentToken[] = [];
  if (start >= end) return result;
  let index = lowerBoundComment(comments, start);
  for (; index < comments.length; index += 1) {
    const token = comments[index]!;
    if (token.start >= end) break;
    result.push(token);
  }
  return result;
}

export function parseJsonc(text: string): ParseResult {
  try {
    if (text.length > 0 && text.charCodeAt(0) === 0xfeff) {
      return {
        ok: false,
        issue: {
          code: "lexical",
          message: "UTF-8 BOM is not allowed",
          offset: 0,
        },
      };
    }
    const lexer = new Lexer(text);
    const parser = new Parser(lexer);
    const root = parser.parseRoot();
    finalizeNode(root, lexer.comments, text);
    return { ok: true, root, comments: lexer.comments };
  } catch (error) {
    if (error instanceof JsoncError) {
      return {
        ok: false,
        issue: {
          code: error.code,
          message: error.message,
          offset: error.offset,
        },
      };
    }
    throw error;
  }
}
