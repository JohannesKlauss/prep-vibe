import { parse_markdown_svelte } from "@mdsvex/parse";
import { Cursor } from "@mdsvex/parse/cursor";
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { replaceRanges, type SourceRange } from "./pfm-tree";

export class PfmSourceError extends ErrorFactory({
  name: "PfmSourceError",
  fields: ErrorFactory.fields<{ reason: "invalid-concealed-ranges" | "unreadable-source" }>(),
  message: ({ reason }) =>
    reason === "invalid-concealed-ranges"
      ? "Invalid concealed PFM ranges"
      : "Unreadable PFM source",
}) {}

// These nodes can represent source syntax whose default runtime rendering is
// inappropriate for campaign notes. A second parse checks the reader's input.
export const literalKinds = new Set([
  "html",
  "html_comment",
  "mustache",
  "svelte_tag",
  "svelte_block",
  "svelte_branch",
  "frontmatter",
  "import_statement",
  "footnote_reference",
  "footnote_definition",
]);

export function maskConcealedSource(markdownLf: string, protectedRanges: readonly SourceRange[]) {
  const masked = replaceRanges(
    markdownLf,
    protectedRanges.map((span) => ({
      span,
      replace: (text) => text.replace(/[^\n]/g, " "),
    })),
  );

  return masked === undefined
    ? Result.fail(new PfmSourceError({ reason: "invalid-concealed-ranges" }))
    : Result.succeed(masked);
}

const parseMaskedSource = Result.fn({
  try: (markdown: string) => parse_markdown_svelte(markdown),
  catch: (cause) => new PfmSourceError({ reason: "unreadable-source", cause }),
});

export function parsePfmSyntax(markdownLf: string, protectedRanges: readonly SourceRange[]) {
  return Result.pipe(
    maskConcealedSource(markdownLf, protectedRanges),
    Result.andThen(parseMaskedSource),
    Result.andThen(({ nodes, source, errors }) =>
      errors.size
        ? Result.fail(new PfmSourceError({ reason: "unreadable-source", cause: errors }))
        : Result.succeed(new Cursor(nodes, source)),
    ),
  );
}
