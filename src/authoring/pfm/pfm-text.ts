import { reader_text, SourceTextSource } from "@mdsvex/parse";
import type { Cursor } from "@mdsvex/parse/cursor";
import { suppressStatTitle } from "../blocks/pfm-block-catalog";
import type { PfmContent, PfmRegion } from "./pfm-content-regions";
import { range, searchableReadingBlocks, walk, type Directive, type SourceRange } from "./pfm-tree";

const inlineContainers = new Set([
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

export type PfmPassage = { text: string; range: SourceRange };

const destinations = new Set(["link", "image"]);

function readsLiterally(kind: string, region: PfmRegion | undefined, literalDestinations: boolean) {
  return region?.kind === "literal" || (literalDestinations && destinations.has(kind));
}

function inlineFragment(kind: string, cursor: Cursor, source: SourceTextSource) {
  switch (kind) {
    case "text":
      return reader_text(cursor.buffer, source, cursor.index, undefined);
    case "code_span":
      return cursor.text();
    default:
      return kind.endsWith("break") || kind === "table_cell" ? " " : "";
  }
}

export function pfmPassages(markdownLf: string, { tree, regions }: PfmContent, title?: string) {
  const passages: PfmPassage[] = [];
  const textSource = new SourceTextSource(tree.source);

  function add(text: string, from: number, to: number) {
    const visible = text.trim().replace(/\s+/gu, " ");

    if (visible) passages.push({ text: visible, range: range(from, to) });
  }

  function inlineText(cursor: Cursor, literalDestinations = false) {
    let text = "";

    walk(cursor, (kind, child) => {
      const current = regions.get(child.index);

      if (current?.kind === "field-label") {
        text += markdownLf.slice(current.content.fromUtf16, current.content.toUtf16);

        return false;
      }

      if (readsLiterally(kind, current, literalDestinations)) {
        text += markdownLf.slice(child.start, child.end);

        return false;
      }

      text += inlineFragment(kind, child, textSource);

      return inlineContainers.has(kind);
    });

    return text;
  }

  const directives = new Map<number, Directive>();

  function appendTextBlock(kind: string, cursor: Cursor) {
    if (kind === "code_fence") {
      add(cursor.text(), cursor.start, cursor.end);

      return false;
    }

    if (textBlocks.has(kind)) {
      add(inlineText(cursor), cursor.start, cursor.end);

      return kind === "list_item";
    }

    return true;
  }

  function appendLabel(cursor: Cursor, parent: SourceRange) {
    const directive = directives.get(parent.fromUtf16);

    const text =
      directive && suppressStatTitle(directive, title) ? "Stat sheet" : inlineText(cursor, true);

    add(text, parent.fromUtf16, parent.toUtf16);
  }

  walk(tree, (kind, cursor, parent) => {
    const current = regions.get(cursor.index);

    switch (current?.kind) {
      case "directive": {
        const { value } = current.block;

        if (value.kind === "random-table" && value.state === "complete") {
          add(value.table.name, cursor.start, cursor.end);
        }

        directives.set(cursor.start, value);

        return true;
      }

      case "component":
      case "comment":
      case "definition":
        return false;
      case "label":
        appendLabel(cursor, range(parent.start, parent.end));

        return false;
      case "literal":
        add(markdownLf.slice(cursor.start, cursor.end), cursor.start, cursor.end);

        return false;
      default:
        return appendTextBlock(kind, cursor);
    }
  });

  return passages;
}

export function textInRange(passages: readonly PfmPassage[], span: SourceRange) {
  const texts = passages.flatMap(({ range, text }) =>
    span.fromUtf16 <= range.fromUtf16 && range.toUtf16 <= span.toUtf16 ? [text] : [],
  );

  return texts.join(" ");
}
