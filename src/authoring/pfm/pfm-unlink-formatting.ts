import type { ChangeDesc } from "@codemirror/state";
import type { RangeEdit } from "../../workspace/campaign-workspace";
import { needsIntrawordMarker } from "./pfm-serialization";
import { range, type SourceRange, walkPfmSource } from "./pfm-tree";

export type ProjectedSource = { text: string; changes: ChangeDesc };

type Separator = "word" | "tilde" | "code";

type LabelEdge = { separator: Separator; span: SourceRange };

type LabelSyntax = {
  formatting: Set<number>;
  left?: LabelEdge;
  right?: LabelEdge;
};

const inlineStyle = new Map<string, Separator | undefined>([
  ["emphasis", "word"],
  ["strong_emphasis", "word"],
  ["strikethrough", "word"],
  ["subscript", "tilde"],
  ["superscript", undefined],
]);

const verbatim = new Set(["code_span", "html", "image"]);

function recordEdge(syntax: LabelSyntax, edge: LabelEdge, length: number) {
  if (edge.span.fromUtf16 === 0) syntax.left = edge;

  if (edge.span.toUtf16 === length) syntax.right = edge;
}

function labelSyntax(label: string): LabelSyntax {
  const prefix = "x ";
  const syntax: LabelSyntax = { formatting: new Set() };

  function mark(from: number, to: number) {
    for (let at = from; at < to; at += 1) syntax.formatting.add(at - prefix.length);
  }

  walkPfmSource(prefix + label, (kind, cursor) => {
    const separator = kind === "code_span" ? "code" : inlineStyle.get(kind);

    const span = range(cursor.start - prefix.length, cursor.end - prefix.length);

    if (separator) recordEdge(syntax, { separator, span }, label.length);

    if (verbatim.has(kind)) {
      mark(cursor.start, cursor.end);

      return false;
    }

    if (inlineStyle.has(kind)) {
      mark(cursor.start, cursor.value_start);
      mark(cursor.value_end, cursor.end);
    }

    return true;
  });

  return syntax;
}

export function labelEdit(span: SourceRange, insertLf = ""): RangeEdit {
  return { ...span, insertLf, lineEndings: [] };
}

function separator(edge: LabelEdge | undefined, mark: string, neighbor: string | undefined) {
  if (!edge || edge.separator === "code") return "";

  if (!neighbor || mark === "|") return "";

  if ((mark + "|").includes(neighbor)) return "|";

  return edge.separator === "word" && needsIntrawordMarker(neighbor) ? "|" : "";
}

function beforeCharacter(source: string, at: number) {
  return source.slice(Math.max(0, at - 2), at).match(/.$/su)?.[0];
}

function afterCharacter(source: string, at: number) {
  return source.slice(at, at + 2).match(/^./su)?.[0];
}

function neighbors(projected: ProjectedSource, label: SourceRange) {
  const { text, changes } = projected;

  return {
    before: beforeCharacter(text, changes.mapPos(label.fromUtf16)),
    after: afterCharacter(text, changes.mapPos(label.toUtf16)),
  };
}

function pfmSeparators(projected: ProjectedSource, { label, value, syntax }: AuthoredLabel) {
  const { fromUtf16: start, toUtf16: end } = label;
  const { before, after } = neighbors(projected, label);
  const opening = separator(syntax.left, value[0], before);
  const closing = separator(syntax.right, value.at(-1) ?? "", after);
  const edits: RangeEdit[] = [];

  if (opening) edits.push(labelEdit(range(start, start), opening));

  if (closing) edits.push(labelEdit(range(end, end), closing));

  return edits;
}

export type AuthoredLabel = { label: SourceRange; value: string; syntax: LabelSyntax };

export function authoredLabel(source: string, label: SourceRange): AuthoredLabel {
  const value = source.slice(label.fromUtf16, label.toUtf16);

  return { label, value, syntax: labelSyntax(value) };
}

type MarkdownWrapper = {
  label: SourceRange;
  delimiter: string;
};

function markdownWrapper({ label, value, syntax }: AuthoredLabel): MarkdownWrapper | undefined {
  const formatted = [syntax.left, syntax.right].every((edge) => edge?.separator === "word");

  if (!formatted) return;

  const delimiters = /^(_{1,2}|\*{1,2}|~~)(?=\S).+?\1$/u.exec(value);

  if (delimiters) return { label, delimiter: delimiters[1] };
}

