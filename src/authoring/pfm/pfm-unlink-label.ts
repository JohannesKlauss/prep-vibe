import { Text } from "@codemirror/state";
import type { Cursor } from "@mdsvex/parse/cursor";
import { Result } from "@praha/byethrow";
import type { NotePath, RangeEdit } from "../../workspace/campaign-workspace";
import {
  applySourceEditStep,
  mayDecodeDifferently,
  offsetsAfterReopen,
  reopenedText,
  type SourceText,
} from "../../drafts/source-edits";
import { readPfmContent, type PfmContent } from "./pfm-content-regions";
import { matchesPfmMeaning, meaningOf, type PfmMeaning } from "./pfm-meaning";
import { wholeStandaloneLine } from "./note-protection";
import { pfmReferencesTo, type PfmDefinition, type PfmLink } from "./pfm-references";
import {
  intersects,
  range,
  readEmptyListMarker,
  replaceRanges,
  walk,
  type NoteContext,
  type SourceRange,
} from "./pfm-tree";

function deleteRange(span: SourceRange): RangeEdit {
  return { ...span, insertLf: "", lineEndings: [] };
}

function orderedEdits(edits: RangeEdit[]) {
  return edits.sort((a, b) => a.fromUtf16 - b.fromUtf16);
}

function wrapperEdits({ range: outer, label }: PfmLink): RangeEdit[] {
  return label
    ? [
        deleteRange(range(outer.fromUtf16, label.fromUtf16)),
        deleteRange(range(label.toUtf16, outer.toUtf16)),
      ]
    : [];
}

function matchesMeaning(markdown: string, context: NoteContext, expected: PfmMeaning) {
  const after = readPfmContent(markdown, context);

  return Result.isSuccess(after) && matchesPfmMeaning(meaningOf(markdown, after.value), expected);
}

type UnlinkedMeaning = { staged: PfmMeaning; reopened: PfmMeaning };

function preservesReopenedMeaning(
  snapshot: SourceText,
  context: NoteContext,
  expected: UnlinkedMeaning,
) {
  const reopened = reopenedText(snapshot);

  if (reopened === undefined) return false;

  if (reopened === snapshot.markdownLf && expected.reopened === expected.staged) return true;

  return matchesMeaning(reopened, context, expected.reopened);
}

function rewrittenSource({ source, reopen }: UnlinkDocument, edits: readonly RangeEdit[]) {
  if (reopen) {
    const format = { markdownLf: source, hasBom: reopen.hasBom, lineEndings: reopen.lineEndings };

    return applySourceEditStep(format, { changes: edits });
  }

  const markdownLf = replaceRanges(
    source,
    edits.map((span) => ({ span, replace: () => span.insertLf })),
  );

  if (markdownLf === undefined) return;

  if (markdownLf.startsWith("\uFEFF") && !source.startsWith("\uFEFF")) return;

  return { markdownLf, lineEndings: [] };
}

function safeWrappers(
  source: string,
  edits: readonly RangeEdit[],
  protectedRanges: readonly SourceRange[],
) {
  return edits.every(
    (edit) =>
      !source.slice(edit.fromUtf16, edit.toUtf16).includes("\n") &&
      protectedRanges.every((hidden) => !intersects(hidden, edit)),
  );
}

export type PfmUnlinkPlan = {
  edits: readonly RangeEdit[];
  links: readonly PfmLink[];
  embeds: readonly SourceRange[];
  removedDefinitions: readonly PfmDefinition[];
  verifies: (snapshot: SourceText) => boolean;
};

type UnlinkRequest = ReturnType<typeof pfmReferencesTo>;

function removableDefinitions(
  definitions: readonly PfmDefinition[],
  preservesMeaning: (entries: readonly PfmDefinition[]) => boolean,
) {
  if (!definitions.length || preservesMeaning(definitions)) return definitions;

  const accepted: PfmDefinition[] = [];

  // Keep the earliest effective definition when duplicates have the same meaning.
  for (const definition of [...definitions].reverse()) {
    accepted.push(definition);

    if (!preservesMeaning(accepted)) accepted.pop();
  }

  return accepted;
}

export type UnlinkReopen = Pick<SourceText, "lineEndings" | "hasBom">;

export type UnlinkDocument = {
  source: string;
  content: PfmContent;
  context: NoteContext;
  protectedRanges: readonly SourceRange[];
  target: NotePath;
  reopen?: UnlinkReopen;
};

type DecodedDocument = {
  markdown: string;
  content: PfmContent;
  offset: ReturnType<typeof offsetsAfterReopen>;
  embeds: readonly SourceRange[];
};

