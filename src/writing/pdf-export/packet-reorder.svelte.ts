import type { NotePath } from "../../workspace/campaign-workspace";
import type { PacketEdit, PacketNote } from "./packet-plan";

type Move = Extract<PacketEdit, { kind: "move" }>;

type Slot = { path: NotePath; midpoint: number };

type Drag = {
  path: NotePath;
  list: HTMLUListElement;
  slots: readonly Slot[];
  entryBefore?: NotePath;
  before?: NotePath;
  afterVisible?: NotePath;
};

type ListDrag = DragEvent & { currentTarget: HTMLUListElement };

function afterLastVisible(visible: readonly NotePath[], siblings: readonly PacketNote[]) {
  const last = siblings.findIndex(({ path }) => path === visible.at(-1));

  return siblings[last + 1]?.path;
}

function dropSlots(list: HTMLUListElement, visible: readonly NotePath[], path: NotePath): Slot[] {
  const origin = list.getBoundingClientRect().top;

  return Array.from(list.children).flatMap((element, index) => {
    if (visible[index] === path) return [];

    const { top, height } = element.getBoundingClientRect();

    return [{ path: visible[index], midpoint: top - origin + height / 2 }];
  });
}

export function reorderPacket(move: (edit: Move) => void) {
  let drag = $state.raw<Drag>();

  function start(
    event: DragEvent & { currentTarget: HTMLSpanElement },
    path: NotePath,
    visible: readonly NotePath[],
    siblings: readonly PacketNote[],
  ) {
    const { currentTarget, dataTransfer, clientX, clientY } = event;

    if (!dataTransfer) return;

    const row = currentTarget.closest("li");
    const list = row?.parentElement;

    if (!row || !(list instanceof HTMLUListElement)) return;

    const bounds = row.getBoundingClientRect();
    const entryBefore = visible[visible.indexOf(path) + 1];
    dataTransfer.effectAllowed = "move";
    dataTransfer.setData("text/plain", path);
    dataTransfer.setDragImage(row, clientX - bounds.left, clientY - bounds.top);
    drag = {
      path,
      list,
      slots: dropSlots(list, visible, path),
      entryBefore,
      before: entryBefore,
      afterVisible: afterLastVisible(visible, siblings),
    };
  }

  function preview(event: ListDrag) {
    const current = drag;

    if (current?.list !== event.currentTarget) return;

    event.preventDefault();
    event.stopPropagation();

    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";

    const position = event.clientY - current.list.getBoundingClientRect().top;
    const before = current.slots.find(({ midpoint }) => position < midpoint)?.path;

    if (current.before !== before) drag = { ...current, before };
  }

  function drop(event: ListDrag) {
    if (drag?.list !== event.currentTarget) return;

    event.preventDefault();
    event.stopPropagation();
    const { path, before, entryBefore, afterVisible } = drag;
    drag = undefined;

    if (before !== entryBefore) move({ kind: "move", path, before: before ?? afterVisible });
  }

  function order(paths: readonly NotePath[], current: Drag | undefined) {
    if (!current || !paths.includes(current.path)) return;

    const before = current.before === undefined ? paths.length : paths.indexOf(current.before);

    return new Map(
      paths.map((path, index) => [path, path === current.path ? 2 * before - 1 : 2 * index]),
    );
  }

  return {
    get current() {
      return drag;
    },
    start,
    preview,
    drop,
    order,
    cancel() {
      drag = undefined;
    },
  };
}

export function keyboardPacketMove(
  event: KeyboardEvent,
  visible: readonly NotePath[],
  siblings: readonly PacketNote[],
  index: number,
): Move | undefined {
  if (!event.altKey) return;
  const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;

  if (!step || !visible[index + step]) return;

  return {
    kind: "move",
    path: visible[index],
    before: visible[step < 0 ? index - 1 : index + 2] ?? afterLastVisible(visible, siblings),
  };
}
