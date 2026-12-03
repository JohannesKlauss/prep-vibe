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
  formatFilename,
  formatSource,
  richPasteFilename,
  richPasteSource,
  unicodeSelection,
  wrappedProse,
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
  await browser.waitUntil(() =>
    browser.execute(
      (text) =>
        [...document.querySelectorAll(".cm-line")].some((line) => line.textContent === text),
      anchorText,
    ),
  );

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
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode();
        let localOffset = offset;

        while (node && localOffset > node.length) {
          localOffset -= node.length;
          node = walker.nextNode();
        }

        range.setStart(node, localOffset);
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

async function paste(flavors) {
  await browser.execute((representations) => {
    const data = new DataTransfer();

    for (const [mime, text] of Object.entries(representations)) {
      data.setData(mime, text);
    }

    document.activeElement.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  }, flavors);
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
    await paste({ "text/plain": "\r\n<!-- html --> Visible\r%% obsidian %%\nEnd" });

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

describe("writing commands and clipboard in WKWebView", () => {
  it("moves through wrapped Unicode and saves source-backed formatting and list edits", async () => {
    const note = join(fixtureDirectory(), "Glass Station", "Sessions", formatFilename);
    await $("button=Writing Commands").click();
    await $(`.cm-line=${wrappedProse}`).waitForDisplayed();
    await expect(
      await browser.execute((prose) => {
        const row = [...document.querySelectorAll(".cm-line")].find(
          (line) => line.textContent === prose,
        );

        const range = document.createRange();
        range.selectNodeContents(row);

        return range.getClientRects().length;
      }, wrappedProse),
    ).toBeGreaterThan(1);

    const start = wrappedProse.indexOf(unicodeSelection);

    await selectLines(wrappedProse, start);
    await browser.keys(Key.ArrowDown);
    await expect((await selection()).headOffset).toBeGreaterThan(start + unicodeSelection.length);
    await browser.keys(Key.ArrowUp);
    await expect((await selection()).headOffset).toBe(start);

    await selectLines(wrappedProse, wrappedProse.indexOf(" heard"));
    await browser.keys([Key.Alt, Key.ArrowLeft]);
    await expect((await selection()).headOffset).toBe(wrappedProse.indexOf("crew"));
    await selectLines(wrappedProse, start + unicodeSelection.length);
    await browser.keys([Key.Shift, Key.ArrowLeft]);
    await browser.keys([Key.Shift, Key.ArrowLeft]);
    await expect(await selection()).toEqual({
      anchor: wrappedProse,
      head: wrappedProse,
      anchorOffset: start + unicodeSelection.length,
      headOffset: start,
    });

    await browser.keys([Key.Command, "b"]);
    const bold = formatSource.replace(unicodeSelection, `*${unicodeSelection}*`);
    await expectBytes(note, bold);
    await expect(await selection()).toEqual({
      anchor: unicodeSelection,
      head: unicodeSelection,
      anchorOffset: unicodeSelection.length,
      headOffset: 0,
    });
    await browser.keys([Key.Command, "i"]);
    const italic = bold.replace(unicodeSelection, `_${unicodeSelection}_`);
    await expectBytes(note, italic);
    await browser.keys([Key.Command, "z"]);
    await expectBytes(note, bold);
    await browser.keys([Key.Command, Key.Shift, "Z"]);
    await expectBytes(note, italic);

    await selectLines("Recall", 0);
    await browser.keys([Key.Command, Key.Alt, "2"]);
    const heading = italic.replace("Recall", "## Recall");
    await expectBytes(note, heading);
    await expect($('.cm-line[role="heading"]=Recall')).toBeDisplayed();
    await browser.keys("X");
    await expectBytes(note, heading.replace("## Recall", "## XRecall"));
    await browser.keys([Key.Command, "z"]);
    await expectBytes(note, heading);
    await browser.keys([Key.Command, Key.Alt, "0"]);
    await expectBytes(note, italic);

    await selectLines("Recall", 0, "Recall", 6);
    await browser.keys([Key.Command, "e"]);
    const code = italic.replace("Recall", "`Recall`");
    await expectBytes(note, code);
    await expect($(".cm-content").$("code=Recall")).toBeDisplayed();

    await selectLines("1. Listen", "1. Listen".length);
    await browser.keys(Key.Enter);
    const continued = code.replace("1. Listen", "1. Listen\n2. ");
    await expectBytes(note, continued);
    await browser.keys(Key.Enter);
    const exited = code.replace("1. Listen", "1. Listen\n");
    await expectBytes(note, exited);

    await selectLines("• Move", "• Move".length);
    await browser.keys(Key.Tab);
    const indented = exited.replace("- Move", "  - Move");
    await expectBytes(note, indented);
    await browser.keys([Key.Shift, Key.Tab]);
    await expectBytes(note, exited);

    await selectLines("  • B", 5);
    await browser.keys([Key.Shift, Key.Tab]);
    const moved = exited.replace("  - B\r  - C\n", "  - C\n- B\r");
    await expectBytes(note, moved);
    await browser.keys("!");
    await expectBytes(note, moved.replace("- B\r", "- B!\r"));
    await browser.keys([Key.Command, "z"]);
    await expectBytes(note, moved);
    await browser.keys([Key.Command, "z"]);
    await expectBytes(note, exited);
    await browser.keys([Key.Command, Key.Shift, "Z"]);
    await expectBytes(note, moved);

    await selectLines("```txt", 0);
    await browser.keys([Key.Command, "b"]);
    await expect($(".cm-line=```txt")).toBeDisplayed();

    await selectLines("    - ", 6);
    await browser.keys(Key.Enter);
    await expectBytes(note, moved + "\n    ");
  });

  it("pastes PFM from HTML, links a reversed selection, and reopens exact mixed-ending bytes", async () => {
    const note = join(fixtureDirectory(), "Glass Station", "Sessions", richPasteFilename);
    await $("button=Clipboard Formats").click();
    const label = "Relay [A] & B";

    await selectLines(label + ".", label.length, label + ".", 0);
    await paste({
      "text/plain": "https://example.test/relay",
      "text/html": '<a href="https://example.test/relay">https://example.test/relay</a>',
    });

    const linked = richPasteSource.replace(
      label,
      "[Relay \\[A\\] & B](<https://example.test/relay>)",
    );

    await expectBytes(note, linked);
    await expect($('.cm-content [role="link"]')).toHaveText(label);

    await selectLines(label + ".", label.length, label + ".", 0);
    await paste({ "text/plain": "https://example.test/updated" });
    const retargeted = linked.replace("/relay", "/updated");

    await expectBytes(note, retargeted);
    await browser.keys("!");
    const continued = retargeted.replace(">).", ">)!.");
    await expectBytes(note, continued);

    await selectLines("Paste here", 0, "Paste here", 10);
    await paste({
      "text/html":
        '<h2>Detail</h2><p><strong>Bold</strong> <span style="font-style: italic">quiet</span> <code>x</code> ' +
        '<a href="https://example.test">link</a></p>' +
        "<p><span>#</span> Recall</p>" +
        '<ol start="4"><li>Outer<ul><li>Inner</li></ul></li><li>Last</li></ol>' +
        "<script>discarded()</script>",
      "text/plain": "different clipboard representation",
    });

    const converted = continued.replace(
      "Paste here",
      "## Detail\r\n\r\n*Bold* _quiet_ `x` [link](<https://example.test>)" +
        "\r\n\r\n\\# Recall\r\n\r\n4. Outer\r\n   - Inner\r\n5. Last",
    );

    await expectBytes(note, converted);
    await expect($(".cm-content").$("strong=Bold")).toBeDisplayed();
    await expect($(".cm-line=# Recall")).toBeDisplayed();
    await expect($('.cm-line[role="heading"]=Recall')).not.toExist();

    await paste({
      "text/html": "<img src='unavailable'><style>discarded</style>",
      "text/plain": " café\rSecond\nThird\r\nFourth",
    });
    const fallback = converted.replace("5. Last", "5. Last café\rSecond\nThird\r\nFourth");
    await expectBytes(note, fallback);
    await browser.keys("!");
    const typed = fallback.replace("Fourth", "Fourth!");
    await expectBytes(note, typed);

    await $("button=Writing Commands").click();
    await $("button=Clipboard Formats").click();
    await expect($(".cm-line=Fourth!")).toBeDisplayed();
    await expectBytes(note, typed);
  });

  it("preserves rich block boundaries and renders intraword formatting and literal prose", async () => {
    const note = join(fixtureDirectory(), "Glass Station", "Sessions", "Clipboard Structure.md");
    await $("button=Clipboard Structure").click();
    await selectLines("leftright", 4);
    await paste({
      "text/html":
        "<h2>Section</h2><p>open<em>ing</em> and a<strong>b</strong>c</p>" +
        "<p><span>1</span><span>. not a list</span></p>" +
        '<p><img alt="# not a heading"></p>' +
        '<p><a href="https://example.test/"><code>x[y]</code></a></p>',
    });

    const inserted =
      pfmHeader +
      [
        "left",
        "## Section",
        "open|_ing_ and a|*b*|c",
        "1\\. not a list",
        "\\# not a heading",
        "[`x[y]`](<https://example.test/>)",
        "right",
      ].join("\n\n");

    await expectBytes(note, inserted);
    await expect($('.cm-line[role="heading"]=Section')).toBeDisplayed();
    await expect($(".cm-line=opening and abc")).toBeDisplayed();
    await expect($(".cm-content").$("em=ing")).toBeDisplayed();
    await expect($(".cm-content").$("strong=b")).toBeDisplayed();
    await expect($(".cm-line=1. not a list")).toBeDisplayed();
    await expect($(".cm-line=# not a heading")).toBeDisplayed();
    await expect($('.cm-content [role="link"]').$("code=x[y]")).toBeDisplayed();

    await browser.keys("!");
    await expectBytes(note, inserted.replace(">)\n\nright", ">)!\n\nright"));
    await $("button=Read").click();
    const preview = $('[aria-label="Note preview"]');

    await expect(preview.$("h2=Section")).toBeDisplayed();
    await expect(preview.$("em=ing")).toBeDisplayed();
    await expect(preview.$("code=x[y]")).toBeDisplayed();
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
