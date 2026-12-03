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
import {
  draftFilename,
  draftSource,
  pfmHeader,
  sceneFilename,
  sceneSource,
} from "./draft-fixture.mjs";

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

  await browser.execute((text) => {
    const line = [...document.querySelectorAll(".cm-line")].find(
      (item) => item.textContent === text,
    );

    line?.scrollIntoView({ block: "nearest" });
  }, anchorText);

  const [anchor, head] = await browser.execute(
    (anchorText, anchorOffset, focusText, focusOffset) => {
      const content = document.querySelector(".cm-content");
      const lines = [...content.querySelectorAll(".cm-line")];

      const point = (text, offset) => {
        const line = lines.find((line) => line.textContent === text);
        const range = document.createRange();
        range.setStart(line.firstChild, offset);
        range.collapse(true);
        const rect = range.getBoundingClientRect();

        return { x: Math.round(rect.left), y: Math.ceil(rect.top + 1) };
      };

      return [point(anchorText, anchorOffset), point(focusText, focusOffset)];
    },
    anchorText,
    anchorOffset,
    focusText,
    focusOffset,
  );

  const pointer = browser.action("pointer").move(anchor).down({ button: 0 });

  if (anchorText !== focusText || anchorOffset !== focusOffset) {
    pointer.move(head);
  }

  await pointer.up({ button: 0 }).perform();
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
    await $("button=Import Obsidian Markdown").click();
    await expect($('.cm-line[role="heading"]')).toHaveText("Signal at Glass Station");
    await expect($(".cm-line*=The receiver repeats")).toHaveText(
      "The receiver repeats the crew manifest until the station answers",
    );
    await expect($("button=Escaping note")).not.toExist();

    const fixture = fixtureDirectory();

    const changedNote = join(fixture, "Glass Station", "Notes", "Portability Exercise.md");
    const original = readFileSync(changedNote);
    unlinkSync(changedNote);
    symlinkSync(join(fixture, "Outside.md"), changedNote);

    try {
      await $("button=Portability Exercise").click();
      await expect($('[role="alert"]')).toHaveText(
        "Prep Vibe couldn’t read that note. It may have moved or become inaccessible.",
      );
      await expect($('.cm-line[role="heading"]')).toHaveText("Signal at Glass Station");
    } finally {
      unlinkSync(changedNote);
      writeFileSync(changedNote, original);
    }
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
    await $("button=Import Obsidian Markdown").click();
    await $("button=Draft Fidelity").click();
    await expect($(".cm-line=BeforeAfter!")).toBeDisplayed();
    await expectBytes(note, joined);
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
      await expectBytes(note, pfmHeader + "Opening");
    } finally {
      unlinkSync(pause);
    }

    await expectBytes(note, pfmHeader + "OpeningABC");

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

    await expectBytes(note, pfmHeader + "Start\r\n<!-- html --> Visible\r%% obsidian %%\nEnd");
    const editor = $(".cm-content");
    await expect(editor).toHaveText(expect.stringContaining("Visible"));
    await expect(editor).not.toHaveText(expect.stringContaining("<!-- html -->"));
    await expect(editor).not.toHaveText(expect.stringContaining("%% obsidian %%"));

    await browser.keys([Key.Command, "z"]);
    await expectBytes(note, pfmHeader + "Start");
    await browser.keys([Key.Command, Key.Shift, "Z"]);
    await expectBytes(note, pfmHeader + "Start\r\n<!-- html --> Visible\r%% obsidian %%\nEnd");
  });
});

