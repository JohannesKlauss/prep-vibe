import Fuse, { type FuseResult } from "fuse.js";
import type { NotePath, TypedNoteEntry } from "../../workspace/campaign-workspace";
import {
  compareSearchNotes,
  searchWords,
  type RankedExcerpt,
  type SearchPassage,
  type SearchQuery,
  type SearchResult,
} from "./note-search";
import { range, type SourceRange } from "../../authoring/pfm/pfm-tree";

type TextResult = Extract<SearchResult, { kind: "text" }>;

const tiers = ["phrase", "terms", "close-spellings"] as const;

type RankedPassage = {
  match: FuseResult<SearchPassage>;
  phrase?: SourceRange;
  tier: 0 | 1 | 2;
  coverage: number;
  score: number;
};

export function createPassageIndex(passages: readonly SearchPassage[]) {
  return new Fuse(passages, {
    keys: ["text"],
    useTokenSearch: true,
    includeScore: true,
    includeMatches: true,
    ignoreLocation: true,
    shouldSort: false,
    tokenize: searchWords,
    threshold: 0.4,
  });
}

function comparePassages(a: RankedPassage, b: RankedPassage) {
  return a.tier - b.tier || b.coverage - a.coverage || a.score - b.score;
}

export function searchHighlights(text: string, words: readonly string[]): readonly SourceRange[] {
  if (!words.length) return [];

  const pattern = new RegExp(words.toSorted((a, b) => b.length - a.length).join("|"), "giu");

  return Array.from(text.matchAll(pattern), (match) =>
    range(match.index, match.index + match[0].length),
  );
}

function clipHighlights(
  highlights: readonly SourceRange[],
  start: number,
  end: number,
  prefixLength: number,
) {
  const clipped = [];

  for (const { fromUtf16, toUtf16 } of highlights) {
    const from = Math.max(start, fromUtf16);
    const to = Math.min(end, toUtf16);

    if (from < to) clipped.push(range(from - start + prefixLength, to - start + prefixLength));
  }

  return clipped;
}

function centerExcerpt(text: string, match: SourceRange, highlights: readonly SourceRange[]) {
  const length = 132;

  if (text.length <= length) return { text, highlights };

  const cut = Math.max(0, match.fromUtf16 - 28, match.toUtf16 - length);
  const nextWord = text.indexOf(" ", cut) + 1;
  const start = cut && nextWord && nextWord <= match.fromUtf16 ? nextWord : cut;
  const end = Math.min(text.length, start + length);
  const prefix = start ? "…" : "";

  return {
    text: prefix + text.slice(start, end) + (end < text.length ? "…" : ""),
    highlights: clipHighlights(highlights, start, end, prefix.length),
  };
}

function phrasePattern(query: string) {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
}

function rankPassage(
  query: SearchQuery,
  pattern: RegExp,
  match: FuseResult<SearchPassage>,
): RankedPassage {
  const { text } = match.item;
  const exact = pattern.exec(text);
  const phrase = exact ? range(exact.index, exact.index + exact[0].length) : undefined;
  const words = new Set(searchWords(text.toLowerCase()));
  const coverage = query.words.filter((word) => words.has(word)).length;
  const tier = phrase ? 0 : coverage >= Math.ceil((2 * query.words.length) / 3) ? 1 : 2;

  return { match, phrase, coverage, tier, score: match.score ?? 1 };
}

function excerptFor(query: SearchQuery, ranked: RankedPassage): RankedExcerpt {
  const {
    match: { item: passage, matches },
    phrase,
    score,
    tier,
  } = ranked;

  const exact = searchHighlights(passage.text, query.words);
  const fuzzy = matches?.[0]?.indices.map(([from, to]) => range(from, to + 1)) ?? [];
  const highlights = exact.length ? exact : fuzzy;

  return {
    passage,
    ...centerExcerpt(passage.text, phrase ?? highlights[0] ?? range(0, 0), highlights),
    tier: tiers[tier],
    fuseScore: score,
  };
}

function uniquePassages(group: readonly RankedPassage[]) {
  const ordered = group.toSorted(
    (a, b) => comparePassages(a, b) || a.match.item.range.fromUtf16 - b.match.item.range.fromUtf16,
  );

  const firstByText = new Map<string, RankedPassage>();

  for (const ranked of ordered) {
    if (firstByText.size === 3) break;

    const { text } = ranked.match.item;

    if (!firstByText.has(text)) firstByText.set(text, ranked);
  }

  return [...firstByText.values()];
}

export function rankTextMatches(
  query: SearchQuery,
  index: Fuse<SearchPassage>,
  notes: readonly TypedNoteEntry[],
): readonly TextResult[] {
  if (!query.words.length) return [];

  const byPath = new Map<NotePath, RankedPassage[]>();
  const pattern = phrasePattern(query.text);

  for (const match of index.search(query.text)) {
    const { path } = match.item;
    const group = byPath.get(path) ?? [];
    group.push(rankPassage(query, pattern, match));
    byPath.set(path, group);
  }

  const ranked = [];

  for (const note of notes) {
    const group = byPath.get(note.path);

    if (!group) continue;

    const [best, ...rest] = uniquePassages(group);
    ranked.push({ note, best, rest });
  }

  ranked.sort((a, b) => comparePassages(a.best, b.best) || compareSearchNotes(a.note, b.note));

  return ranked.slice(0, 6).map(({ note, best, rest }) => ({
    kind: "text",
    note,
    excerpts: [excerptFor(query, best), ...rest.map((passage) => excerptFor(query, passage))],
  }));
}
