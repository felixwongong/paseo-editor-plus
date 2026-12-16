// The results of find references and go to implementation, from the language server's raw
// response to the list the panel shows.

export interface NavigationTarget {
  uri: string;
  /** Zero-based line. */
  line: number;
  /** The LSP UTF-16 column; converted to characters once the target line's text is known. */
  character: number;
}

/** Longest preview line kept for a result, in characters. */
const PREVIEW_LENGTH = 200;

function locationStart(value: unknown): { line: number; character: number } | null {
  if (!value || typeof value !== "object") return null;
  const start = (value as { start?: unknown }).start;
  if (!start || typeof start !== "object") return null;
  const { line, character } = start as { line?: unknown; character?: unknown };
  if (
    typeof line !== "number" ||
    typeof character !== "number" ||
    !Number.isInteger(line) ||
    !Number.isInteger(character) ||
    line < 0 ||
    character < 0
  ) {
    return null;
  }
  return { line, character };
}

/**
 * The locations in a textDocument/references or textDocument/implementation response:
 * Location[], a single Location, or LocationLink[] (targetUri and targetSelectionRange).
 * Invalid entries are dropped, duplicates removed, and the result sorted by file and position.
 */
export function normalizeLocations(response: unknown): NavigationTarget[] {
  const entries = Array.isArray(response) ? response : response == null ? [] : [response];
  const found = new Map<string, NavigationTarget>();
  for (const item of entries) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const uri =
      typeof entry.uri === "string"
        ? entry.uri
        : typeof entry.targetUri === "string"
          ? entry.targetUri
          : null;
    if (!uri) continue;
    const start = locationStart(
      entry.range ?? entry.targetSelectionRange ?? entry.targetRange ?? null,
    );
    if (!start) continue;
    const key = `${uri}\u0000${start.line}\u0000${start.character}`;
    if (!found.has(key)) found.set(key, { uri, line: start.line, character: start.character });
  }
  return [...found.values()].sort((a, b) => {
    if (a.uri !== b.uri) return a.uri < b.uri ? -1 : 1;
    return a.line - b.line || a.character - b.character;
  });
}

/** A result's line, trimmed for the list; null when the file or line has no text. */
export function previewLine(line: string | undefined): string | null {
  const text = line?.trim();
  if (!text) return null;
  return text.length > PREVIEW_LENGTH ? `${text.slice(0, PREVIEW_LENGTH - 1)}…` : text;
}
