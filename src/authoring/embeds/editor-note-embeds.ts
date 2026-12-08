import { StateField, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { mount, unmount } from "svelte";
import NoteEmbed from "./NoteEmbed.svelte";
import type { EmbedReference } from "./embed-reference";
import { noteContext, readPfmProjection } from "../../writing/editor/editor-pfm-state";
import type { NoteContext } from "../pfm/pfm";
import { touchesSelection } from "../../writing/editor/editor-projection";
import { readerContext, type ReaderContext } from "../../writing/reader/reader-context";
import type { EmbedWorkspace } from "./embed-workspace";

const components = new WeakMap<HTMLElement, ReturnType<typeof NoteEmbed>>();

class LinkedNoteWidget extends WidgetType {
  constructor(
    private readonly reference: EmbedReference,
    private readonly host: NoteContext,
    private readonly embeds: EmbedWorkspace,
  ) {
    super();
  }

  eq(other: LinkedNoteWidget) {
    return (
      this.host === other.host &&
      this.reference.destination === other.reference.destination &&
      this.anchor() === other.anchor()
    );
  }

  private anchor() {
    return this.reference.target.kind === "block" ? this.reference.target.anchor : undefined;
  }

  toDOM(view: EditorView) {
    const node = view.dom.ownerDocument.createElement("div");

    const context: ReaderContext = {
      workspace: this.embeds.workspace(),
      embeds: this.embeds,
      note: this.host,
      canToggleTasks: false,
      toggleTask: () => {},
    };

    const component = mount(NoteEmbed, {
      target: node,
      context: new Map([[readerContext, context]]),
      props: { destination: this.reference.destination, anchor: this.anchor() },
    });

    components.set(node, component);

    return node;
  }

  destroy(node: HTMLElement) {
    const component = components.get(node);

    if (component) void unmount(component);
  }
}

export function editorNoteEmbeds(embeds: EmbedWorkspace) {
  function decorations(state: EditorState) {
    const host = state.facet(noteContext);

    if (!host) return Decoration.none;

    return Decoration.set(
      readPfmProjection(state).directives.flatMap(({ value, opening }) => {
        if (value.kind !== "note-embed" || touchesSelection(state.selection.main, opening)) {
          return [];
        }

        const widget = new LinkedNoteWidget(value.embed, host, embeds);

        return [
          Decoration.replace({ widget, block: true }).range(opening.fromUtf16, opening.toUtf16),
        ];
      }),
      true,
    );
  }

  const field = StateField.define({
    create: decorations,
    update(value, transaction) {
      return transaction.docChanged ||
        transaction.selection ||
        transaction.startState.facet(noteContext) !== transaction.state.facet(noteContext)
        ? decorations(transaction.state)
        : value;
    },
    provide: (field) => EditorView.decorations.from(field),
  });

  return [field, EditorView.atomicRanges.of((view) => view.state.field(field))];
}
