import { commandOnly } from "../../writing/writing-shortcuts";

export function isComposingKey(event: KeyboardEvent) {
  return event.isComposing || event.key === "Process" || event.keyCode === 229;
}

export function searchInputOwnsKey(event: KeyboardEvent) {
  return isComposingKey(event) || ["Home", "End"].includes(event.key);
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

export function searchResultShortcut(event: KeyboardEvent, isMac: boolean) {
  return /^[0-9]$/.test(event.key) && searchModifier(event, isMac) ? event.key : undefined;
}