function compatibleMarkdown(left: MarkdownWrapper, right: MarkdownWrapper) {
  return (
    left.delimiter.length === right.delimiter.length &&
    (left.delimiter === "~~") === (right.delimiter === "~~")
  );
}

function markdownWrapperChanges(projected: ProjectedSource, wrappers: readonly MarkdownWrapper[]) {
  const first = wrappers[0];
  const last = wrappers.at(-1)!;

  const { before: left, after: right } = neighbors(
    projected,
    range(first.label.fromUtf16, last.label.toUtf16),
  );

  const useAsterisks = /[\p{L}\p{N}]/u.test((left ?? "") + (right ?? ""));
  const delimiter = useAsterisks ? first.delimiter.replace(/_/g, "*") : first.delimiter;

  return wrappers.flatMap(({ label, delimiter: before }, index) => {
    const opening = index === 0 ? delimiter : "";
    const closing = index === wrappers.length - 1 ? delimiter : "";
    const width = before.length;
    const edits: RangeEdit[] = [];

    if (opening !== before)
      edits.push(labelEdit(range(label.fromUtf16, label.fromUtf16 + width), opening));

    if (closing !== before)
      edits.push(labelEdit(range(label.toUtf16 - width, label.toUtf16), closing));

    return edits;
  });
}

function markdownWordMarkers(label: AuthoredLabel, edge: LabelEdge | undefined) {
  if (edge?.separator !== "word") return [];

  const { fromUtf16: from, toUtf16: to } = edge.span;
  const delimited = label.value.slice(from, to);
  const run = /^_{1,2}(?=\S)/.exec(delimited)?.[0];

  if (!run || !delimited.endsWith(run)) return [];

  const start = label.label.fromUtf16 + from;
  const end = label.label.fromUtf16 + to;
  const asterisks = "*".repeat(run.length);

  return [
    labelEdit(range(start, start + run.length), asterisks),
    labelEdit(range(end - run.length, end), asterisks),
  ];
}

function partialMarkdownEmphasis(projected: ProjectedSource, label: AuthoredLabel) {
  const { before = "", after = "" } = neighbors(projected, label.label);
  const left = /[\p{L}\p{N}]/u.test(before) ? label.syntax.left : undefined;
  const right = /[\p{L}\p{N}]/u.test(after) ? label.syntax.right : undefined;

  return [
    ...markdownWordMarkers(label, left),
    ...markdownWordMarkers(
      label,
      right?.span.fromUtf16 === left?.span.fromUtf16 ? undefined : right,
    ),
  ];
}

function joinsPrevious(
  projected: ProjectedSource,
  previous: MarkdownWrapper,
  next: MarkdownWrapper,
) {
  const left = projected.changes.mapPos(previous.label.toUtf16);
  const right = projected.changes.mapPos(next.label.fromUtf16);

  return left === right && compatibleMarkdown(previous, next);
}

function markdownSeparators(projected: ProjectedSource, labels: readonly AuthoredLabel[]) {
  const groups: MarkdownWrapper[][] = [];
  const other: RangeEdit[] = [];
  let group: MarkdownWrapper[] | undefined;

  for (const label of labels) {
    const wrapper = markdownWrapper(label);

    if (!wrapper) {
      group = undefined;
      other.push(...partialMarkdownEmphasis(projected, label));
      continue;
    }

    const previous = group?.at(-1);

    if (previous && joinsPrevious(projected, previous, wrapper)) {
      group?.push(wrapper);
    } else {
      group = [wrapper];
      groups.push(group);
    }
  }

  return [...other, ...groups.flatMap((wrappers) => markdownWrapperChanges(projected, wrappers))];
}

function joinsCode(projected: ProjectedSource, label: AuthoredLabel) {
  const { before, after } = neighbors(projected, label.label);

  return (
    (label.syntax.left?.separator === "code" && before === "\x60") ||
    (label.syntax.right?.separator === "code" && after === "\x60")
  );
}

export function labelFormatting(
  projected: ProjectedSource,
  labels: readonly AuthoredLabel[],
  marked: boolean,
) {
  if (labels.some((label) => joinsCode(projected, label))) return;

  return marked
    ? labels.flatMap((label) => pfmSeparators(projected, label))
    : markdownSeparators(projected, labels);
}
