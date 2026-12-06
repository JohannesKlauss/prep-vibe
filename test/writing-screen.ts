import { fireEvent } from "storybook/test";

export async function setViewport(width: number, height = 800) {
  if (import.meta.env.MODE === "test") {
    const { page } = await import("vitest/browser");
    await page.viewport(width, height);
  }
}

export function primaryModifier() {
  return navigator.platform.includes("Mac") ? "Meta" : "Control";
}

export function readingShortcut() {
  const mod = primaryModifier();

  return `{${mod}>}{Shift>}E{/Shift}{/${mod}}`;
}

export function selectNodeText(text: Node | null, anchor: number, focus: number) {
  if (!text) {
    throw new Error("Missing selectable text.");
  }

  getSelection()?.setBaseAndExtent(text, anchor, text, focus);
}

export function editorScroller(editor: HTMLElement) {
  const scroller = editor.closest<HTMLElement>(".cm-scroller");

  if (!scroller) {
    throw new Error("Missing editor scroller.");
  }

  return scroller;
}

export function keyboardCommand(key: string) {
  return async (invokeCommand: () => void) => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.altKey && event.key === key) {
        event.preventDefault();
        invokeCommand();
      }
    };

    window.addEventListener("keydown", shortcut);

    return () => window.removeEventListener("keydown", shortcut);
  };
}

export async function commandClick(link: HTMLElement) {
  await fireEvent.pointerDown(link, { metaKey: true });
  await fireEvent.mouseDown(link, { metaKey: true });
  await fireEvent.click(link, { metaKey: true });
}
