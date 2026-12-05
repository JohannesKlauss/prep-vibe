export async function setViewport(width: number, height = 800) {
  if (import.meta.env.MODE === "test") {
    const { page } = await import("vitest/browser");
    await page.viewport(width, height);
  }
}

export function primaryModifier() {
  return navigator.platform.includes("Mac") ? "Meta" : "Control";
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
