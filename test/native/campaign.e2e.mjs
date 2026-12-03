import { symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";

describe("installed campaign workspace in WKWebView", () => {
  it("opens a Markdown-only campaign and reads the measured session through the writing screen", async () => {
    // Select the only window through WebDriver. The service's automatic focus
    // recovery requires the separate WDIO command plugin.
    await browser.switchToWindow(await browser.getWindowHandle());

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

    const fixture = process.env.PREP_VIBE_NATIVE_TEST_DIR;

    if (!fixture) {
      throw new Error("Missing isolated native test directory.");
    }

    const changedNote = join(fixture, "Glass Station", "Notes", "Portability Exercise.md");
    unlinkSync(changedNote);
    symlinkSync(join(fixture, "Outside.md"), changedNote);

    await $("button=Portability Exercise").click();
    await expect($('[role="alert"]')).toHaveText(
      "Prep Vibe couldn’t read that note. It may have moved or become inaccessible.",
    );
    await expect($("article h1")).toHaveText("Signal at Glass Station");
  });
});
