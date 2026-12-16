export function detectTargetEol(ours: string): "\n" | "\r\n" {
  const idx = ours.indexOf("\n");
  if (idx === -1) return "\n";
  if (idx > 0 && ours.charCodeAt(idx - 1) === 0x0d) return "\r\n";
  return "\n";
}

export function normalizeEol(text: string, eol: string): string {
  return text.replace(/\r\n|\r|\n/g, eol);
}

export function endsWithLineEnding(text: string): boolean {
  if (text.length === 0) return false;
  const last = text.charCodeAt(text.length - 1);
  return last === 0x0a || last === 0x0d;
}

export function ensureTrailingEol(text: string, eol: string): string {
  return endsWithLineEnding(text) ? text : text + eol;
}

export function openingMarker(markerSize: number): string {
  return `${"<".repeat(markerSize)} ours`;
}

export function separatorMarker(markerSize: number): string {
  return "=".repeat(markerSize);
}

export function closingMarker(markerSize: number): string {
  return `${">".repeat(markerSize)} theirs`;
}

export function renderWholeFileConflict(
  ours: string,
  theirs: string,
  markerSize: number,
  eol: string,
): string {
  const open = `${openingMarker(markerSize)}${eol}`;
  const sep = `${separatorMarker(markerSize)}${eol}`;
  const close = `${closingMarker(markerSize)}${eol}`;
  const oursPart = ensureTrailingEol(ours, eol);
  const theirsNormalized = normalizeEol(theirs, eol);
  const theirsPart = ensureTrailingEol(theirsNormalized, eol);
  return open + oursPart + sep + theirsPart + close;
}
