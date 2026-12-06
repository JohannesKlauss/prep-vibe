import Fuse, { type FuseResult } from "fuse.js";
import type { NotePath, TypedNoteEntry } from "./campaign-workspace";
import {
  compareSearchNotes,
  searchWords,
  type RankedExcerpt,
  type SearchPassage,
  type SearchQuery,
  type SearchResult,
} from "./note-search";
import { range, type SourceRange } from "./pfm-tree";

type TextResult = Extract<SearchResult, { kind: "text" }>;

type RankedPassage = {
  excerpt: RankedExcerpt;
  tier: number;
  coverage: number;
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
  return a.tier - b.tier || b.coverage - a.coverage || a.excerpt.fuseScore - b.excerpt.fuseScore;
}

export function searchHighlights(text: string, words: readonly string[]): readonly SourceRange[] {
  if (!words.length) return [];

  const pattern = new RegExp(words.toSorted((a, b) => b.length - a.length).join("|"), "giu");

  return Array.from(text.matchAll(pattern), (match) =>
    range(match.index, match.index + match[0].length),
  );
}

function centerExcerpt(text: string, match: SourceRange, highlights: readonly SourceRange[]) {
  const maxLength = 132;

  if (text.length <= maxLength) return { text, highlights };

  const cut = Math.max(0, match.fromUtf16 - 28, match.toUtf16 - maxLength);
  const nextWord = text.indexOf(" ", cut) + 1;
  const start = cut && nextWord > cut && nextWord <= match.fromUtf16 ? nextWord : cut;
  const end = Math.min(text.length, start + maxLength);
  const prefix = start ? "…" : "";
  const clipped = [];

  for (const { fromUtf16, toUtf16 } of highlights) {
    if (fromUtf16 < end && toUtf16 > start) {
      clipped.push(
        range(
          Math.max(start, fromUtf16) - start + prefix.length,
          Math.min(end, toUtf16) - start + prefix.length,
        ),
      );
    }
  }

  return {
    text: prefix + text.slice(start, end) + (end < text.length ? "…" : ""),
    highlights: clipped,
  };
}

function phraseMatch(text: string, query: string) {
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(escaped, "iu").exec(text);

  if (match) return range(match.index, match.index + match[0].length);
}

function rankPassage(
  query: SearchQuery,
  { item: passage, matches, score }: FuseResult<SearchPassage>,
): RankedPassage {
  const { text } = passage;
  const phrase = phraseMatch(text, query.text);
  const words = new Set(searchWords(text.toLowerCase()));
  const coverage = query.words.filter((word) => words.has(word)).length;
  const tier = phrase ? 0 : coverage >= Math.ceil((2 * query.words.length) / 3) ? 1 : 2;
  const exact = searchHighlights(text, query.words);
  const fuzzy = matches?.[0]?.indices.map(([from, to]) => range(from, to + 1)) ?? [];
  const highlights = exact.length ? exact : fuzzy;
  const centered = centerExcerpt(text, phrase ?? highlights[0] ?? range(0, 0), highlights);

  return {
    coverage,
    tier,
    excerpt: {
      passage,
      ...centered,
      tier: tier === 0 ? "phrase" : tier === 1 ? "terms" : "close-spellings",
      fuseScore: score ?? 1,
    },
  };
}

export function rankTextMatches(
  query: SearchQuery,
  index: Fuse<SearchPassage>,
  notes: readonly TypedNoteEntry[],
): readonly TextResult[] {
  if (!query.words.length) return [];

  const byPath = new Map<NotePath, RankedPassage[]>();

  for (const match of index.search(query.text)) {
    const { path } = match.item;
    const group = byPath.get(path) ?? [];
    group.push(rankPassage(query, match));
    byPath.set(path, group);
  }

  const ranked = [];

  for (const note of notes) {
    const group = byPath.get(note.path);

    if (!group?.length) continue;

    const [best, ...rest] = group.sort(
      (a, b) =>
        comparePassages(a, b) ||
        a.excerpt.passage.range.fromUtf16 - b.excerpt.passage.range.fromUtf16,
    );

    const seen = new Set([best.excerpt.passage.text]);
    const additional: RankedExcerpt[] = [];

    for (const { excerpt } of rest) {
      if (additional.length === 2) break;

      const { text } = excerpt.passage;

      if (!seen.has(text)) {
        seen.add(text);
        additional.push(excerpt);
      }
    }

    ranked.push({ note, best, rest: additional });
  }

  ranked.sort((a, b) => comparePassages(a.best, b.best) || compareSearchNotes(a.note, b.note));

  return ranked.slice(0, 6).map(({ note, best, rest }) => ({
    kind: "text",
    note,
    excerpts: [best.excerpt, ...rest],
  }));
}
