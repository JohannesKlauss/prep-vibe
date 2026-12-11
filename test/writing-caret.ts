import { cdp, userEvent } from "vitest/browser";
import { expect } from "vitest";

export type EditableRow = {
  lineIndex: number;
  wrapIndex: number;
  line: HTMLElement;
  left: number;
  y: number;
  text: string;
};

function editableTextRects(line: HTMLElement) {
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const fragments: DOMRect[] = [];

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim() || node.parentElement?.closest('[contenteditable="false"]')) {
      continue;
    }

    range.selectNodeContents(node);
    fragments.push(
      ...Array.from(range.getClientRects()).filter(({ width, height }) => width && height),
    );
  }

  return fragments;
}

function visualRows(line: HTMLElement, lineIndex: number): EditableRow[] {
  const bounds = line.getBoundingClientRect();

  if (!bounds.height) return [];

  const text = line.textContent ?? "";
  const rows: EditableRow[] = [];
  const fragments = editableTextRects(line).sort((a, b) => a.top - b.top || a.left - b.left);

  for (const rect of fragments) {
    const y = (rect.top + rect.bottom) / 2;

    if (rows.some((row) => Math.abs(row.y - y) < 4)) continue;

    rows.push({
      line,
      lineIndex,
      wrapIndex: rows.length,
      left: rect.left + Math.min(rect.width / 2, 8),
      y,
      text,
    });
  }

  if (!text && line.matches(":has(br):not(.note-rich-closing)")) {
    const style = getComputedStyle(line);
    rows.push({
      line,
      lineIndex,
      wrapIndex: 0,
      left: (bounds.left + bounds.right) / 2,
      y: bounds.top + parseFloat(style.paddingTop) + parseFloat(style.lineHeight) / 2,
      text,
    });
  }

  return rows;
}

export function editableRows(editor: HTMLElement) {
  return Array.from(editor.querySelectorAll<HTMLElement>(":scope > .cm-line")).flatMap(visualRows);
}

export async function clickAtViewportPoint(x: number, y: number) {
  const frame = window.frameElement;

  if (!frame) throw new Error("Missing browser test frame.");

  const bounds = frame.getBoundingClientRect();

  const point = {
    x: bounds.left + x * (bounds.width / frame.clientWidth),
    y: bounds.top + y * (bounds.height / frame.clientHeight),
  };

  const browser = cdp();
  await browser.send("Input.dispatchMouseEvent", {
    ...point,
    type: "mousePressed",
    button: "left",
    clickCount: 1,
  });
  await browser.send("Input.dispatchMouseEvent", {
    ...point,
    type: "mouseReleased",
    button: "left",
    clickCount: 1,
  });
}

export async function clickVisualRow(row: EditableRow) {
  row.line.scrollIntoView({ block: "center" });
  const current = visualRows(row.line, row.lineIndex)[row.wrapIndex];

  if (!current)
    throw new Error(`Editable row ${row.lineIndex + 1}.${row.wrapIndex + 1} is no longer visible.`);

  await clickAtViewportPoint(current.left, current.y);
}

export async function expectCaretOn(editor: HTMLElement, expected: EditableRow, action: string) {
  await expect
    .poll(
      () => {
        const className = editor.closest(".projected-selection-active")
          ? ".projected-caret"
          : ".cm-cursor-primary";

        const cursor = editor.closest(".cm-editor")?.querySelector(className);
        const rect = cursor?.getBoundingClientRect();

        if (!rect?.height || document.activeElement !== editor) return null;

        const y = (rect.top + rect.bottom) / 2;
        const closest = editableRows(editor).find((row) => Math.abs(row.y - y) < 5);

        return closest && [closest.lineIndex, closest.wrapIndex];
      },
      {
        timeout: 500,
        message: `${action} to editable row ${expected.lineIndex + 1}.${expected.wrapIndex + 1} ${JSON.stringify(expected.text)}`,
      },
    )
    .toEqual([expected.lineIndex, expected.wrapIndex]);
}

export async function pressArrow(direction: "Up" | "Down") {
  await userEvent.keyboard(`{Arrow${direction}}`);
}

export async function walkVisualRows(
  editor: HTMLElement,
  rows: readonly EditableRow[],
  start: number,
  direction: "Up" | "Down",
) {
  const destinations =
    direction === "Down" ? rows.slice(start + 1) : rows.slice(0, start).reverse();

  const last = destinations.at(-1) ?? rows[start];

  for (const row of [...destinations, last]) {
    await pressArrow(direction);
    await expectCaretOn(editor, row, direction);
  }
}
