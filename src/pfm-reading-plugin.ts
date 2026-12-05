import type { NodeHandler, ParsePlugin } from "@mdsvex/parse";
import type { RichBlockKind } from "./pfm-block-catalog";

type ParseNode = Parameters<NodeHandler["parse"]>[0];

type ReadingDecoration =
  | { kind: "embed-preview"; label: string }
  | { kind: "task"; markerFrom: number }
  | { kind: "fields"; layout: "stat-sheet" | "info-box"; count: number }
  | { kind: "heading"; layout: RichBlockKind; repeatsTitle: boolean };

function directive(node: ParseNode, name: string, args: Record<string, string> = {}) {
  node.type = "directive_container";
  node.attrs.name = name;
  node.attrs.args = args;
}

function readFieldNodes(list: ParseNode) {
  const rows = [];

  for (let item = list.first_child; item; item = item.next) {
    const paragraph = item.first_child?.type === "paragraph" ? item.first_child : undefined;
    const label = (paragraph ?? item).first_child;

    if (paragraph?.next) {
      return undefined;
    }

    if (label?.type !== "strong_emphasis") {
      return undefined;
    }

    rows.push({ item, paragraph, label });
  }

  return rows;
}

function markEmbed(node: ParseNode, tag: "span" | "div", label: string) {
  node
    .wrap_from("html", {
      tag,
      attributes: { "data-note-block": "", "data-note-block-label": label },
    })
    .close();
}

export function readingPlugin(decorations: ReadonlyMap<number, ReadingDecoration>): ParsePlugin {
  const hasEmbeds = Array.from(decorations.values()).some(({ kind }) => kind === "embed-preview");

  function at(node: ParseNode) {
    const start = node.position?.start.offset;

    return start === undefined ? undefined : decorations.get(start);
  }

  return {
    paragraph: {
      parse(node) {
        if (!hasEmbeds) return;

        return () => {
          if (node.pending) return;

          for (let child = node.first_child; child;) {
            const next = child.next;
            const preview = at(child);

            if (child.type === "text" && preview?.kind === "embed-preview") {
              markEmbed(child, "span", preview.label);
            }

            child = next;
          }
        };
      },
    },
    directive_leaf: {
      parse(node) {
        const preview = at(node);

        if (preview?.kind === "embed-preview") {
          return () => markEmbed(node, "div", preview.label);
        }
      },
    },
    list_item: {
      parse(node) {
        const task = at(node);

        if (task?.kind === "task") {
          node.attrs["data-marker"] = task.markerFrom;
        }
      },
    },
    directive_container: {
      parse(node) {
        const heading = at(node);

        if (heading?.kind === "heading") {
          node.attrs.args = { layout: heading.layout, repeatsTitle: String(heading.repeatsTitle) };
        }
      },
    },
    list: {
      parse(node) {
        const fields = at(node);

        if (fields?.kind !== "fields") {
          return;
        }

        return () => {
          const rows = readFieldNodes(node);

          if (!rows || rows.length !== fields.count) {
            return;
          }

          directive(node, "PrepVibeFields", { layout: fields.layout });

          for (const { item, paragraph, label } of rows) {
            if (paragraph) {
              directive(item, "PrepVibeFieldGroup");
            }

            directive(paragraph ?? item, "PrepVibeField");
            label.type = "directive_label";
          }
        };
      },
    },
  };
}

export type { ReadingDecoration };
