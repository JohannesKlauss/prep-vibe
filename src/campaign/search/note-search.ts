import { Option } from "byenull";
import type {
  NotePath,
  Revision,
  Snapshot,
  TypedNoteEntry,
  WorkspaceHandle,
} from "../../workspace/campaign-workspace";
import type { PfmDocument, SourceRange } from "../../authoring/pfm/pfm";

export type SearchQuery = { text: string; words: readonly string[] };

export type SearchSourceVersion =
  | { kind: "saved"; revision: Revision }
  | { kind: "draft"; sessionId: string; generation: number };

export function openSearchVersion(
  requested: SearchSourceVersion["kind"],
  session: { snapshot: Pick<Snapshot, "revision" | "markdownLf">; preparedForImport: boolean },
  draft: Extract<SearchSourceVersion, { kind: "draft" }>,
  markdownLf: string,
): SearchSourceVersion {
  const saved =
    requested === "saved" &&
    draft.generation === 0 &&
    !session.preparedForImport &&
    markdownLf === session.snapshot.markdownLf;

  return saved ? { kind: "saved", revision: session.snapshot.revision } : draft;
}

export type SearchSource = {
  note: TypedNoteEntry;
  version: SearchSourceVersion;
  markdownLf: string;
  document?: PfmDocument;
};

export type SearchPassage = {
  path: NotePath;
  version: SearchSourceVersion;
  text: string;
  range: SourceRange;
};

export type RankedExcerpt = {
  passage: SearchPassage;
  text: string;
  tier: "phrase" | "terms" | "close-spellings";
  fuseScore: number;
  highlights: readonly SourceRange[];
};

export type SearchResult =
  | { kind: "title"; note: TypedNoteEntry }
  | { kind: "text"; note: TypedNoteEntry; excerpts: readonly [RankedExcerpt, ...RankedExcerpt[]] };

const digits = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"] as const;

export type SearchDigit = (typeof digits)[number];

export type SearchRow = { result: SearchResult; shortcut: SearchDigit };

export type SearchRequestKey = {
  workspace: WorkspaceHandle;
  queryId: number;
  sourceGeneration: number;
};

export function searchWords(text: string) {
  return text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

function normalizedText(text: string) {
  return text.trim().replace(/\s+/gu, " ").toLowerCase();
}

export function parseSearchQuery(input: string): Option.Option<SearchQuery> {
  const text = normalizedText(input);

  return Option.some(text ? { text, words: [...new Set(searchWords(text))] } : undefined);
}

export function compareSearchNotes(a: TypedNoteEntry, b: TypedNoteEntry) {
  return a.title.localeCompare(b.title) || a.path.localeCompare(b.path);
}

export function rankTitleMatches(
  query: SearchQuery,
  notes: readonly TypedNoteEntry[],
): readonly SearchResult[] {
  if (!query.words.length) return [];

  const matches = [];

  for (const note of notes) {
    const title = normalizedText(note.title);

    if (query.words.every((word) => title.includes(word))) {
      const tier = title === query.text ? 0 : Number(!title.startsWith(query.text)) + 1;
      matches.push({ note, tier });
    }
  }

  matches.sort((a, b) => a.tier - b.tier || compareSearchNotes(a.note, b.note));

  return matches.slice(0, 4).map(({ note }) => ({ kind: "title", note }));
}

export function assignSearchShortcuts(results: readonly SearchResult[]): readonly SearchRow[] {
  return results
    .slice(0, digits.length)
    .map((result, index) => ({ result, shortcut: digits[index] }));
}

export function sameSearchVersion(a: SearchSourceVersion, b: SearchSourceVersion) {
  if (a.kind === "saved") return b.kind === "saved" && a.revision === b.revision;

  return b.kind === "draft" && a.sessionId === b.sessionId && a.generation === b.generation;
}
