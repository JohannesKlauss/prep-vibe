import { isScalar } from "yaml";
import type { readYamlProperties } from "./note-properties";

type YamlProperties = NonNullable<ReturnType<typeof readYamlProperties>>;

type YamlPair = YamlProperties["items"][number];

type PropertyEdit = { from: number; to?: number; insert?: string };

function addParent(
  header: string,
  properties: YamlProperties,
  value: string,
): PropertyEdit | undefined {
  const map = properties.srcToken;

  if (map?.type === "block-map") {
    return { from: header.length, insert: `${" ".repeat(map.indent)}parent: ${value}\n` };
  }

  if (map?.type === "flow-collection") {
    const last = properties.items.at(-1);
    const from = last?.value?.range[1] ?? last?.key.range[1];

    if (from !== undefined) return { from, insert: `, parent: ${value}` };
  }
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

function replaceParentValue(
  header: string,
  pair: YamlPair,
  value: string,
  afterColon: number,
  flow: boolean,
): PropertyEdit {
  const range = pair.value?.range;
  const from = range?.[0] ?? afterColon;
  const to = range?.[1] ?? afterColon;
  const prefix = header.slice(afterColon, from);
  const inline = /^[ \t]*$/.test(prefix) && pair.value?.srcToken?.type !== "block-scalar";

  if (inline && from < to) return { from, to, insert: value };

  if (flow) return { from: afterColon, to, insert: ` ${value}` };

  if (inline && !pair.value?.srcToken) return { from: afterColon, insert: ` ${value}` };

  return { from: afterColon, to: endOfPair(header, range?.[2] ?? to), insert: ` ${value}\n` };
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

  const colon = pair.srcToken?.sep?.find((token) => token.type === "map-value-ind");

  if (!colon) return undefined;

  const afterColon = colon.offset + 1;
  const flow = properties.srcToken?.type === "flow-collection";

  if (value) return replaceParentValue(header, pair, value, afterColon, flow);

  const range = pair.value?.range;

  if (flow) return flowPairRemoval(properties, pair, range?.[1] ?? afterColon);

  return removeBlockPair(header, pair, endOfPair(header, range?.[2] ?? afterColon));
}
