import {
  existsSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Key } from "webdriverio";
import { draftFilename, draftSource, singleLineFilename } from "./draft-fixture.mjs";

function fixtureDirectory() {
  const fixture = process.env.PREP_VIBE_NATIVE_TEST_DIR;

  if (!fixture) {
    throw new Error("Missing isolated native test directory.");
  }

  return fixture;
}

async function expectBytes(path, expected) {
  try {
    await browser.waitUntil(() => readFileSync(path).equals(Buffer.from(expected)));
  } catch {
    const actual = readFileSync(path, "utf8");
    const editor = await $(".cm-content").getText();
    const alerts = await $$('[role="alert"]').map((alert) => alert.getText());

    throw new Error(
      `Expected bytes ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}. Editor: ${JSON.stringify(editor)}. Alerts: ${alerts.join(" ")}`,
    );
  }
}

async function selectLines(
  anchorText,
  anchorOffset,
  focusText = anchorText,
  focusOffset = anchorOffset,
) {
  await $(`.cm-line=${anchorText}`).waitForDisplayed();

  await browser.execute(
    (anchorText, anchorOffset, focusText, focusOffset) => {
      const content = document.querySelector(".cm-content");
      const lines = [...content.querySelectorAll(".cm-line")];

      const find = (text) => {
        const line = lines.find((line) => line.textContent === text);

        if (!line) {
          throw new Error(`Missing editor line ${text}`);
        }

        return line.firstChild;
      };

      content.focus();
      getSelection().setBaseAndExtent(find(anchorText), anchorOffset, find(focusText), focusOffset);
    },
    anchorText,
    anchorOffset,
    focusText,
    focusOffset,
  );
}

async function insertParagraph() {
  // Exercise a generated break through WebKit's contenteditable insertion path.
  await browser.execute(() => {
    if (!document.execCommand("insertParagraph")) {
      throw new Error("WKWebView did not insert a paragraph into the active editor.");
    }
  });
}

async function selection() {
  return browser.execute(() => {
    const selected = getSelection();

    return {
      anchor: selected.anchorNode?.textContent,
      head: selected.focusNode?.textContent,
      anchorOffset: selected.anchorOffset,
      headOffset: selected.focusOffset,
    };
  });
}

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
    await expect($('.cm-line[role="heading"]')).toHaveText("Signal at Glass Station");
    await expect($(".cm-line*=The receiver repeats")).toHaveText(
      "The receiver repeats the crew manifest until the station answers",
    );
    await expect($("button=Escaping note")).not.toExist();

    const fixture = fixtureDirectory();

    const changedNote = join(fixture, "Glass Station", "Notes", "Portability Exercise.md");
    unlinkSync(changedNote);
    symlinkSync(join(fixture, "Outside.md"), changedNote);

    await $("button=Portability Exercise").click();
    await expect($('[role="alert"]')).toHaveText(
      "Prep Vibe couldn’t read that note. It may have moved or become inaccessible.",
    );
    await expect($('.cm-line[role="heading"]')).toHaveText("Signal at Glass Station");
  });
});

