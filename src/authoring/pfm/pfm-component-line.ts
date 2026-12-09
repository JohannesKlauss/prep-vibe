import type { Cursor } from "@mdsvex/parse/cursor";
import { kind_to_string } from "@mdsvex/parse/utils";
import { wholeStandaloneLine } from "./note-protection";
import { range, type SourceRange } from "./pfm-tree";

type ListPlacement = { item: number; tight: boolean; opensItem: boolean };

export type ComponentLine = {
  range: SourceRange;
  list?: ListPlacement;
};

function firstChildStart(cursor: Cursor) {
  const index = cursor.index;

  if (!cursor.goto_first_child()) return cursor.end;

  const start = cursor.start;
  cursor.move_to(index);

  return start;
}

function readContainer(cursor: Cursor) {
  const kind = kind_to_string(cursor.kind);

  return {
    kind,
    node: cursor.index,
    start: cursor.start,
    // The first parsed child starts after the authored list leader and task marker.
    content: kind === "list_item" ? firstChildStart(cursor) : cursor.start,
    tight: cursor.meta()?.tight === true,
  };
}

type LineContainer = ReturnType<typeof readContainer>;

function lineContainers(cursor: Cursor) {
  const index = cursor.index;
  const containers: LineContainer[] = [];

  while (cursor.goto_parent()) {
    containers.push(readContainer(cursor));
  }

  cursor.move_to(index);

  return containers;
}

function prefixEnd(prefix: string, from: number, offset: number, container: LineContainer) {
  if (container.kind === "block_quote") {
    const marker = /^[ \t]*>[ \t]?/.exec(prefix.slice(offset));

    return offset + (marker?.[0].length ?? 0);
  }

  if (container.kind !== "list_item" || container.start < from) return offset;

  const start = container.start - from;
  const content = container.content - from;

  if (start < offset || content > prefix.length) return;

  return prefix.slice(offset, start).trim() ? undefined : content;
}

function onlyContainerMarkup(prefix: string, from: number, containers: readonly LineContainer[]) {
  let offset = 0;

  for (const container of [...containers].reverse()) {
    const next = prefixEnd(prefix, from, offset, container);

    if (next === undefined) return false;

    offset = next;
  }

  return !prefix.slice(offset).trim();
}

function listPlacement(containers: readonly LineContainer[], from: number) {
  const [item, list] = containers;

  if (item?.kind === "list_item" && list?.kind === "list")
    return { item: item.node, tight: list.tight, opensItem: item.start >= from };
}

export function readComponentLine(cursor: Cursor): ComponentLine | undefined {
  const { source, start, end } = cursor;
  const from = start === 0 ? 0 : source.lastIndexOf("\n", start - 1) + 1;
  const containers = lineContainers(cursor);
  const span = { from: start, to: end };

  const line = wholeStandaloneLine(source, span, (prefix) =>
    onlyContainerMarkup(prefix, from, containers),
  );

  if (line === span) return;

  return {
    range: range(line.from, line.to),
    list: listPlacement(containers, from),
  };
}
