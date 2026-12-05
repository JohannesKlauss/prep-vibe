import { tick } from "svelte";

type RailHost = {
  readonly available: boolean;
  readonly toggleBlocked: boolean;
  focusDocument(options: FocusOptions): void;
};

export function writingRail(id: string, host: RailHost) {
  const viewport = window.matchMedia("(width < 840px)");
  let compact = $state(viewport.matches);
  let railOpen = $state(!viewport.matches);
  let toggleButton: HTMLButtonElement | undefined;

  function hasFocus() {
    return document.getElementById(id)?.contains(document.activeElement);
  }

  function reset() {
    railOpen = !compact;
  }

  function adjust() {
    const railHadFocus = hasFocus();
    compact = viewport.matches;
    reset();

    if (compact && railHadFocus) void tick().then(() => toggleButton?.focus());
  }

  function close() {
    railOpen = false;

    if (compact) {
      toggleButton?.focus();
    } else if (hasFocus()) {
      host.focusDocument({ preventScroll: true });
    }
  }

  function toggle() {
    if (!host.available || host.toggleBlocked) return;

    if (railOpen) {
      close();
    } else {
      railOpen = true;

      if (compact) toggleButton?.focus({ preventScroll: true });
    }
  }

  function watchViewport() {
    viewport.addEventListener("change", adjust);

    return () => viewport.removeEventListener("change", adjust);
  }

  return {
    get compact() {
      return compact;
    },
    get open() {
      return railOpen;
    },
    set open(value: boolean) {
      railOpen = value;
    },
    get overlayVisible() {
      return compact && railOpen;
    },
    set toggleButton(button: HTMLButtonElement | undefined) {
      toggleButton = button;
    },
    get toggleButton() {
      return toggleButton;
    },
    hasFocus,
    reset,
    close,
    toggle,
    watchViewport,
  };
}
