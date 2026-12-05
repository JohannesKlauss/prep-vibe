import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import type { NotePath, Revision } from "./campaign-workspace";
import type { EmbedReference } from "./embed-reference";
import { markdownText } from "./note-document";
import { notePropertiesFromSnapshot, type NoteType } from "./note-properties";
import { projectPfm, resolveBlockAnchor, resolveNoteLink, type NoteContext } from "./pfm";
import { intersects, replaceRanges, type SourceRange } from "./pfm-tree";
import type { BlockTarget } from "./pfm-blocks";

export type EmbedSource = {
  markdown: string;
  context: NoteContext;
  document: ReturnType<typeof projectPfm>;
  revision?: Revision;
};

export type EmbedReadError = "missing-note" | "read-failed";

export type ReadEmbedSource = (
  path: NotePath,
  host: NoteContext,
) => Result.ResultAsync<EmbedSource, EmbedReadError>;

export function embedSource(
  markdown: string,
  context: NoteContext,
  revision?: Revision,
): EmbedSource {
  return { markdown, context, document: projectPfm(markdown, context), revision };
}

function compactText(text: string, maxLength: number) {
  return shortenText(markdownText(text).replace(/\s+/gu, " ").trim(), maxLength);
}

function shortenText(compact: string, maxLength: number) {
  const characters = Array.from(compact);

  return characters.length <= maxLength
    ? compact
    : (characters
        .slice(0, maxLength)
        .join("")
        .replace(/\s+\S*$/u, "") || characters.slice(0, maxLength).join("")) + "…";
}

function targetSource(source: EmbedSource, target: BlockTarget) {
  return source.markdown.slice(target.range.fromUtf16, target.range.toUtf16);
}

export function embedPassages(source: EmbedSource) {
  const { projection, titleHeading } = source.document;

  return projection.passages.targets.flatMap((target) => {
    const { range } = target;

    if (target.kind === "section" && range.fromUtf16 === titleHeading?.range.fromUtf16) {
      return [];
    }

    if (target.kind === "directive") {
      const directive = projection.directives.find(
        ({ opening }) =>
          range.fromUtf16 <= opening.fromUtf16 && opening.fromUtf16 <= target.focusFromUtf16,
      )?.value;

      return directive ? [{ target, label: directive.label, detail: "Custom block" }] : [];
    }

    const paragraph = target.kind === "paragraph";
    const text = targetSource(source, target);
    const label = compactText(paragraph ? text : text.split("\n", 1)[0], 140);

    return label ? [{ target, label, detail: paragraph ? "Paragraph" : "Section" }] : [];
  });
}

function summaryText(source: EmbedSource) {
  const { blocks, passages, literal } = source.document.projection;

  const heading = blocks.find(
    (block) =>
      block.kind === "heading" &&
      compactText(
        source.markdown.slice(block.content.fromUtf16, block.content.toUtf16),
        40,
      ).toLowerCase() === "at a glance",
  );

  const summarySection = passages.targets.find(
    (target) => target.kind === "section" && target.range.fromUtf16 === heading?.range.fromUtf16,
  );

  const paragraphs = passages.targets.flatMap((target) => {
    const { kind, range } = target;

    if (kind !== "paragraph") {
      return [];
    }

    const visible = literal.flatMap((span) =>
      intersects(span, range)
        ? [
            {
              span: {
                fromUtf16: Math.max(span.fromUtf16, range.fromUtf16) - range.fromUtf16,
                toUtf16: Math.min(span.toUtf16, range.toUtf16) - range.fromUtf16,
              },
              replace: () => "",
            },
          ]
        : [],
    );

    const text = compactText(replaceRanges(targetSource(source, target), visible) ?? "", 220);

    return text ? [{ range, text }] : [];
  });

  const authored =
    summarySection &&
    paragraphs.filter(
      ({ range }) =>
        summarySection.range.fromUtf16 < range.fromUtf16 &&
        range.toUtf16 <= summarySection.range.toUtf16,
    );

  const selected = authored?.length ? authored.slice(0, 3) : paragraphs.slice(0, 1);

  return shortenText(selected.map(({ text }) => text).join(" · "), 220);
}

export type NoteSummary = { title: string; noteType: NoteType; text: string };

export const embedUnavailableMessages = {
  "missing-note": "The source note is no longer available.",
  "missing-block": "This passage is no longer in the source note.",
  ambiguous: "More than one passage uses this anchor in the source note.",
  cycle: "This embed would show content that is already being shown.",
  "read-failed": "Prep Vibe couldn’t read the source note.",
  depth: "This embed is nested too deeply to show here.",
};

type EmbedContent =
  | { kind: "summary"; card: NoteSummary }
  | {
      kind: "block";
      document: ReturnType<typeof projectPfm>;
      context: NoteContext;
      range: SourceRange;
      trail: readonly string[];
      title: string;
    }
  | { kind: "unavailable"; reason: keyof typeof embedUnavailableMessages; title?: string };

export async function loadEmbed(
  reference: EmbedReference,
  host: NoteContext,
  trail: readonly string[],
  read: ReadEmbedSource,
): Promise<EmbedContent> {
  const link = resolveNoteLink(host, reference.destination);

  const note =
    link.kind === "campaign-note"
      ? host.campaign.notes.find(({ path }) => path === link.path)
      : undefined;

  const unavailable = (reason: keyof typeof embedUnavailableMessages): EmbedContent => ({
    kind: "unavailable",
    reason,
    title: note?.title,
  });

  if (!note) {
    return unavailable("missing-note");
  }

  const { target } = reference;
  const identity = target.kind === "summary" ? note.path : `${note.path}#${target.anchor}`;

  if (trail.includes(identity)) {
    return unavailable("cycle");
  }

  if (trail.length >= 5) {
    return unavailable("depth");
  }

  try {
    const loaded = await read(note.path, host);

    if (Result.isFailure(loaded)) {
      return unavailable(loaded.error);
    }

    const source = loaded.value;

    if (source.document.projection.failed) {
      return unavailable("read-failed");
    }

    if (target.kind === "summary") {
      return {
        kind: "summary",
        card: {
          title: note.title,
          noteType: notePropertiesFromSnapshot({ markdownLf: source.markdown }).type,
          text: summaryText(source) || "This note has no summary text yet.",
        },
      };
    }

    const resolved = resolveBlockAnchor(source.document.projection.passages, target.anchor);

    if (Result.isFailure(resolved)) {
      return unavailable("ambiguous");
    }

    if (Option.isNone(resolved.value)) {
      return unavailable("missing-block");
    }

    const block = resolved.value.value;

    return {
      kind: "block",
      document: projectPfm(targetSource(source, block), source.context),
      context: source.context,
      range: block.range,
      trail: [...trail, identity],
      title: note.title,
    };
  } catch {
    return unavailable("read-failed");
  }
}
