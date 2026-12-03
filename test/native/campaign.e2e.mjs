import assert from "node:assert/strict";

describe("installed campaign workspace in WKWebView", () => {
  it("opens a Markdown-only campaign and reads the measured session through the writing screen", async () => {
    const open = await $("button=Open Campaign Folder…");
    await open.waitForExist();
    await browser.waitUntil(async () => (await open.getAttribute("aria-disabled")) === "false");
    await open.click();

    const session = await $("button=Signal at Glass Station");
    await session.waitForDisplayed();
    await session.click();
    await expect($("article h1")).toHaveText("Signal at Glass Station");
    await expect($("article p")).toHaveText(
      "The receiver repeats the crew manifest until the station answers",
    );
    await expect($("button=Escaping note")).not.toExist();

    const denied = await browser.execute(async () => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      const opened = await invoke("open_last");

      if (opened.status !== "ok" || opened.value === null) {
        throw new Error("Expected the selected campaign to be saved.");
      }

      return invoke("read_note", {
        workspace: opened.value.workspace,
        path: "Escaping note.md",
      });
    });

    assert.equal(denied.status, "error");
    assert.equal(denied.error.kind, "note-unavailable");
  });
});
