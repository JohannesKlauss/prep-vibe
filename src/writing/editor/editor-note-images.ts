import { StateField, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { Result } from "@praha/byethrow";
import { mount, unmount } from "svelte";
import { intersects } from "../../authoring/pfm/pfm-tree";
import { parseImageDestination } from "../../campaign/images/image-destination";
import type {
  NoteImageRef,
  NoteImageStore,
  WorkspaceHandle,
} from "../../workspace/campaign-workspace";
import NoteImage from "../NoteImage.svelte";
import { readPfmDocument } from "./editor-pfm-state";

const components = new WeakMap<HTMLElement, ReturnType<typeof NoteImage>>();

class NoteImageWidget extends WidgetType {
  constructor(
    private readonly image: NoteImageRef,
    private readonly alt: string,
    private readonly workspace: WorkspaceHandle,
    private readonly store: NoteImageStore,
  ) {
    super();
  }

  eq(other: NoteImageWidget) {
    return (
      this.image.file === other.image.file &&
      this.image.note === other.image.note &&
      this.alt === other.alt &&
      this.workspace === other.workspace &&
      this.store === other.store
    );
  }

  toDOM(view: EditorView) {
    const node = view.dom.ownerDocument.createElement("div");

    const component = mount(NoteImage, {
      target: node,
      props: {
        image: this.image,
        alt: this.alt,
        workspace: this.workspace,
        store: this.store,
        editSource() {
          view.dispatch({ selection: { anchor: view.posAtDOM(node) + 2 }, scrollIntoView: true });
          view.focus();
        },
      },
    });

    components.set(node, component);

    return node;
  }

  destroy(node: HTMLElement) {
    const component = components.get(node);

    if (component) void unmount(component);
  }
}

export function editorNoteImages(store: () => NoteImageStore) {
  function decorations(state: EditorState) {
    const document = readPfmDocument(state);
    const bindings = document.readBindings();

    if (Result.isFailure(bindings)) return Decoration.none;

    const { path, campaign } = document.context;
    const { from, to } = state.selection.main;
    const selection = { fromUtf16: from, toUtf16: to };

    return Decoration.set(
      bindings.value.flatMap((binding) => {
        if (binding.kind !== "image" || intersects(binding.range, selection)) return [];

        const image = parseImageDestination(path, binding.destination);

        if (
          !image ||
          document.protection.ranges.some((range) => intersects(binding.range, range))
        ) {
          return [];
        }

        const widget = new NoteImageWidget(image, binding.alt, campaign.workspace, store());

        return [
          Decoration.replace({ widget, block: true, inclusive: false }).range(
            binding.range.fromUtf16,
            binding.range.toUtf16,
          ),
        ];
      }),
      true,
    );
  }

  const field = StateField.define({
    create: decorations,
    update(value, transaction) {
      return transaction.selection ||
        readPfmDocument(transaction.startState) !== readPfmDocument(transaction.state)
        ? decorations(transaction.state)
        : value;
    },
    provide: (field) => EditorView.decorations.from(field),
  });

  return [field, EditorView.atomicRanges.of((view) => view.state.field(field))];
}
