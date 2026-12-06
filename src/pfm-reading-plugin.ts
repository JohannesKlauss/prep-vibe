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

export function readingPlugin(decorations: ReadonlyMap<number, ReadingDecoration>): ParsePlugin {
  function at(node: ParseNode) {
    const start = node.position?.start.offset;

    return start === undefined ? undefined : decorations.get(start);
  }

  return {
    directive_leaf: {
      parse(node) {
        const preview = at(node);

        if (preview?.kind === "embed-preview") {
          return () =>
            node
              .wrap_from("html", {
                tag: "div",
                attributes: { "data-note-block": "", "data-note-block-label": preview.label },
              })
              .close();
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

            const row = paragraph ?? item;

            const searchPassage =
              row.attrs["data-search-passage"] || item.attrs["data-search-passage"];

            directive(row, "PrepVibeField", searchPassage ? { searchPassage: "true" } : {});
            label.type = "directive_label";
          }
        };
      },
    },
  };
}

export type { ReadingDecoration };

export function searchPassageMarker(offset: number): ParsePlugin {
  function mark(node: ParseNode) {
    if (node.position?.start.offset === offset) {
      node.attrs["data-search-passage"] = true;
    }
  }

  function wrap(node: ParseNode) {
    if (node.position?.start.offset === offset) {
      return () =>
        node
          .wrap_from("html", {
            tag: "div",
            attributes: { "data-search-passage": "wrapper" },
          })
          .close();
    }
  }

  return {
    name: "prep-vibe-search-passage",
    heading: { parse: mark },
    paragraph: { parse: mark },
    list_item: { parse: mark },
    table_header: { parse: mark },
    table_row: { parse: mark },
    code_fence: { parse: wrap },
    directive_container: { parse: wrap },
    directive_leaf: { parse: wrap },
  };
}
