import { isScalar, visit, type visitor } from "yaml";
import type { YamlNoteProperties } from "../notes/note-properties";
import type { MarkdownDestination } from "../../workspace/campaign-workspace";

type YamlPair = YamlNoteProperties["items"][number];

type PropertyEdit = { from: number; to?: number; insert?: string };

type YamlSource = { header: string; yaml: YamlNoteProperties };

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

function sharedParentAnchor(yaml: YamlNoteProperties, pair: YamlPair) {
  const anchors = parentAnchors(pair);

  if (!anchors.size) return false;

  let shared = false;
  visit(yaml, {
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

function addParent(source: YamlSource, value: string): PropertyEdit | undefined {
  const { header, yaml } = source;
  const map = yaml.srcToken;

  if (!map) return undefined;

  if (map.type === "block-map") {
    return { from: header.length, insert: `${" ".repeat(map.indent)}parent: ${value}\n` };
  }

  const last = yaml.items.at(-1);

  if (!last) return undefined;

  const from = last.value?.range[1] ?? last.key.range[1];

  return { from, insert: `, parent: ${value}` };
}

function parentSyntax(pair: YamlPair) {
  const tokens = pair.srcToken;

  if (!tokens) return undefined;

  const separator = tokens.sep ?? [];
  const colon = separator.find((token) => token.type === "map-value-ind");

  return colon && { pair, tokens, separator, colon };
}

type ParentSyntax = NonNullable<ReturnType<typeof parentSyntax>>;

const keyModifiers = new Set(["explicit-key-ind", "tag", "anchor"]);

function parentKeyStart({ pair, tokens }: ParentSyntax) {
  const modifier = tokens.start.find((token) => keyModifiers.has(token.type));

  return modifier?.offset ?? pair.key.range[0];
}

class ExistingParent {
  readonly #afterColon;
  readonly #range;
  readonly #token;
  readonly #flow;

  constructor(
    private readonly source: YamlSource,
    private readonly syntax: ParentSyntax,
  ) {
    const { pair, colon } = syntax;
    this.#afterColon = colon.offset + 1;
    this.#range = pair.value?.range ?? [this.#afterColon, this.#afterColon, this.#afterColon];
    this.#token = pair.value?.srcToken;
    this.#flow = source.yaml.srcToken?.type === "flow-collection";
  }

  private get pairEnd() {
    const { header } = this.source;
    const end = this.#range[2];

    if (header[end - 1] === "\n") return end;

    const newline = header.indexOf("\n", end);

    return newline < 0 ? header.length : newline + 1;
  }

  private get valueIsInline() {
    const prefix = this.source.header.slice(this.#afterColon, this.#range[0]);

    return this.#token?.type !== "block-scalar" && /^[ \t]*$/.test(prefix);
  }

  private get foldedComment() {
    if (this.#token?.type !== "block-scalar") return "";

    const comment = this.#token.props.find((token) => token.type === "comment");

    return comment && "source" in comment ? ` ${comment.source}` : "";
  }

  replace(value: string): PropertyEdit {
    const [from, to] = this.#range;
    const inline = this.valueIsInline;

    if (inline && from < to) return { from, to, insert: value };

    if (this.#flow) return { from: this.#afterColon, to, insert: ` ${value}` };

    if (inline) return { from: this.#afterColon, insert: ` ${value}` };

    const comments = this.syntax.separator.filter((item) => item.type === "comment");

    const commentLines = comments.map(
      (comment) => `${" ".repeat(comment.indent)}${comment.source}\n`,
    );

    return {
      from: this.#afterColon,
      to: this.pairEnd,
      insert: ` ${value}${this.foldedComment}\n${commentLines.join("")}`,
    };
  }

  private removeFlowPair(): PropertyEdit[] {
    const { pair, tokens } = this.syntax;
    const from = parentKeyStart(this.syntax);
    const end = this.#range[1];
    const precedingComma = tokens.start.find((token) => token.type === "comma");

    const precedingComment = tokens.start.some((token) => token.type === "comment");

    if (precedingComma && !precedingComment) return [{ from: precedingComma.offset, to: end }];

    const items = this.source.yaml.items;
    const following = items[items.indexOf(pair) + 1];
    const comma = following?.srcToken?.start.find((token) => token.type === "comma");

    const property = { from, to: end };

    return comma ? [property, { from: comma.offset, to: comma.offset + 1 }] : [property];
  }

  remove(): PropertyEdit[] {
    if (this.#flow) return this.removeFlowPair();

    const start = parentKeyStart(this.syntax);
    const from = start === 0 ? 0 : this.source.header.lastIndexOf("\n", start - 1) + 1;

    return [{ from, to: this.pairEnd }];
  }
}

function existingParent(source: YamlSource, pair: YamlPair) {
  const syntax = parentSyntax(pair);

  if (!syntax || sharedParentAnchor(source.yaml, pair)) return undefined;

  return new ExistingParent(source, syntax);
}

function parentScalar(destination: MarkdownDestination) {
  // A percent-encoded filename can start with YAML's reserved directive indicator.
  return destination.startsWith("%") ? JSON.stringify(destination) : destination;
}

function parentPair(yaml: YamlNoteProperties) {
  return yaml.items.find(({ key }) => isScalar(key) && key.value === "parent");
}

export function editableRoomParentScalar(yaml: YamlNoteProperties) {
  const pair = parentPair(yaml);

  if (!pair || !isScalar(pair.value)) return;

  if (!sharedParentAnchor(yaml, pair)) return pair.value.srcToken;
}

export function parentPropertyEdits(source: YamlSource, destination?: MarkdownDestination) {
  const pair = parentPair(source.yaml);

  if (!destination) return pair && existingParent(source, pair)?.remove();

  const value = parentScalar(destination);
  const edit = pair ? existingParent(source, pair)?.replace(value) : addParent(source, value);

  return edit && [edit];
}
