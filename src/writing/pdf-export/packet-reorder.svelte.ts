import type { NotePath } from "../../workspace/campaign-workspace";
import type { PacketEdit, PacketNote } from "./packet-plan";

type Move = Extract<PacketEdit, { kind: "move" }>;

type Placement = Omit<Move, "kind">;

type Drag = Placement & { list: HTMLUListElement };

type ListDrag = DragEvent & { currentTarget: HTMLUListElement };

function beforeDraggedRow(event: ListDrag, siblings: readonly PacketNote[], path: NotePath) {
  const index = Array.from(event.currentTarget.children).findIndex((row, index) => {
    if (siblings[index].path === path) return false;
    const { top, height } = row.getBoundingClientRect();

    return event.clientY < top + height / 2;
  });

  return siblings[index]?.path;
}

export function reorderPacket(move: (edit: Move) => void) {
  let drag = $state.raw<Drag>();

  function start(event: DragEvent & { currentTarget: HTMLSpanElement }, path: NotePath) {
    const { currentTarget, dataTransfer, clientX, clientY } = event;

    if (!dataTransfer) return;
    const row = currentTarget.closest("li");
    const list = row?.parentElement;

    if (!row || !(list instanceof HTMLUListElement)) return;

    const bounds = row.getBoundingClientRect();
    dataTransfer.effectAllowed = "move";
    dataTransfer.setData("text/plain", path);
    dataTransfer.setDragImage(row, clientX - bounds.left, clientY - bounds.top);
    drag = { path, list, before: path };
  }

  function preview(event: ListDrag, siblings: readonly PacketNote[]) {
    const current = drag;

    if (current?.list !== event.currentTarget) return;

    event.preventDefault();
    event.stopPropagation();

    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";

    const before = beforeDraggedRow(event, siblings, current.path);

    if (current.before !== before) drag = { ...current, before };
  }

  function drop(event: ListDrag) {
    if (drag?.list !== event.currentTarget) return;

    event.preventDefault();
    event.stopPropagation();
    const { path, before } = drag;
    drag = undefined;

    if (path !== before) move({ kind: "move", path, before });
  }

  return {
    get current() {
      return drag;
    },
    start,
    preview,
    drop,
    cancel() {
      drag = undefined;
    },
  };
}

export function keyboardPacketMove(
  event: KeyboardEvent,
  siblings: readonly PacketNote[],
  index: number,
): Move | undefined {
  if (!event.altKey) return;
  const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;

  if (!step || !siblings[index + step]) return;

  return {
    kind: "move",
    path: siblings[index].path,
    before: siblings[step < 0 ? index - 1 : index + 2]?.path,
  };
}
