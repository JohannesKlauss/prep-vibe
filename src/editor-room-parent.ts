import { Decoration, WidgetType, type EditorView } from "@codemirror/view";

export type MountRoomParent = (target: HTMLElement) => () => void;

const cleanup = new WeakMap<HTMLElement, () => void>();

class RoomParentWidget extends WidgetType {
  constructor(private readonly mount: MountRoomParent) {
    super();
  }

  eq(other: RoomParentWidget) {
    return this.mount === other.mount;
  }

  toDOM(view: EditorView) {
    const host = view.dom.ownerDocument.createElement("div");
    host.className = "room-parent-widget";
    cleanup.set(host, this.mount(host));

    return host;
  }

  destroy(host: HTMLElement) {
    cleanup.get(host)?.();
    cleanup.delete(host);
  }
}

export function roomParentWidget(mount: MountRoomParent, position: number, afterTitle: boolean) {
  return Decoration.widget({
    widget: new RoomParentWidget(mount),
    block: true,
    side: afterTitle ? 1 : -1,
  }).range(position);
}
