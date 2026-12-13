export async function expectListTextWrap(capture) {
  await $("button=Numbered Lists").click();
  await browser.waitUntil(() =>
    browser.execute(() =>
      [...document.querySelectorAll(".editor-session:not([inert]) .cm-line")].some((line) =>
        line.textContent.startsWith("9. First"),
      ),
    ),
  );

  const items = await browser.execute(() => {
    const lines = [...document.querySelectorAll(".editor-session:not([inert]) .cm-line")];

    return ["First", "Second", "Nested", "Open task", "Checked task"].map((label) => {
      const line = lines.find((line) => line.textContent.includes(label));
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      let text = walker.nextNode();

      while (text && !text.data.includes(label)) text = walker.nextNode();

      const range = document.createRange();
      range.setStart(text, text.data.indexOf(label));
      range.setEnd(text, text.length);

      return { label, rowStarts: [...range.getClientRects()].map(({ left }) => left) };
    });
  });

  capture();

  for (const { label, rowStarts } of items) {
    console.log(`${label} row starts: ${rowStarts.join(", ")}`);
    expect(rowStarts.length).toBeGreaterThan(1);
    expect(Math.max(...rowStarts) - Math.min(...rowStarts)).toBeLessThan(1);
  }

  expect(items[1].rowStarts[0]).toBeGreaterThan(items[0].rowStarts[0]);
  expect(items[2].rowStarts[0]).toBeGreaterThan(items[1].rowStarts[0]);
  expect(items[4].rowStarts[0]).toBeGreaterThan(items[3].rowStarts[0]);
}