function decodeOriginal(document: UnlinkDocument, request: UnlinkRequest) {
  const { source, context, reopen, target } = document;

  if (!reopen) return Result.succeed(undefined);

  const authored = { markdownLf: source, lineEndings: reopen.lineEndings, hasBom: reopen.hasBom };

  if (!mayDecodeDifferently(authored)) return Result.succeed(undefined);

  const markdown = reopenedText(authored);

  if (markdown === source) return Result.succeed(undefined);

  if (markdown === undefined) return Result.fail("unsafe-reference" as const);

  return Result.pipe(
    readPfmContent(markdown, context),
    Result.andThen((content) => {
      const { links, embeds } = pfmReferencesTo(content.regions, context, target);
      const offset = offsetsAfterReopen(authored);
      const sameTargets = links.length === request.links.length;

      return sameTargets && includesReopenedEmbeds(offset, request.embeds, embeds)
        ? Result.succeed({ markdown, content, offset, embeds })
        : Result.fail("unsafe-reference" as const);
    }),
    Result.mapError(() => "unsafe-reference" as const),
  );
}

function linksByOpening(content: PfmContent) {
  const byStart = new Map<number, PfmLink>();

  for (const region of content.regions.values()) {
    if (region.kind === "link") byStart.set(region.range.fromUtf16, region);
  }

  return byStart;
}

function matchesReopenedLink(match: PfmLink, link: PfmLink, end: number) {
  const sameDestination = match.form === link.form && match.destination === link.destination;

  return match.label && match.range.toUtf16 === end && sameDestination;
}

function reopenedLinks({ content, offset }: DecodedDocument, links: readonly PfmLink[]) {
  const byStart = linksByOpening(content);
  const matches: PfmLink[] = [];

  for (const link of links) {
    const match = byStart.get(offset(link.range.fromUtf16));

    if (!match || !matchesReopenedLink(match, link, offset(link.range.toUtf16))) return;

    matches.push(match);
  }

  return matches;
}

function includesReopenedEmbeds(
  offset: DecodedDocument["offset"],
  authored: readonly SourceRange[],
  reopened: readonly SourceRange[],
) {
  return reopened.every((span) =>
    authored.some(
      ({ fromUtf16, toUtf16 }) =>
        span.fromUtf16 === offset(fromUtf16) && span.toUtf16 === offset(toUtf16),
    ),
  );
}

function unlinkedMeaning(
  document: UnlinkDocument,
  { links, embeds }: UnlinkRequest,
  decoded: DecodedDocument | undefined,
): UnlinkedMeaning | undefined {
  const staged = meaningOf(document.source, document.content, { links, embeds });

  if (!decoded) return { staged, reopened: staged };

  const matches = reopenedLinks(decoded, links);

  if (!matches) return;

  return {
    staged,
    reopened: meaningOf(decoded.markdown, decoded.content, {
      links: matches,
      embeds: decoded.embeds,
    }),
  };
}

function definitionCandidates(document: UnlinkDocument, definitions: readonly PfmDefinition[]) {
  return definitions.filter((definition) =>
    document.protectedRanges.every((hidden) => !intersects(hidden, definition.range)),
  );
}

function validateWrappers(document: UnlinkDocument, links: readonly PfmLink[]) {
  if (links.some((link) => !link.label)) {
    return Result.fail("unsafe-reference" as const);
  }

  const edits = orderedEdits(links.flatMap(wrapperEdits));

  return safeWrappers(document.source, edits, document.protectedRanges)
    ? Result.succeed(edits)
    : Result.fail("unsafe-reference" as const);
}

function outsideProtection(document: UnlinkDocument, span: SourceRange) {
  return document.protectedRanges.every((hidden) => !intersects(hidden, span));
}

function unprotectedEmbeds(document: UnlinkDocument, embeds: readonly SourceRange[]) {
  return embeds.every((embed) => outsideProtection(document, embed))
    ? Result.succeed()
    : Result.fail("unsafe-reference" as const);
}

function embedSeparators({ source, reopen }: UnlinkDocument, embeds: readonly SourceRange[]) {
  const doc = Text.of(source.split("\n"));

  return embeds.map((span): RangeEdit => {
    const consumesEnding = source[span.toUtf16 - 1] === "\n";
    const before = doc.lineAt(span.fromUtf16).number - 2;
    const last = doc.lineAt(span.toUtf16).number - 1 - Number(consumesEnding);
    const ending = reopen?.lineEndings[last] ?? "lf";
    const joinsOnDisk = reopen?.lineEndings[before] === "cr" && ending === "lf";

    if (!consumesEnding && !joinsOnDisk) return deleteRange(span);

    // Keep two breaks if removing the embed would join a retained CR and LF on disk.
    const expandedEnding = consumesEnding ? "crlf" : "cr";
    const separator = joinsOnDisk ? expandedEnding : ending;

    return { ...span, insertLf: "\n", lineEndings: [separator] };
  });
}

type VerifyEdits = (edits: readonly RangeEdit[]) => boolean;

function emptyListLine(prefix: string) {
  return /^[ \t]*(?:>[ \t]*)*$/.test(prefix);
}

function embedEditAt(cursor: Cursor, lines: ReadonlyMap<number, RangeEdit>) {
  const edit = lines.get(cursor.start);

  return edit?.toUtf16 === cursor.end ? edit : undefined;
}

function itemOpening(item: Cursor, lines: ReadonlyMap<number, RangeEdit>) {
  const root = item.index;
  const embeds: RangeEdit[] = [];
  let following: number | undefined;

  for (const index of item.children()) {
    item.move_to(index);
    const edit = embedEditAt(item, lines);

    if (!edit) {
      following = item.start;
      break;
    }

    embeds.push(edit);
  }

  item.move_to(root);

  return { embeds, following };
}

