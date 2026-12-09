import { Result } from "@praha/byethrow";
import { projectPfm } from "../../authoring/pfm/pfm";
import type { PfmSourceError } from "../../authoring/pfm/pfm-syntax";
import type { SourceRange } from "../../authoring/pfm/pfm-tree";
import type { Campaign, NotePath, RangeEdit, Snapshot } from "../../workspace/campaign-workspace";
import type { ReferenceOccurrence } from "./note-deletion-contract";

export type SourceReferenceError =
  | { kind: "unreadable-notes"; path: NotePath; cause: PfmSourceError }
  | { kind: "unsafe-reference"; path: NotePath };

type LocatedReference = { range: SourceRange; kind: ReferenceOccurrence["kind"] };

function occurrence(source: Snapshot, { range, kind }: LocatedReference): ReferenceOccurrence {
  return {
    source: source.path,
    kind,
    excerpt: source.markdownLf.slice(range.fromUtf16, range.toUtf16).trim(),
  };
}

export function planReferenceLinks(
  campaign: Campaign,
  target: NotePath,
  source: Snapshot,
  propertyEdits: readonly RangeEdit[] = [],
) {
  const document = projectPfm(source.markdownLf, { campaign, path: source.path });

  return Result.pipe(
    document.referencesTo(target),
    Result.andThen(({ links, definitions, embeds }) =>
      Result.pipe(
        document.planUnlink(
          { links, definitions, embeds, propertyEdits },
          {
            lineEndings: source.lineEndings,
            hasBom: source.hasBom,
            target,
          },
        ),
        Result.map(({ edits, removedDefinitions }) => {
          const references: LocatedReference[] = [
            ...links.map(({ range, form }): LocatedReference => ({
              range,
              kind: form === "reference" ? "reference-link" : "inline-link",
            })),
            ...embeds.map((range): LocatedReference => ({ range, kind: "embed" })),
            ...removedDefinitions.map(({ range }): LocatedReference => ({
              range,
              kind: "reference-definition",
            })),
          ];

          references.sort((a, b) => a.range.fromUtf16 - b.range.fromUtf16);

          return {
            occurrences: references.map((reference) => occurrence(source, reference)),
            changes: edits,
          };
        }),
      ),
    ),
    Result.mapError((cause): SourceReferenceError =>
      cause === "unsafe-reference"
        ? { kind: cause, path: source.path }
        : { kind: "unreadable-notes", path: source.path, cause },
    ),
  );
}
