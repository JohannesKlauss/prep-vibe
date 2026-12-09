import { Result } from "@praha/byethrow";
import type { Cursor } from "@mdsvex/parse/cursor";
import { projectPfm } from "./pfm";
import { parsePfmSyntax, type PfmSourceError } from "./pfm-syntax";
import { range, type NoteContext, type SourceRange } from "./pfm-tree";

type ReferenceReader =
  | { kind: "literal"; text: string }
  | { kind: "pfm"; tree: Cursor; toSource: (span: SourceRange) => SourceRange };

export function referenceReader(
  markdownLf: string,
  context: NoteContext,
): Result.Result<ReferenceReader, PfmSourceError> {
  const reading = projectPfm(markdownLf, context).readProjection();
  const { content } = reading;

  if (content.kind === "literal") return Result.succeed(content);

  return Result.pipe(
    parsePfmSyntax(content.safeSource, [], { plugins: content.plugins }),
    Result.map((tree) => ({
      kind: "pfm",
      tree,
      toSource: ({ fromUtf16, toUtf16 }) => {
        const offsets = reading.offsets();

        return range(offsets.toSource(fromUtf16, 1), offsets.toSource(toUtf16, -1));
      },
    })),
  );
}