describe("installed draft and autosave in WKWebView", () => {
  it("preserves source bytes and restores the backward selection across delete, undo, redo and reopen", async () => {
    const note = join(fixtureDirectory(), "Glass Station", "Sessions", draftFilename);
    await $("button=Draft Fidelity").click();
    await expect($(".cm-content")).toHaveText(
      expect.stringContaining("::: unfamiliar &NotEqualTilde;"),
    );
    await expect($(".cm-content")).not.toHaveText(expect.stringContaining("secret: hidden"));
    await expect($(".cm-content")).not.toHaveText(expect.stringContaining("Preserve this comment"));

    await selectLines("Before", 0);
    await browser.keys([Key.Command, "a"]);
    await browser.keys(Key.Backspace);
    await expect($('[role="status"]')).toHaveText(expect.stringContaining("hidden metadata"));
    await expectBytes(note, draftSource);

    await selectLines("::: unfamiliar &NotEqualTilde;", 30);
    await browser.keys("!");
    const edited = draftSource.replace("&NotEqualTilde;", "&NotEqualTilde;!");
    await expectBytes(note, edited);

    await selectLines("After!", 0, "Before", 6);
    await browser.keys(Key.Backspace);
    const joined = edited.replace("Before\r\nAfter!", "BeforeAfter!");
    await expectBytes(note, joined);
    await expect(await selection()).toEqual({
      anchor: "BeforeAfter!",
      head: "BeforeAfter!",
      anchorOffset: 6,
      headOffset: 6,
    });

    await browser.keys([Key.Command, "z"]);
    await expectBytes(note, edited);
    await expect(await selection()).toEqual({
      anchor: "After!",
      head: "Before",
      anchorOffset: 0,
      headOffset: 6,
    });

    await browser.keys([Key.Command, Key.Shift, "Z"]);
    await expectBytes(note, joined);
    await expect(await selection()).toEqual({
      anchor: "BeforeAfter!",
      head: "BeforeAfter!",
      anchorOffset: 6,
      headOffset: 6,
    });

    await $("button=Signal at Glass Station").click();
    await $("button=Draft Fidelity").click();
    await expect($(".cm-line=BeforeAfter!")).toBeDisplayed();
    await expectBytes(note, joined);
  });

  it("chooses the preceding ending on ties, the nearest ending otherwise, and LF for a new break", async () => {
    const sessions = join(fixtureDirectory(), "Glass Station", "Sessions");
    const note = join(sessions, "Ending Choice.md");
    await $("button=Ending Choice").click();
    await selectLines("BeforeAfter!", 6);
    await insertParagraph();
    await expectBytes(note, "Prior\rBefore\rAfter!\nNext");

    await selectLines("After!", 5);
    await insertParagraph();
    await expectBytes(note, "Prior\rBefore\rAfter\n!\nNext");

    await $("button=Single Line").click();
    await selectLines("Unbroken", 2);
    await insertParagraph();
    await expectBytes(join(sessions, singleLineFilename), "Un\nbroken");
  });

  it("keeps typing while a save is paused and saves every edit once in order", async () => {
    const fixture = fixtureDirectory();
    const root = join(fixture, "Glass Station");
    const note = join(root, "Sessions", "Overlapping Saves.md");
    const siblings = new Map();

    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      const file = join(entry.parentPath, entry.name);

      if (entry.isFile() && file !== note) {
        siblings.set(file, readFileSync(file));
      }
    }

    await $("button=Overlapping Saves").click();
    const pause = join(fixture, "pause-save");
    writeFileSync(pause, "");

    try {
      await selectLines("Opening", 7);
      await browser.keys("A");
      await browser.waitUntil(() => existsSync(join(fixture, "save-paused")));
      await browser.keys("B");
      await browser.keys("C");
      await expect($(".cm-content")).toHaveText(expect.stringContaining("OpeningABC"));
      await expectBytes(note, "Opening");
    } finally {
      unlinkSync(pause);
    }

    await expectBytes(note, "OpeningABC");

    for (const [file, bytes] of siblings) {
      expect(readFileSync(file)).toEqual(bytes);
    }

    await $("button=Draft Fidelity").click();
    await $("button=Overlapping Saves").click();
    await expect($(".cm-line=OpeningABC")).toBeDisplayed();
  });

  it("round-trips explicit plain-paste endings and hides the newly inserted comments", async () => {
    const note = join(fixtureDirectory(), "Glass Station", "Sessions", "Paste.md");
    await $("button=Paste").click();
    await selectLines("Start", 5);
    await browser.execute(() => {
      const data = new DataTransfer();
      data.setData("text/plain", "\r\n<!-- html --> Visible\r%% obsidian %%\nEnd");
      document.activeElement.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    await expectBytes(note, "Start\r\n<!-- html --> Visible\r%% obsidian %%\nEnd");
    const editor = $(".cm-content");
    await expect(editor).toHaveText(expect.stringContaining("Visible"));
    await expect(editor).not.toHaveText(expect.stringContaining("<!-- html -->"));
    await expect(editor).not.toHaveText(expect.stringContaining("%% obsidian %%"));

    await browser.keys([Key.Command, "z"]);
    await expectBytes(note, "Start");
    await browser.keys([Key.Command, Key.Shift, "Z"]);
    await expectBytes(note, "Start\r\n<!-- html --> Visible\r%% obsidian %%\nEnd");
  });
});
