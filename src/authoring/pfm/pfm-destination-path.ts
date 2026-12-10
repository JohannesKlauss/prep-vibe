import type { Cursor } from "@mdsvex/parse/cursor";
import { range } from "./pfm-tree";

const escapable = /[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~]/;

function markdownPath(source: string, start: number, destination: string) {
  let end = start;

  for (const character of destination) {
    if (character === "#") break;

    if (source[end] === "\\" && escapable.test(character)) end++;

    if (!source.startsWith(character, end)) return;

    end += character.length;
  }

  return range(start, end);
}

export function markdownDestinationPath(cursor: Cursor, afterOpener: number, destination: string) {
  const suffix = cursor.source.slice(afterOpener, cursor.end);
  const leading = /^\s*<?/.exec(suffix)?.[0] ?? "";

  return markdownPath(cursor.source, afterOpener + leading.length, destination);
}

const htmlAttribute = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/dg;
const leafArgument = /([\w:-]+)\s*=\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\s,)]+))/dgs;

export function componentDestinationPath(
  cursor: Cursor,
  kind: "html" | "directive_leaf",
  key: "destination" | "note",
  destination: string,
) {
  const from = kind === "html" ? cursor.start : cursor.value_end + 2;
  const attributes = cursor.source.slice(from, cursor.end);
  const syntax = kind === "html" ? htmlAttribute : leafArgument;

  for (const match of attributes.matchAll(syntax)) {
    const [, name, doubleQuoted, singleQuoted, plain] = match;
    const value = doubleQuoted ?? singleQuoted ?? plain;
    const span = match.indices?.[2] ?? match.indices?.[3] ?? match.indices?.[4];

    if (name !== key || value !== destination || !span) continue;

    const hash = destination.indexOf("#");
    const [start, end] = span;

    return range(from + start, from + (hash === -1 ? end : start + hash));
  }
}
