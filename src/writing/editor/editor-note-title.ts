import { Decoration, WidgetType, type EditorView } from "@codemirror/view";

export type MountNoteTitle = (target: HTMLElement) => () => void;

const cleanup = new WeakMap<HTMLElement, () => void>();

class NoteTitleWidget extends WidgetType {
  constructor(private readonly mount: MountNoteTitle) {
    super();
  }

  eq(other: NoteTitleWidget) {
    return this.mount === other.mount;
  }

  toDOM(view: EditorView) {
    const host = view.dom.ownerDocument.createElement("div");
    host.className = "note-heading note-title note-document-title";
    cleanup.set(host, this.mount(host));

    return host;
  }

  destroy(host: HTMLElement) {
    cleanup.get(host)?.();
    cleanup.delete(host);
  }
}

export function noteTitleWidget(mount: MountNoteTitle, position: number) {
  return Decoration.widget({
    widget: new NoteTitleWidget(mount),
    block: true,
    side: -2,
  }).range(position);
}
