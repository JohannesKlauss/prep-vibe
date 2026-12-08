import { parse_markdown_svelte } from "@mdsvex/parse";
import { Cursor } from "@mdsvex/parse/cursor";
import type { EmbedSource } from "./embed-content";
import type { BlockTarget } from "../blocks/pfm-blocks";
import { range, walk, type SourceRange } from "../pfm/pfm-tree";

const inlineContainers = new Set([
  "paragraph",
  "heading",
  "emphasis",
  "strong_emphasis",
  "link",
  "image",
  "strikethrough",
  "superscript",
  "subscript",
]);

const textNodes = new Set(["text", "code_span"]);
const breakNodes = new Set(["soft_break", "hard_break"]);

function plainText(markdown: string) {
  const { nodes, source, errors } = parse_markdown_svelte(markdown);
  let text = "";

  if (errors.size) {
    return text;
  }

  walk(new Cursor(nodes, source), (kind, node) => {
    if (textNodes.has(kind)) {
      text += node.text();
    } else if (breakNodes.has(kind)) {
      text += " ";
    }

    return inlineContainers.has(kind);
  });

  return text.replace(/\s+/gu, " ").trim();
}

function shortenText(text: string, length: number) {
  const characters = Array.from(text);

  if (characters.length <= length) {
    return text;
  }

  const excerpt = characters.slice(0, length).join("");

  return (excerpt.replace(/\s+\S*$/u, "") || excerpt) + "…";
}

function sourceText(source: EmbedSource, { fromUtf16, toUtf16 }: SourceRange) {
  return source.markdown.slice(fromUtf16, toUtf16);
}

export function withDefinitions(source: EmbedSource, range: SourceRange) {
  const before = [];
  const after = [];

  for (const definition of source.document.projection.definitions) {
    if (definition.toUtf16 <= range.fromUtf16) {
      before.push(sourceText(source, definition));
    } else if (range.toUtf16 <= definition.fromUtf16) {
      after.push(sourceText(source, definition));
    }
  }

  return [...before, sourceText(source, range), ...after].join("\n\n");
}

function headingText(source: EmbedSource, target: BlockTarget) {
  const heading = source.document.projection.blocks.find(
    (block) => block.kind === "heading" && block.content.fromUtf16 === target.focusFromUtf16,
  );

  return heading && plainText(withDefinitions(source, heading.range));
}

function passageLabel(source: EmbedSource, target: BlockTarget) {
  switch (target.kind) {
    case "directive": {
      const directive = source.document.projection.directives.find(
        ({ title }) => title.fromUtf16 === target.focusFromUtf16,
      );

      return { label: directive?.value.label, detail: "Custom block" };
    }

    case "section":
      return { label: headingText(source, target), detail: "Section" };
    case "paragraph":
      return { label: plainText(withDefinitions(source, target.range)), detail: "Paragraph" };
  }
}

export function embedPassages(source: EmbedSource) {
  const { projection, titleHeading } = source.document;

  return projection.passages.targets.flatMap((target) => {
    if (target.range.fromUtf16 === titleHeading?.range.fromUtf16) {
      return [];
    }

    const { label, detail } = passageLabel(source, target);

    return label ? [{ target, label: shortenText(label, 140), detail }] : [];
  });
}

function proseRanges(source: EmbedSource, section?: BlockTarget) {
  const targets = source.document.projection.passages.targets;

  const scope = section?.range ?? range(0, source.markdown.length);

  return targets.flatMap((target) => {
    const { kind, range } = target;
    const contained = range.fromUtf16 >= scope.fromUtf16 && range.toUtf16 <= scope.toUtf16;

    return kind === "paragraph" && contained ? [range] : [];
  });
}

function collectProse(source: EmbedSource, section?: BlockTarget) {
  const limit = section ? 3 : 1;
  const prose = [];

  for (const range of proseRanges(source, section)) {
    const text = plainText(withDefinitions(source, range));

    if (!text) continue;

    prose.push(text);

    if (prose.length === limit) break;
  }

  return prose;
}

export function embedTitleText(source: EmbedSource, range: SourceRange) {
  return shortenText(plainText(withDefinitions(source, range)), 220);
}

export function embedExcerpt(source: EmbedSource) {
  const section = source.document.projection.passages.targets.find(
    (target) =>
      target.kind === "section" && headingText(source, target)?.toLowerCase() === "at a glance",
  );

  const prose = section && collectProse(source, section);

  return shortenText((prose?.length ? prose : collectProse(source)).join(" · "), 220);
}
