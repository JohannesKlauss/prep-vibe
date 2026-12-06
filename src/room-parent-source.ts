import { isScalar, visit, type visitor } from "yaml";
import type { readYamlProperties } from "./note-properties";

type YamlProperties = NonNullable<ReturnType<typeof readYamlProperties>>;

type YamlPair = YamlProperties["items"][number];

type PropertyEdit = { from: number; to?: number; insert?: string };

function parentAnchors(pair: YamlPair) {
  const anchors = new Set<string>();

  const collectAnchor = {
    Value(_key, node) {
      if (node.anchor) anchors.add(node.anchor);
    },
  } satisfies visitor;

  visit(pair.key, collectAnchor);
  visit(pair.value, collectAnchor);

  return anchors;
}

function sharedParentAnchor(properties: YamlProperties, pair: YamlPair) {
  const anchors = parentAnchors(pair);

  if (!anchors.size) return false;

  let shared = false;
  visit(properties, {
    Pair(_key, candidate) {
      if (candidate === pair) return visit.SKIP;
    },
    Alias(_key, alias) {
      if (anchors.has(alias.source)) {
        shared = true;

        return visit.BREAK;
      }
    },
  });

  return shared;
}

function addParent(
  header: string,
  properties: YamlProperties,
  value: string,
): PropertyEdit | undefined {
  const map = properties.srcToken;

  if (!map) return undefined;

  if (map.type === "block-map") {
    return { from: header.length, insert: `${" ".repeat(map.indent)}parent: ${value}\n` };
  }

  const last = properties.items.at(-1);

  if (!last) return undefined;

  const from = last.value?.range[1] ?? last.key.range[1];

  return { from, insert: `, parent: ${value}` };
}

function flowPairRemoval(
  properties: YamlProperties,
  pair: YamlPair,
  valueEnd: number,
): PropertyEdit {
  const precedingComma = pair.srcToken?.start.find((token) => token.type === "comma");

  if (precedingComma) return { from: precedingComma.offset, to: valueEnd };

  const following = properties.items[properties.items.indexOf(pair) + 1];
  const comma = following?.srcToken?.start.find((token) => token.type === "comma");

  return { from: pair.key.range[0], to: comma ? comma.offset + 1 : valueEnd };
}

function endOfPair(header: string, end: number) {
  if (header[end - 1] === "\n") return end;

  const newline = header.indexOf("\n", end);

  return newline < 0 ? header.length : newline + 1;
}

function removeBlockPair(header: string, pair: YamlPair, to: number): PropertyEdit {
  const explicitKey = pair.srcToken?.start.find((token) => token.type === "explicit-key-ind");
  const key = explicitKey?.offset ?? pair.key.range[0];

  return { from: key === 0 ? 0 : header.lastIndexOf("\n", key - 1) + 1, to };
}

type ParentPairSource = {
  pair: YamlPair;
  afterColon: number;
  range: readonly [number, number, number];
  flow: boolean;
};

function parentPairSource(
  pair: YamlPair,
  properties: YamlProperties,
): ParentPairSource | undefined {
  const colon = pair.srcToken?.sep?.find((token) => token.type === "map-value-ind");

  if (!colon) return undefined;

  const afterColon = colon.offset + 1;
  const range = pair.value?.range ?? [afterColon, afterColon, afterColon];

  return { pair, afterColon, range, flow: properties.srcToken?.type === "flow-collection" };
}

function foldedComment(pair: YamlPair) {
  const token = pair.value?.srcToken;

  const comment =
    token?.type === "block-scalar" && token.props.find((item) => item.type === "comment");

  return comment && "source" in comment ? ` ${comment.source}` : "";
}

function replaceMultilineValue(
  header: string,
  source: ParentPairSource,
  value: string,
): PropertyEdit {
  const { pair, afterColon, range } = source;
  const comments = pair.srcToken?.sep?.filter((item) => item.type === "comment") ?? [];

  const commentLines = comments.map(
    (comment) => `${" ".repeat(comment.indent)}${comment.source}\n`,
  );

  return {
    from: afterColon,
    to: endOfPair(header, range[2]),
    insert: ` ${value}${foldedComment(pair)}\n${commentLines.join("")}`,
  };
}

function replaceParentValue(header: string, source: ParentPairSource, value: string): PropertyEdit {
  const { pair, afterColon, range, flow } = source;
  const [from, to] = range;
  const prefix = header.slice(afterColon, from);
  const inline = /^[ \t]*$/.test(prefix);
  const token = pair.value?.srcToken;

  if (token?.type === "block-scalar") return replaceMultilineValue(header, source, value);

  if (inline && from < to) return { from, to, insert: value };

  if (flow) return { from: afterColon, to, insert: ` ${value}` };

  if (inline && !token) return { from: afterColon, insert: ` ${value}` };

  return replaceMultilineValue(header, source, value);
}

function removeParent(header: string, properties: YamlProperties, source: ParentPairSource) {
  const { pair, range, flow } = source;

  return flow
    ? flowPairRemoval(properties, pair, range[1])
    : removeBlockPair(header, pair, endOfPair(header, range[2]));
}

export function parentPropertyEdit(
  header: string,
  properties: YamlProperties,
  destination?: string,
): PropertyEdit | undefined {
  const pair = properties.items.find(({ key }) => isScalar(key) && key.value === "parent");
  // A percent-encoded filename can start with YAML's reserved directive indicator.
  const value = destination?.startsWith("%") ? JSON.stringify(destination) : destination;

  if (!pair) return value ? addParent(header, properties, value) : undefined;

  const source = parentPairSource(pair, properties);

  if (!source || sharedParentAnchor(properties, pair)) return undefined;

  return value
    ? replaceParentValue(header, source, value)
    : removeParent(header, properties, source);
}