function listContinuationGaps(source: string, embeds: readonly RangeEdit[], following: number) {
  return embeds.every(({ toUtf16 }, index) => {
    const end = embeds[index + 1]?.fromUtf16 ?? following;

    return source.slice(toUtf16, end).split("\n").every(emptyListLine);
  });
}

function keepListLeader(document: UnlinkDocument, item: Cursor, lines: Map<number, RangeEdit>) {
  const { source } = document;
  const { embeds, following } = itemOpening(item, lines);
  const first = embeds[0];

  if (!first || following === undefined) return;

  if (!readEmptyListMarker(source.slice(item.start, first.fromUtf16))) return;

  const removal = range(first.fromUtf16, following);

  if (!listContinuationGaps(source, embeds, following) || !outsideProtection(document, removal))
    return;

  for (const { fromUtf16 } of embeds) lines.delete(fromUtf16);

  lines.set(first.fromUtf16, deleteRange(removal));
}

function removeListEmbedLines(document: UnlinkDocument, edits: readonly RangeEdit[]) {
  const lines = new Map(edits.map((edit) => [edit.fromUtf16, edit]));

  walk(document.content.tree, (kind, cursor, parent) => {
    if (kind === "list_item") keepListLeader(document, cursor, lines);

    if (parent.kind !== "list_item" || !parent.tightList) return true;

    const edit = embedEditAt(cursor, lines);

    if (!edit) return true;

    const span = { from: edit.fromUtf16, to: edit.toUtf16 };
    const expanded = wholeStandaloneLine(document.source, span, emptyListLine);

    if (expanded === span) return false;

    const line = range(expanded.from, expanded.to);

    if (outsideProtection(document, line)) lines.set(cursor.start, deleteRange(line));

    return false;
  });

  return [...lines.values()];
}

function requiredEdits(
  document: UnlinkDocument,
  embeds: readonly SourceRange[],
  wrappers: readonly RangeEdit[],
  verifies: VerifyEdits,
) {
  const removal = orderedEdits([...wrappers, ...embeds.map(deleteRange)]);

  if (!removal.length || verifies(removal)) return Result.succeed(removal);

  if (!embeds.length) return Result.fail("unsafe-reference" as const);

  const separators = embedSeparators(document, embeds);
  const separated = orderedEdits([...wrappers, ...separators]);

  if (verifies(separated)) return Result.succeed(separated);

  const withoutEmbedLines = orderedEdits([
    ...wrappers,
    ...removeListEmbedLines(document, separators),
  ]);

  return verifies(withoutEmbedLines)
    ? Result.succeed(withoutEmbedLines)
    : Result.fail("unsafe-reference" as const);
}

function cleanupVerifier(
  document: UnlinkDocument,
  request: UnlinkRequest,
  decoded: DecodedDocument | undefined,
) {
  let expected: UnlinkedMeaning | undefined;

  return (snapshot: SourceText) => {
    expected ??= unlinkedMeaning(document, request, decoded);

    return Boolean(
      expected &&
      matchesMeaning(snapshot.markdownLf, document.context, expected.staged) &&
      (!document.reopen || preservesReopenedMeaning(snapshot, document.context, expected)),
    );
  };
}

function preserveBindings(
  document: UnlinkDocument,
  request: UnlinkRequest,
  wrappers: readonly RangeEdit[],
  decoded: DecodedDocument | undefined,
): Result.Result<PfmUnlinkPlan, "unsafe-reference"> {
  const { links, embeds, definitions } = request;
  const verifies = cleanupVerifier(document, request, decoded);

  function verifiesEdits(edits: readonly RangeEdit[]) {
    const rewritten = rewrittenSource(document, edits);

    return !!rewritten && verifies(rewritten);
  }

  return Result.pipe(
    requiredEdits(document, embeds, wrappers, verifiesEdits),
    Result.map((required) => {
      function editsFor(entries: readonly PfmDefinition[]) {
        return orderedEdits([...required, ...entries.map(({ range }) => deleteRange(range))]);
      }

      const candidates = definitionCandidates(document, definitions);

      const removedDefinitions = removableDefinitions(candidates, (entries) =>
        verifiesEdits(editsFor(entries)),
      );

      return { edits: editsFor(removedDefinitions), links, embeds, removedDefinitions, verifies };
    }),
  );
}

export function planUnlink(
  document: UnlinkDocument,
): Result.Result<PfmUnlinkPlan, "unsafe-reference"> {
  const { content, context, target } = document;
  const request = pfmReferencesTo(content.regions, context, target);

  return Result.pipe(
    validateWrappers(document, request.links),
    Result.andThrough(() => unprotectedEmbeds(document, request.embeds)),
    Result.andThen((wrappers) =>
      Result.pipe(
        decodeOriginal(document, request),
        Result.andThen((decoded) => preserveBindings(document, request, wrappers, decoded)),
      ),
    ),
  );
}
