export type PreviewTrigger =
  | { kind: "pointer"; line: number }
  | { kind: "keyboard"; focus: HTMLElement };

export type PreviewRequest = { link: HTMLElement; trigger: PreviewTrigger };

type PreviewHost = {
  card: () => HTMLElement | undefined;
  show: (request: PreviewRequest, isCurrent: () => boolean) => void;
  hide: () => void;
};

const anchorSelector = "[data-note-path], [data-note-missing]";
const hoverDelay = 250;
const leaveDelay = 220;

function includes(element: HTMLElement | undefined, target: EventTarget | null) {
  return target instanceof Node && element?.contains(target);
}

function closestLink(target: EventTarget | null) {
  const element = target instanceof Node ? target.parentElement : undefined;

  return (target instanceof Element ? target : element)?.closest<HTMLElement>(anchorSelector);
}

function linkInPane(pane: HTMLElement, target: EventTarget | null) {
  const link = closestLink(target);

  if (!link || link.closest("[inert]")) return undefined;

  return pane.contains(link) ? link : undefined;
}

function within(point: number, min: number, max: number) {
  return min <= point && point <= max;
}

function pointerLine(link: HTMLElement, { clientX, clientY }: PointerEvent) {
  return Array.from(link.getClientRects()).findIndex(
    (rect) => within(clientX, rect.left, rect.right) && within(clientY, rect.top, rect.bottom),
  );
}

function pointerLink(pane: HTMLElement, event: PointerEvent) {
  if (event.pointerType === "touch" || event.buttons) return undefined;

  const link = linkInPane(pane, event.target);

  return link === closestLink(event.relatedTarget) ? undefined : link;
}

function keyboardLink(pane: HTMLElement, focus: HTMLElement) {
  const caret = focus.matches(".cm-content") ? window.getSelection()?.focusNode : null;

  return linkInPane(pane, caret ?? focus);
}

function previewShortcut(event: KeyboardEvent) {
  if (event.key !== "Enter" || event.shiftKey) return false;

  return event.altKey && event.metaKey !== event.ctrlKey;
}

function restoreKeyboardFocus({ trigger }: PreviewRequest, card: HTMLElement | undefined) {
  if (trigger.kind === "keyboard" && includes(card, document.activeElement)) {
    trigger.focus.focus({ preventScroll: true });
  }
}

export function watchNoteLinkPreview(pane: HTMLElement, host: PreviewHost) {
  let request: PreviewRequest | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function close(restoreFocus = false) {
    clearTimeout(timer);
    const previous = request;
    request = undefined;

    if (restoreFocus && previous) restoreKeyboardFocus(previous, host.card());

    host.hide();
  }

  function start(link: HTMLElement, trigger: PreviewTrigger) {
    close(true);
    const pending = { link, trigger };
    request = pending;

    const current = () => request === pending && linkInPane(pane, link) === link;
    const reveal = () => host.show(pending, current);

    if (trigger.kind === "pointer") timer = setTimeout(reveal, hoverDelay);
    else reveal();
  }

  function pointerOver(event: PointerEvent) {
    if (includes(host.card(), event.target)) return clearTimeout(timer);

    const link = pointerLink(pane, event);

    if (!link) return;

    if (request?.link !== link) start(link, { kind: "pointer", line: pointerLine(link, event) });
    else if (host.card()) clearTimeout(timer);
  }

  function withinPreview(target: EventTarget | null) {
    return includes(request?.link, target) || includes(host.card(), target);
  }

  function pointerOut(event: PointerEvent) {
    if (request?.trigger.kind !== "pointer") return;

    if (!withinPreview(event.target) || withinPreview(event.relatedTarget)) return;

    if (host.card()) timer = setTimeout(close, leaveDelay);
    else close();
  }

  function consume(event: KeyboardEvent) {
    event.preventDefault();
    event.stopPropagation();
  }

  function keydown(event: KeyboardEvent) {
    if (event.isComposing) return;

    if (event.key === "Escape" && request) {
      consume(event);
      close(true);

      return;
    }

    const focus = document.activeElement;

    if (!previewShortcut(event) || !(focus instanceof HTMLElement)) return;

    const link = keyboardLink(pane, focus);

    if (!link) return;

    consume(event);

    if (!event.repeat) start(link, { kind: "keyboard", focus });
  }

  function dismissOutside(event: Event) {
    if (!includes(host.card(), event.target)) close(event.type === "scroll");
  }

  function focusout(event: FocusEvent) {
    if (!request) return;

    const card = host.card();

    if (includes(card, event.target) && !includes(card, event.relatedTarget)) close();
  }

  const listeners = new AbortController();
  const { signal } = listeners;
  pane.addEventListener("pointerover", pointerOver, { signal });
  pane.addEventListener("pointerout", pointerOut, { signal });
  pane.addEventListener("scroll", dismissOutside, { capture: true, signal });
  pane.addEventListener("beforeinput", dismissOutside, { signal });
  pane.addEventListener("focusout", focusout, { signal });
  window.addEventListener("pointerdown", dismissOutside, { capture: true, signal });
  window.addEventListener("keydown", keydown, { capture: true, signal });
  window.addEventListener("blur", () => close(true), { signal });

  function dispose() {
    listeners.abort();
    close();
  }

  return { close, dispose };
}
