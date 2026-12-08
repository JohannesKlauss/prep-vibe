import { parse_markdown_svelte } from "@mdsvex/parse";
import { Cursor } from "@mdsvex/parse/cursor";
import MarkdownIt from "markdown-it";
import { Option } from "byenull";
import { projectPfm, type NoteContext } from "../../authoring/pfm/pfm";
import { directiveKinds } from "../../authoring/pfm/pfm-directives";
import { suppressStatTitle } from "../../authoring/blocks/pfm-block-catalog";
import {
  range,
  searchableReadingBlocks,
  walk,
  type Directive,
  type SourceRange,
} from "../../authoring/pfm/pfm-tree";
import {
  sameSearchVersion,
  type RankedExcerpt,
  type SearchPassage,
  type SearchSource,
} from "./note-search";

const markdown = new MarkdownIt();

const inlineContainers = new Set([
  "text",
  "emphasis",
  "strong_emphasis",
  "link",
  "image",
  "strikethrough",
  "superscript",
  "subscript",
  "table_cell",
]);

const textBlocks = new Set<string>(searchableReadingBlocks);

function inlineText(cursor: Cursor) {
  let text = "";

  walk(cursor, (kind, child) => {
    if (kind === "text") {
      text += markdown.utils.unescapeAll(child.text());
    } else if (kind === "code_span") {
      text += child.text();
    } else if (kind.endsWith("break") || kind === "table_cell") {
      text += " ";
    }

    return inlineContainers.has(kind);
  });

  return text;
}

type PassageWriter = (text: string, from: number, to: number) => void;

function searchLabel(cursor: Cursor, directive: Directive | undefined, title?: string) {
  return directive && suppressStatTitle(directive, title) ? "Stat sheet" : inlineText(cursor);
}

function collectMarkdownPassages(
  tree: Cursor,
  directives: ReadonlyMap<number, Directive>,
  title: string | undefined,
  add: PassageWriter,
) {
  walk(tree, (kind, cursor, parent) => {
    if (directiveKinds.has(kind)) {
      return directives.get(cursor.start)?.kind !== "note-embed";
    }

    if (kind === "directive_label") {
      add(searchLabel(cursor, directives.get(parent.start), title), parent.start, parent.end);

      return false;
    }

    if (kind === "code_fence") {
      add(cursor.text(), cursor.start, cursor.end);

      return false;
    }

    if (textBlocks.has(kind)) {
      add(inlineText(cursor), cursor.start, cursor.end);

      return kind === "list_item";
    }

    return true;
  });
}

function visiblePassages(pfm: ReturnType<typeof projectPfm>, context: NoteContext) {
  const passages: { text: string; range: SourceRange }[] = [];
  const reading = pfm.readProjection();
  const { content } = reading;
  const offsets = reading.offsets();

  function add(text: string, from: number, to: number) {
    const visible = text.trim().replace(/\s+/gu, " ");

    if (visible) {
      passages.push({
        text: visible,
        range: range(offsets.toSource(from, 1), offsets.toSource(to, -1)),
      });
    }
  }

  if (content.kind === "literal") {
    for (const match of content.text.matchAll(/[^\n]+/g)) {
      add(match[0], match.index, match.index + match[0].length);
    }

    return passages;
  }

  const { nodes, source } = parse_markdown_svelte(content.safeSource);

  const title =
    context.title ?? context.campaign.notes.find((note) => note.path === context.path)?.title;

  const directives = new Map(
    pfm.projection.directives.map((directive) => [
      offsets.fromSource(directive.range.fromUtf16),
      directive.value,
    ]),
  );

  collectMarkdownPassages(new Cursor(nodes, source), directives, title, add);

  return passages;
}

export function projectSearchPassages(
  source: SearchSource,
  context: NoteContext,
): readonly SearchPassage[] {
  const pfm = source.document ?? projectPfm(source.markdownLf, context);

  return visiblePassages(pfm, context).map((passage) => ({
    ...passage,
    path: source.note.path,
    version: source.version,
  }));
}

export function resolveSearchJump(
  excerpt: RankedExcerpt,
  opened: SearchSource,
  context: NoteContext,
): Option.Option<SourceRange> {
  const { passage } = excerpt;

  if (passage.path !== opened.note.path) return Option.none();

  if (sameSearchVersion(passage.version, opened.version)) return Option.some(passage.range);

  let match: SourceRange | undefined;

  for (const candidate of projectSearchPassages(opened, context)) {
    if (candidate.text !== passage.text) continue;

    if (match) return Option.none();

    match = candidate.range;
  }

  return Option.some(match);
}