describe("PFM reading and import in WKWebView", () => {
  it("reads and edits three directives from the same BOM and mixed-ending note", async () => {
    const note = join(fixtureDirectory(), "Glass Station", "Sessions", sceneFilename);
    await $("button=Signal Under Glass").click();
    await expect($(".note-bold=relay crew")).toBeDisplayed();
    await expect($(".note-italic=unlit")).toBeDisplayed();
    await $("button=Read").click();
    const preview = $('[aria-label="Note preview"]');
    await expect(preview.$("strong=relay crew")).toBeDisplayed();
    await expect(preview.$("em=unlit")).toBeDisplayed();
    await expect(preview.$("code=ARCHIVE")).toBeDisplayed();
    await expect(preview.$("h2=Mara")).toBeDisplayed();
    await expect(preview.$("p=Guard · Resolve 3")).toBeDisplayed();
    await expect(preview.$("h2=Relay hazard")).toBeDisplayed();
    await expect(preview.$("h2=Shift change")).toBeDisplayed();
    await expect(preview.$("a, b, img")).not.toExist();
    await expect(preview.$('[data-note-path="Rooms/The Relay Gallery.md"]')).toBeDisplayed();
    await expect(preview).toHaveText(expect.stringContaining("<b>STANDBY</b>"));
    await $("button=Edit").click();

    const line = "Mara repeats the call sign 🛰️ from the far side of the door.";
    const emoji = line.indexOf("🛰️");
    await selectLines(line, emoji + "🛰️".length, line, emoji);
    await expect(await selection()).toEqual({
      anchor: line,
      head: line,
      anchorOffset: emoji + "🛰️".length,
      headOffset: emoji,
    });
    await browser.keys("Q");
    const replaced = sceneSource.replace("🛰️", "Q");
    await expectBytes(note, replaced);
    await browser.keys([Key.Command, "z"]);
    await expectBytes(note, sceneSource);
    await expect(await selection()).toEqual({
      anchor: line,
      head: line,
      anchorOffset: emoji + "🛰️".length,
      headOffset: emoji,
    });
    await browser.keys([Key.Command, Key.Shift, "Z"]);
    await expectBytes(note, replaced);

    await selectLines("See The Relay Gallery.", 0);
    await browser.keys("_");
    const incomplete = replaced.replace("See [", "_See [");
    await expectBytes(note, incomplete);
    await expect($(".cm-line=_See The Relay Gallery.")).toBeDisplayed();
    await $("button=Read").click();
    await expect(preview.$("h2=Relay hazard")).toBeDisplayed();
    await expect(preview).toHaveText(expect.stringContaining("_See The Relay Gallery."));
    await $("button=Edit").click();

    await $("button=Draft Fidelity").click();
    await $("button=Signal Under Glass").click();
    await expect($(".cm-line=_See The Relay Gallery.")).toBeDisplayed();
    await expectBytes(note, incomplete);
  });

  it("stages the Obsidian fixture, saves edited PFM once, and reopens it directly", async () => {
    const note = join(fixtureDirectory(), "Glass Station", "Notes", "Portability Exercise.md");
    const original = readFileSync(note, "utf8");
    await $("button=Portability Exercise").click();
    await $("button=Import Obsidian Markdown").click();
    await $("button=Read").click();
    const preview = $('[aria-label="Note preview"]');
    await expect(preview.$("strong=bold")).toBeDisplayed();
    await expect(preview.$("em=italics")).toBeDisplayed();
    await expect(preview.$("blockquote")).toHaveText(expect.stringContaining("[!question]"));
    await expect(preview).toHaveText(
      expect.stringContaining("[[NPCs/Relay Custodian|Station caretaker]]"),
    );
    await expect(preview).not.toHaveText(expect.stringContaining("Obsidian-only comment"));
    await expectBytes(note, original);

    await $("button=Draft Fidelity").click();
    await expectBytes(note, original);
    await $("button=Portability Exercise").click();
    await $("button=Import Obsidian Markdown").click();
    await selectLines("Portability Exercise", 0);
    await browser.keys("X");

    const expected = original
      .replace("---\n\n# Portability Exercise", `---\n${pfmHeader}# XPortability Exercise`)
      .replace(
        "[[NPCs/Relay Custodian|Station caretaker]]",
        "\\[\\[NPCs/Relay Custodian|Station caretaker\\]\\]",
      )
      .replace(
        "[[Unknown Signal|Unresolved signal]]",
        "\\[\\[Unknown Signal|Unresolved signal\\]\\]",
      )
      .replace("**bold**, *italics*", "*bold*, _italics_");

    await expectBytes(note, expected);
    await $("button=Draft Fidelity").click();
    await $("button=Portability Exercise").click();
    await expect($(".cm-line=XPortability Exercise")).toBeDisplayed();
    await expect($("button=Import Obsidian Markdown")).not.toExist();

    await expectBytes(note, expected);
  });

  it("keeps ambiguous native emphasis and preserves both sides of a first-save conflict", async () => {
    const root = join(fixtureDirectory(), "Glass Station", "Notes");
    const native = join(root, "Ambiguous PFM.md");
    await $("button=Ambiguous PFM").click();
    await $("button=Open as PFM").click();
    await expect($(".note-bold=Crew")).toBeDisplayed();
    await expectBytes(native, "*Crew*");

    const conflicted = join(root, "Import Conflict.md");
    await $("button=Import Conflict").click();
    await $("button=Import Obsidian Markdown").click();
    await expect($(".note-bold=Original")).toBeDisplayed();
    writeFileSync(conflicted, "# External update");
    await selectLines("Import Conflict", 0);
    await browser.keys("X");
    await expect($('[role="alert"]')).toHaveText(
      "This note changed on disk. Your edits are still open.",
    );
    await expect($(".cm-line=XImport Conflict")).toBeDisplayed();
    await expectBytes(conflicted, "# External update");
  });
});
