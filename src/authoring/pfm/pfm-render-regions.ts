import type { NodeHandler, ParsePlugin } from "@mdsvex/parse";
import { noteLinkDataAttributes } from "../note-links/note-destination";
import type { NotePath } from "../../workspace/campaign-workspace";
import type { PfmContent, PfmRegion } from "./pfm-content-regions";
import { literalKinds } from "./pfm-syntax";
import type { BlockPreview, DirectiveSpan } from "./pfm-tree";

type ParseNode = Parameters<NodeHandler["parse"]>[0];

function replaceNode(node: ParseNode, name: string, args: Record<string, string>) {
  node.type = "directive_leaf";
  node.attrs.name = name;
  node.attrs.args = args;
}

function renderComponent(
  node: ParseNode,
  { block }: Extract<PfmRegion, { kind: "component" | "directive" }>,
  label: string | undefined,
) {
  const { value } = block;

  if (value.kind === "note-embed") {
    const { destination, target } = value.embed;
    const args = { destination, previewLabel: label ?? value.label };

    if (target.kind === "block") replaceNode(node, "NoteEmbed", { ...args, anchor: target.anchor });
    else replaceNode(node, "NoteEmbed", args);

    return;
  }

  if (value.kind === "npc-stat-block") {
    replaceNode(node, "NpcStatBlock", { note: value.destination, heading: value.label });
  }
}

function renderDirective(node: ParseNode, { value, range }: DirectiveSpan, source: string) {
  if (value.kind !== "random-table") return;

  const { fromUtf16, toUtf16 } = range;

  if (value.state === "starter") {
    replaceNode(node, "PfmLiteral", { text: source.slice(fromUtf16, toUtf16) });

    return;
  }

  replaceNode(node, "RandomTable", { fromUtf16: String(fromUtf16) });
}

function readRange(node: ParseNode) {
  const position = node.position;

  if (position?.end) {
    return { start: position.start.offset, end: position.end.offset };
  }
}

export function renderPfmRegions(
  source: string,
  content: PfmContent,
  previews: readonly BlockPreview[],
  path: NotePath,
): ParsePlugin {
  const regions = new Map(
    [...content.regions.values()].map((region) => [region.range.fromUtf16, region]),
  );

  const labels = new Map(
    previews.flatMap((preview) =>
      "label" in preview ? [[preview.range.fromUtf16, preview.label] as const] : [],
    ),
  );

  function exactRegion(span: NonNullable<ReturnType<typeof readRange>>) {
    const region = regions.get(span.start);

    return region?.range.toUtf16 === span.end ? region : undefined;
  }

  function sanitize(node: ParseNode) {
    const span = readRange(node);

    if (!span) return;

    const region = exactRegion(span);

    if (region?.kind === "component") {
      renderComponent(node, region, labels.get(span.start));

      return;
    }

    if (region?.kind === "directive" && node.type === "directive_container") {
      renderDirective(node, region.block, source);

      return;
    }

    replaceNode(node, "PfmLiteral", { text: source.slice(span.start, span.end) });
  }

  function renderFieldLabel(node: ParseNode) {
    const span = readRange(node);

    if (!span) return;

    const region = exactRegion(span);

    if (region?.kind !== "field-label") return;

    const { fromUtf16, toUtf16 } = region.content;

    for (let child = node.first_child; child; child = node.first_child) child.remove();

    node.append("text", source.slice(fromUtf16, toUtf16));
  }

  function inLiteralLabel(node: ParseNode) {
    for (let ancestor = node.parent; ancestor; ancestor = ancestor.parent) {
      if (ancestor.type === "directive_label") return true;
    }

    return false;
  }

  function renderUse(node: ParseNode) {
    const span = readRange(node);

    if (!span) return;

    const region = exactRegion(span);

    if (region?.kind === "literal" || inLiteralLabel(node)) {
      sanitize(node);

      return;
    }

    if (region?.kind !== "link") return;

    Object.assign(node.attrs, noteLinkDataAttributes(path, region.target));
  }

  return {
    name: "prep-vibe-content-regions",
    sequential: true,
    ...Object.fromEntries(
      [...literalKinds, "directive_container", "directive_inline", "directive_leaf"].flatMap(
        (kind) =>
          kind === "html_comment"
            ? []
            : [[kind, { parse: (node: ParseNode) => () => sanitize(node) }]],
      ),
    ),
    strong_emphasis: { parse: (node) => () => renderFieldLabel(node) },
    link: { parse: (node) => () => renderUse(node) },
    image: { parse: (node) => () => renderUse(node) },
  };
}
