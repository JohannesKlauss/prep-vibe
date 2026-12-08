import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import type { NotePath, Revision } from "../../workspace/campaign-workspace";
import type { EmbedReference } from "./embed-reference";
import { embedExcerpt, embedPassages, embedTitleText, withDefinitions } from "./embed-excerpt";
import { notePropertiesFromSnapshot, type NoteType } from "../../campaign/notes/note-properties";
import { projectPfm, resolveBlockAnchor, resolveNoteLink, type NoteContext } from "../pfm/pfm";
import type { BlockTarget, BlockAnchor } from "../blocks/pfm-blocks";
import type { SourceRange } from "../pfm/pfm-tree";

export { embedPassages };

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

export type NoteSummary = { title: string; noteType: NoteType; text: string };

export const embedUnavailableMessages = {
  "missing-note": "The source note is no longer available.",
  "missing-block": "This passage is no longer in the source note.",
  ambiguous: "More than one passage uses this anchor in the source note.",
  cycle: "This embed would show content that is already being shown.",
  "read-failed": "Prep Vibe couldn’t read the source note.",
  depth: "This embed is nested too deeply to show here.",
};

type Unavailable = {
  kind: "unavailable";
  reason: keyof typeof embedUnavailableMessages;
  title?: string;
};

type LinkedBlock = {
  kind: "block";
  document: ReturnType<typeof projectPfm>;
  context: NoteContext;
  range: SourceRange;
  trail: readonly string[];
  title: string;
};

type EmbedContent = { kind: "summary"; card: NoteSummary } | LinkedBlock | Unavailable;

function blockContent(
  source: EmbedSource,
  block: BlockTarget,
  trail: readonly string[],
  title: string,
): LinkedBlock {
  const { range } = block;
  const context = { ...source.context, title };

  return {
    kind: "block",
    document: projectPfm(withDefinitions(source, range), context),
    context,
    range,
    trail,
    title,
  };
}

function loadLinkedBlock(
  source: EmbedSource,
  anchor: BlockAnchor,
  title: string,
  trail: readonly string[],
): LinkedBlock | Unavailable {
  const resolved = resolveBlockAnchor(source.document.projection.passages, anchor);

  if (Result.isFailure(resolved)) {
    return { kind: "unavailable", reason: "ambiguous", title };
  }

  return Option.isSome(resolved.value)
    ? blockContent(source, resolved.value.value, trail, title)
    : { kind: "unavailable", reason: "missing-block", title };
}

function embedTitle(source: EmbedSource, fallback: string) {
  const title = source.document.titleHeading;

  return title?.level === 1 ? embedTitleText(source, title.range) || fallback : fallback;
}

function sourceContent(
  source: EmbedSource,
  target: EmbedReference["target"],
  fallbackTitle: string,
  trail: readonly string[],
): EmbedContent {
  if (source.document.projection.failed) {
    return { kind: "unavailable", reason: "read-failed", title: fallbackTitle };
  }

  const title = embedTitle(source, fallbackTitle);

  if (target.kind === "block") {
    return loadLinkedBlock(source, target.anchor, title, trail);
  }

  return {
    kind: "summary",
    card: {
      title,
      noteType: notePropertiesFromSnapshot({ markdownLf: source.markdown }).type,
      text: embedExcerpt(source) || "This note has no summary text yet.",
    },
  };
}

type EmbedReadPlan = { path: NotePath; title: string; trail: readonly string[] };

function planEmbedRead(
  reference: EmbedReference,
  host: NoteContext,
  trail: readonly string[],
): Result.Result<EmbedReadPlan, Unavailable> {
  const link = resolveNoteLink(host, reference.destination);

  if (link.kind !== "campaign-note") {
    return Result.fail({ kind: "unavailable", reason: "missing-note" });
  }

  const title = host.campaign.notes.find(({ path }) => path === link.path)?.title ?? link.path;
  const { target } = reference;
  const identity = target.kind === "summary" ? link.path : `${link.path}#${target.anchor}`;

  if (trail.includes(identity)) {
    return Result.fail({ kind: "unavailable", reason: "cycle", title });
  }

  if (trail.length >= 5) {
    return Result.fail({ kind: "unavailable", reason: "depth", title });
  }

  return Result.succeed({ path: link.path, title, trail: [...trail, identity] });
}

export async function loadEmbed(
  reference: EmbedReference,
  host: NoteContext,
  trail: readonly string[],
  read: ReadEmbedSource,
): Promise<EmbedContent> {
  const plan = planEmbedRead(reference, host, trail);

  if (Result.isFailure(plan)) return plan.error;

  const { path, title, trail: nextTrail } = plan.value;

  try {
    const source = await read(path, host);

    return Result.isSuccess(source)
      ? sourceContent(source.value, reference.target, title, nextTrail)
      : { kind: "unavailable", reason: source.error, title };
  } catch {
    return { kind: "unavailable", reason: "read-failed", title };
  }
}
