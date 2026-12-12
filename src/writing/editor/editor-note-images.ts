import { StateEffect, StateField, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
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

type ImageFile = NoteImageRef["file"];

type ImageHeights = ReadonlyMap<ImageFile, number>;

type ImageLayout = { heights: ImageHeights; decorations: DecorationSet };

type MountedImage = { component: ReturnType<typeof NoteImage>; size: ResizeObserver };

const imageHeightMeasured = StateEffect.define<{ file: ImageFile; height: number }>();
const mounted = new WeakMap<HTMLElement, MountedImage>();

class NoteImageWidget extends WidgetType {
  constructor(
    private readonly image: NoteImageRef,
    private readonly alt: string,
    private readonly workspace: WorkspaceHandle,
    private readonly store: NoteImageStore,
    private readonly height: number,
  ) {
    super();
  }

  get estimatedHeight() {
    return this.height;
  }

  private sameImage(other: NoteImageWidget) {
    return (
      this.image.file === other.image.file &&
      this.image.note === other.image.note &&
      this.alt === other.alt &&
      this.workspace === other.workspace &&
      this.store === other.store
    );
  }

  eq(other: NoteImageWidget) {
    return this.height === other.height && this.sameImage(other);
  }

  updateDOM(_node: HTMLElement, _view: EditorView, previous: this) {
    return this.sameImage(previous);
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

    let lastHeight = this.height;

    const size = new ResizeObserver(
      ([
        {
          contentRect: { height, width },
        },
      ]) => {
        if (!width || height === lastHeight) return;

        lastHeight = height;
        view.dispatch({ effects: imageHeightMeasured.of({ file: this.image.file, height }) });
      },
    );

    size.observe(node);
    mounted.set(node, { component, size });

    return node;
  }

  destroy(node: HTMLElement) {
    const image = mounted.get(node);

    if (image) {
      image.size.disconnect();
      void unmount(image.component);
    }
  }
}

export function editorNoteImages(store: () => NoteImageStore) {
  function decorations(state: EditorState, heights: ImageHeights) {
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

        const height = heights.get(image.file) ?? -1;
        const widget = new NoteImageWidget(image, binding.alt, campaign.workspace, store(), height);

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

  const field = StateField.define<ImageLayout>({
    create(state) {
      const heights: ImageHeights = new Map();

      return { heights, decorations: decorations(state, heights) };
    },
    update(value, transaction) {
      const measured = transaction.effects.find((effect) => effect.is(imageHeightMeasured));
      let { heights } = value;

      if (measured && heights.get(measured.value.file) !== measured.value.height) {
        heights = new Map(heights).set(measured.value.file, measured.value.height);
      }

      return heights !== value.heights ||
        transaction.selection ||
        readPfmDocument(transaction.startState) !== readPfmDocument(transaction.state)
        ? { heights, decorations: decorations(transaction.state, heights) }
        : value;
    },
    provide: (field) => EditorView.decorations.from(field, ({ decorations }) => decorations),
  });

  return [field, EditorView.atomicRanges.of((view) => view.state.field(field).decorations)];
}
