import { commandOnly } from "../../writing/writing-shortcuts";

type SearchInputAction =
  | { kind: "up" | "down" | "dismiss" | "select" | "consume" }
  | { kind: "shortcut"; digit: string };

const consume = { kind: "consume" } as const;

const inputActions = new Map([
  ["ArrowUp", { initial: { kind: "up" }, repeat: { kind: "up" } }],
  ["ArrowDown", { initial: { kind: "down" }, repeat: { kind: "down" } }],
  ["Escape", { initial: { kind: "dismiss" }, repeat: consume }],
  ["Enter", { initial: { kind: "select" }, repeat: consume }],
  ["Tab", { initial: consume, repeat: consume }],
] satisfies [string, { initial: SearchInputAction; repeat: SearchInputAction }][]);

export function isComposingKey(event: KeyboardEvent) {
  return event.isComposing || event.key === "Process" || event.keyCode === 229;
}

function controlOnly(event: KeyboardEvent) {
  return event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
}

function searchModifier(event: KeyboardEvent, isMac: boolean) {
  return commandOnly(event) || (!isMac && controlOnly(event));
}

export function searchToggleKey(event: KeyboardEvent, isMac: boolean) {
  return event.key.toLowerCase() === "p" && searchModifier(event, isMac);
}

export function searchInputAction(
  event: KeyboardEvent,
  isMac: boolean,
): SearchInputAction | undefined {
  if (isComposingKey(event)) return;

  if (/^[0-9]$/.test(event.key) && searchModifier(event, isMac)) {
    return event.repeat ? consume : { kind: "shortcut", digit: event.key };
  }

  return inputActions.get(event.key)?.[event.repeat ? "repeat" : "initial"];
}
