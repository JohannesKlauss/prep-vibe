import { Key } from "webdriverio";
import { selectLines } from "./webdriver-fixture.mjs";

export async function expectWrappedBulletNavigation() {
  await $("button=Bullet Navigation").click();
  await selectLines("Background Events", "Background".length);

  const { rows, firstBulletRows } = await browser.execute(() => {
    const content = document.querySelector(".editor-session:not([inert]) .cm-content");
    const origin = content.getBoundingClientRect().top;
    const lines = [...content.querySelectorAll(".cm-line")];
    const start = lines.findIndex((line) => line.textContent === "Background Events");
    const end = lines.findIndex((line) => line.textContent.startsWith("• Station Command."));

    const rowCenters = lines.slice(start, end + 1).map((line) => {
      const { top, height } = line.getBoundingClientRect();
      const style = getComputedStyle(line);
      const lineHeight = parseFloat(style.lineHeight);
      const paddingTop = parseFloat(style.paddingTop);
      const textHeight = height - paddingTop - parseFloat(style.paddingBottom);

      return Array.from(
        { length: Math.round(textHeight / lineHeight) },
        (_, row) => top + paddingTop - origin + (row + 0.5) * lineHeight,
      );
    });

    return { rows: rowCenters.flat(), firstBulletRows: rowCenters[1]?.length };
  });

  expect(firstBulletRows).toBeGreaterThan(1);
  expect(rows.length).toBeGreaterThan(0);

  async function expectCaretOn(row) {
    await browser.waitUntil(
      () =>
        browser.execute((expected) => {
          const active = document.querySelector(".editor-session:not([inert])");
          const origin = active.querySelector(".cm-content").getBoundingClientRect().top;

          const { top, height } = active
            .querySelector(".cm-cursor-primary")
            .getBoundingClientRect();

          return Math.abs(top + height / 2 - origin - expected) < 8;
        }, row),
      { timeout: 1_000, timeoutMsg: `Caret did not reach visual row at ${row}px.` },
    );
  }

  await expectCaretOn(rows[0]);

  for (const row of rows.slice(1)) {
    await browser.keys(Key.ArrowDown);
    await expectCaretOn(row);
  }

  for (const row of rows.slice(0, -1).reverse()) {
    await browser.keys(Key.ArrowUp);
    await expectCaretOn(row);
  }
}
