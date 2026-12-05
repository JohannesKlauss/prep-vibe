import {
  range,
  type Directive,
  type FieldRow,
  type PfmProjection,
  type SourceRange,
} from "./pfm-tree";

export function structuredFields(value: Directive) {
  return "reference" in value && value.reference.kind === "fields" ? value.reference : undefined;
}

export function findFieldRow(projection: PfmProjection, from: number, to = from) {
  for (const { value } of projection.directives) {
    const row = structuredFields(value)?.rows.find(
      ({ label, value }) => label.fromUtf16 <= from && to <= value.toUtf16,
    );

    if (row) {
      return row;
    }
  }
}

export function fieldPartAt(projection: PfmProjection, position: number) {
  const row = findFieldRow(projection, position);

  if (row) {
    return position <= row.label.toUtf16 ? row.key : row.value;
  }
}

export function fieldGapAt(projection: PfmProjection, position: number) {
  const row = findFieldRow(projection, position);

  if (!row) {
    return undefined;
  }

  const visibleStart = visibleValueStart(projection, row.value);

  return row.key.toUtf16 <= position && position <= visibleStart
    ? range(row.key.toUtf16, visibleStart)
    : undefined;
}

export function fieldValueEndsAt(projection: PfmProjection, row: FieldRow, position: number) {
  const end = row.value.toUtf16;

  return (
    end <= position ||
    projection.inline.some(
      ({ content, range }) => content.toUtf16 === position && range.toUtf16 === end,
    )
  );
}

function visibleValueStart(projection: PfmProjection, value: SourceRange) {
  const start = projection.inline.reduce(
    (start, inline) =>
      inline.range.fromUtf16 === start && inline.range.toUtf16 <= value.toUtf16
        ? inline.content.fromUtf16
        : start,
    value.fromUtf16,
  );

  const escape = projection.escapes.find(({ fromUtf16 }) => fromUtf16 === start);

  return escape?.toUtf16 ?? start;
}
