import { tick } from "svelte";
import type { NotePath } from "./campaign-workspace";

export function roomParentChooser() {
  let room = $state<NotePath>();
  let restoreFocus: (() => void) | undefined;

  function open(path: NotePath, focus: () => void) {
    room = path;
    restoreFocus = focus;
  }

  function close(focus = true) {
    const restore = restoreFocus;
    room = undefined;
    restoreFocus = undefined;

    if (focus && restore) void tick().then(restore);
  }

  return {
    open,
    close,
    get room() {
      return room;
    },
  };
}
