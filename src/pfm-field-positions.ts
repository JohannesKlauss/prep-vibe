import {
  range,
  visibleInlineStart,
  type Directive,
  type FieldRow,
  type PfmProjection,
} from "./pfm-tree";

export function structuredFields(value: Directive) {
  return "reference" in value && value.reference.kind === "fields" ? value.reference : undefined;
}

export function findField(projection: PfmProjection, from: number, to = from) {
  for (const { value } of projection.directives) {
    const fields = structuredFields(value);

    if (!fields) {
      continue;
    }

    const { rows } = fields;

    const index = rows.findIndex(
      ({ label, value }) => label.fromUtf16 <= from && to <= value.toUtf16,
    );

    if (index >= 0) {
      return { kind: value.kind, row: rows[index], rows, index };
    }
  }
}

export function fieldPartAt(projection: PfmProjection, position: number) {
  const row = findField(projection, position)?.row;

  if (row) {
    return position <= row.label.toUtf16 ? row.key : row.value;
  }
}

export function fieldGapAt(projection: PfmProjection, position: number) {
  const row = findField(projection, position)?.row;

  if (!row) {
    return undefined;
  }

  const visibleStart = visibleInlineStart(projection, row.value);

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
