import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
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

import { registerCreateAndLinkSuite } from "./create-and-link.mjs";
import { registerCampaignPdfSuite } from "./campaign-pdfs.mjs";
import { registerPdfExportSuite } from "./campaign-pdf-export.mjs";
import { registerDiceRollSuite } from "./dice-roll.mjs";
import { registerNoteDeletionSuite } from "./note-deletion.mjs";
import { registerNoteEmbedsSuite } from "./note-embeds.mjs";
import { registerNoteImageSuite } from "./note-images.mjs";
import { registerNoteLinkPreviewSuite } from "./note-link-preview.mjs";
import { registerNoteConnectionsSuite } from "./note-connections.mjs";
import { registerNoteRenameSuite } from "./note-rename.mjs";
import { registerSourceNavigationSuite } from "./source-navigation.mjs";
import { registerStickyHeadingsTest } from "./sticky-headings.mjs";
import { registerNoteSearchSuite } from "./note-search.mjs";
import { registerNoteTabsSuite } from "./note-tabs.mjs";
import { registerNoteTypeSuite } from "./note-types.mjs";
import { registerPointerSelectionSuite } from "./pointer-selection.mjs";
import { expectWrappedBulletNavigation } from "./bullet-navigation.mjs";
import { registerRecentFoldersSuite } from "./recent-folders.mjs";
import { registerRoomParentSuite } from "./room-parents.mjs";
import { expectPastedListAlignment } from "./paste-lists.mjs";
import { expectListTextWrap } from "./list-text-wrap.mjs";
import { captureTestArtifact } from "./wdio.conf.mjs";
import {
  clickTextEdge,
  expectBytes,
  fixtureDirectory,
  launchFixture,
  paste,
  selectLines,
  selection,
  toggleReading,
} from "./webdriver-fixture.mjs";

async function openSharedCampaign() {
  // Select the native window even when a filtered run skips the campaign-opening scenario.
  await browser.switchToWindow(await browser.getWindowHandle());

  const rail = $('nav[aria-label="Campaign notes"]');
  const open = $("button=Open Campaign Folder…");

  await browser.waitUntil(async () => {
    if (await rail.isDisplayed()) return true;

    return (await open.isDisplayed()) && (await open.getAttribute("aria-disabled")) === "false";
  });

  if (!(await rail.isDisplayed())) await open.click();
  await rail.waitForDisplayed();
}

async function expectFieldBoundaryEditing(label, value) {
  const selectedText = () => browser.execute(() => getSelection().toString());
  await clickTextEdge(".note-field-value", value);
  await browser.keys([Key.Alt, Key.Shift, Key.ArrowRight]);
  await expect(await selectedText()).toBe(value);
  await clickTextEdge(".note-field-value", value, true);
  await browser.keys([Key.Alt, Key.Shift, Key.ArrowLeft]);
  await expect(await selectedText()).toBe(value);

  await clickTextEdge(".note-field-value", value);
  await browser.keys(Key.Backspace);
  await expect($(`.note-field-value=${value}`)).toBeDisplayed();
  await clickTextEdge(".note-field-value", value);
  await browser.keys(Key.ArrowLeft);
  await browser.waitUntil(() =>
    browser.execute((label) => {
      const selected = getSelection();
      const caret = document.querySelector(".cm-cursor-primary");

      return (
        selected.isCollapsed &&
        selected.focusNode?.textContent === label &&
        selected.focusOffset === label.length - 1 &&
        parseFloat(caret?.style.height) > 0
      );
    }, label),
  );

  await browser.keys(Key.Delete);
  await expect($(`.note-field-label=${label}`)).toBeDisplayed();
}

async function paintedCaretOnLine(prose, preceding = false) {
  return browser.execute(
    (prose, preceding) => {
      const editor = document.querySelector(".editor-session:not([inert])");

      const line = [...editor.querySelectorAll(".cm-content > .cm-line")].find(
        (line) => line.textContent === prose,
      );

      const target = preceding ? line.previousElementSibling : line;
      const cursor = editor.querySelector(".cm-cursor-primary")?.getBoundingClientRect();

      if (!target || !cursor?.height) return false;

      const bounds = target.getBoundingClientRect();
      const y = cursor.top + cursor.height / 2;

      return target.textContent === (preceding ? "" : prose) && y > bounds.top && y < bounds.bottom;
    },
    prose,
    preceding,
  );
}

describe("installed campaign workspace in WKWebView", () => {
  it("creates the first note in an empty campaign and opens it ready to write", async () => {
    const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-first-note-"));
    const root = join(fixture, "Glass Station");
    const notes = join(root, "Notes");
    mkdirSync(root);
    let app;

    try {
      app = await launchFixture(fixture);
      const { client } = app;
      const open = client.$("button=Open Campaign Folder…");
      await client.waitUntil(async () => (await open.getAttribute("aria-disabled")) === "false");
      await open.click();
      await client.$("h1=No notes yet").waitForDisplayed();
      await expect(client.$('[aria-label="Active shortcuts"]')).toHaveText(
        expect.stringContaining("⌘N"),
      );
      await client.keys([Key.Command, "n"]);
      const dialog = client.$('[role="dialog"]');
      await dialog.waitForDisplayed();

      mkdirSync(notes);
      const existing = join(notes, "Existing.md");
      writeFileSync(existing, "# External note\n");
      await client.keys("Existing");
      await dialog.$('button[type="submit"]').click();
      await expect(dialog.$('[role="alert"]')).toHaveText(
        expect.stringContaining("Notes/Existing.md"),
      );
      expect(readFileSync(existing, "utf8")).toBe("# External note\n");
      unlinkSync(existing);
      rmSync(notes, { recursive: true });

      const title = dialog.$("input");
      await expect(title).toHaveValue("Existing");
      await client.keys([Key.Command, "a"]);
      await client.keys("Opening Scene");
      await dialog.$('button[type="submit"]').click();
      await expect(client.$("button=Opening Scene")).toHaveAttribute("aria-current", "true");
      await expect(client.$(".cm-content")).toBeFocused();
      await client.keys("The crew arrives.");
      const created = join(notes, "Opening Scene.md");
      await client.waitUntil(
        () => readFileSync(created, "utf8") === `${pfmHeader}The crew arrives.`,
      );
      await expect(client.$(".note-document-title")).toHaveText("Opening Scene");
    } finally {
      app?.child.kill();
      await app?.exited;
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("creates Unicode NPC and Room notes with Cmd+N and reopens their starters offline", async () => {
    const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-new-typed-note-"));
    const root = join(fixture, "Glass Station");
    const npc = "Écho 船";
    const room = "Dépôt 冷蔵";
    const claimed = join(root, "rooms", "Taken.md");
    mkdirSync(join(root, "npcs"), { recursive: true });
    mkdirSync(join(root, "rooms"));
    let app;

    try {
      app = await launchFixture(fixture);
      const { client } = app;
      const open = client.$('.start button[aria-disabled="false"]');
      await open.waitForDisplayed();
      await open.click();
      await client.$("h1=No notes yet").waitForDisplayed();

      const dialog = client.$('[role="dialog"]');
      const selected = () => dialog.$('[role="option"][aria-selected="true"]');
      const editor = client.$(".editor-session:not([inert]) .cm-content");
      await client.keys([Key.Command, "n"]);
      const npcTitle = dialog.$("input");
      await npcTitle.waitForDisplayed();
      await npcTitle.setValue(npc);
      await client.keys([Key.ArrowDown, Key.ArrowDown]);
      await expect(selected()).toHaveText(expect.stringContaining("At a glance, Notes"));
      await client.keys(Key.Return);
      await editor.waitForDisplayed();
      await expect(editor).toBeFocused();

      await client.keys([Key.Command, "n"]);
      const title = dialog.$("input");
      await title.waitForDisplayed();
      await title.setValue("Taken");
      await client.keys([Key.ArrowDown, Key.ArrowDown, Key.ArrowDown, Key.ArrowDown]);
      await expect(selected()).toHaveText(
        expect.stringContaining("First impression, Features, Complications"),
      );
      writeFileSync(claimed, "# Claimed by another writer\n");
      await client.keys(Key.Return);
      await expect(dialog.$('[role="alert"]')).toHaveText(
        expect.stringContaining("rooms/Taken.md"),
      );
      await expect(title).toHaveValue("Taken");
      await expect(selected()).toHaveText(expect.stringContaining("Room"));
      expect(readFileSync(claimed, "utf8")).toBe("# Claimed by another writer\n");

      await title.setValue(room);
      await client.keys(Key.Return);
      await expect(client.$(`button=${room}`)).toHaveAttribute("aria-current", "true");

      app.child.kill();
      await app.exited;
      app = undefined;
      app = await launchFixture(fixture, { offline: true });
      const reopened = app.client;
      expect(readdirSync(root).sort()).toEqual(["npcs", "rooms"]);

      for (const [directory, name, type, label, body] of [
        ["npcs", npc, "npc", "NPC", "## At a glance\n\n**Role:**\n\n**Wants:**\n\n## Notes\n\n"],
        [
          "rooms",
          room,
          "room",
          "Room",
          ":::ReadAloud[First impression]\n\n:::\n\n## Features\n\n## Complications\n\n",
        ],
      ]) {
        await reopened.$(`button=${name}`).click();
        await expect(reopened.$(".editor-session:not([inert]) .note-body")).toHaveAttribute(
          "data-note-type",
          label,
        );
        expect(readFileSync(join(root, directory, `${name}.md`))).toEqual(
          Buffer.from(`---\ntype: ${type}\n---\n${pfmHeader}${body}`),
        );
      }
    } finally {
      app?.child.kill();
      await app?.exited;
      rmSync(fixture, { recursive: true, force: true });
    }
  });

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
    const viewport = await browser.execute(() => [window.innerWidth, window.innerHeight]);
    expect(viewport).toEqual([1024, 680]);
    captureTestArtifact("native-tests.png");
    await expect($("button=Escaping note")).not.toExist();

    const fixture = fixtureDirectory();

    const changedNote = join(fixture, "Glass Station", "Notes", "Dispatch Notes.md");
    const original = readFileSync(changedNote);
    unlinkSync(changedNote);
    symlinkSync(join(fixture, "Outside.md"), changedNote);

    try {
      await $("button=Dispatch Notes").click();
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
  beforeEach(openSharedCampaign);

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
    await expect($(".cm-line=Before")).toBeDisplayed();
    await expect($('[role="status"]*=hidden metadata')).not.toExist();
    await expectBytes(note, draftSource);

    await selectLines("::: unfamiliar &NotEqualTilde;", 30);
    await browser.keys("!");
    const edited = draftSource.replace("&NotEqualTilde;", "&NotEqualTilde;!");
    await expectBytes(note, edited);

    await selectLines("After!", 0, { focusText: "Before", focusOffset: 6 });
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
    await paste({ "text/plain": "\r\n<!-- html --> Visible\r%% authored %%\nEnd" });

    await expectBytes(note, pfmHeader + "Start\r\n<!-- html --> Visible\r%% authored %%\nEnd");
    const editor = $(".cm-content");
    await expect(editor).toHaveText(expect.stringContaining("Visible"));
    await expect(editor).not.toHaveText(expect.stringContaining("<!-- html -->"));
    await expect(editor).toHaveText(expect.stringContaining("%% authored %%"));

    await browser.keys([Key.Command, "z"]);
    await expectBytes(note, pfmHeader + "Start");
    await browser.keys([Key.Command, Key.Shift, "Z"]);
    await expectBytes(note, pfmHeader + "Start\r\n<!-- html --> Visible\r%% authored %%\nEnd");
  });
});

describe("writing commands and clipboard in WKWebView", () => {
  beforeEach(openSharedCampaign);

  it(
    "visits each visual row when moving through a wrapped bullet list",
    expectWrappedBulletNavigation,
  );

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

    await selectLines("Recall", 0, { focusOffset: 6 });
    await browser.keys([Key.Command, Key.Shift, "C"]);
    const code = italic.replace("Recall", "`Recall`");
    await expectBytes(note, code);
    await expect($(".cm-content").$("code=Recall")).toBeDisplayed();

    await selectLines("1. Listen", "1. Listen".length);
    await browser.keys(Key.Enter);
    const continued = code.replace("1. Listen", "1. Listen\n2. ");
    await expectBytes(note, continued);

    const markerColors = await browser.execute(() => {
      const lines = [...document.querySelectorAll(".editor-session:not([inert]) .cm-line")];

      return ["1. Listen", "2. "].map((text) => {
        const line = lines.find((line) => line.textContent === text);
        const marker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode();

        return getComputedStyle(marker.parentElement).color;
      });
    });

    captureTestArtifact("ordered-list-marker.png");
    await expect(markerColors[1]).toBe(markerColors[0]);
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

  it(
    "aligns pasted list markers with the left edge and preserves nested items",
    expectPastedListAlignment,
  );

  it("aligns soft-wrapped numbered lists and tasks under the first line of text", async () => {
    await expectListTextWrap(() => captureTestArtifact("list-text-wrap.png"));
  });

  it("pastes PFM from HTML, links a reversed selection, and reopens exact mixed-ending bytes", async () => {
    const note = join(fixtureDirectory(), "Glass Station", "Sessions", richPasteFilename);
    await $("button=Clipboard Formats").click();
    const label = "Relay [A] & B";

    await selectLines(label + ".", label.length, { focusOffset: 0 });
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

    await selectLines(label + ".", label.length, { focusOffset: 0 });
    await paste({ "text/plain": "https://example.test/updated" });
    const retargeted = linked.replace("/relay", "/updated");

    await expectBytes(note, retargeted);
    await browser.keys("!");
    const continued = retargeted.replace(">).", ">)!.");
    await expectBytes(note, continued);

    await selectLines("Paste here", 0, { focusOffset: 10 });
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
    await toggleReading();
    const preview = $('[aria-label="Note preview"]');

    await expect(preview.$("h2=Section")).toBeDisplayed();
    await expect(preview.$("em=ing")).toBeDisplayed();
    await expect(preview.$("code=x[y]")).toBeDisplayed();
  });
});

async function emitGoCommand(command) {
  // The embedded WebDriver synthesizes DOM key events, so enter at the native menu's event seam.
  await browser.execute(
    (command) => window.__TAURI_INTERNALS__.invoke("emit_test_go_command", { command }),
    command,
  );
}

describe("Command Palette in WKWebView", () => {
  beforeEach(openSharedCampaign);

  it("opens New Note through the Command Palette and restores the launch focus", async () => {
    await expect($('button[aria-label="Open Command Palette"]')).not.toExist();
    await expect($('button[aria-label="Search Notes…"]')).not.toExist();
    const shortcuts = $('footer[aria-label="Active shortcuts"]');
    await expect(shortcuts).toBeDisplayed();
    await expect(shortcuts).toHaveText(expect.stringContaining("⌘P Command Palette"));
    await expect(shortcuts).toHaveText(expect.stringContaining("⌘O Search Notes"));

    await $("button=Signal Under Glass").click();
    const editor = $(".editor-session:not([inert]) .cm-content");
    const query = () => $('input[role="combobox"][aria-label="Search commands"]');
    const search = () => $('input[role="combobox"][aria-label="Search Notes"]');
    const title = () => $(".new-note-dialog input");
    const newNote = () => $(".command-palette-result");

    await editor.click();
    await expect(editor).toBeFocused();

    await emitGoCommand("command-palette");
    await expect(query()).toBeFocused();
    await query().setValue("zzzz");
    await expect($('[role="status"]=No matching commands.')).toBeDisplayed();
    await browser.keys(Key.Return);
    await expect(query()).toHaveValue("zzzz");
    await expect(query()).toBeFocused();
    await expect(title()).not.toExist();
    await browser.keys(Key.Escape);
    await expect(query()).not.toExist();
    await expect(editor).toBeFocused();

    await emitGoCommand("command-palette");
    await query().setValue("new");
    await expect(newNote()).toHaveText(expect.stringContaining("New Note"));
    await expect(newNote()).toHaveAttribute("aria-selected", "true");
    captureTestArtifact("command-palette.png");
    await browser.keys(Key.Return);
    await expect(query()).not.toExist();
    await expect(title()).toBeFocused();
    await emitGoCommand("command-palette");
    await expect(query()).not.toExist();
    await expect(title()).toBeFocused();
    await browser.keys(Key.Escape);
    await expect(editor).toBeFocused();

    await emitGoCommand("command-palette");
    await expect(query()).toBeFocused();
    await query().setValue("new");
    await newNote().click();
    await expect(query()).not.toExist();
    await expect(title()).toBeFocused();
    await browser.keys(Key.Escape);
    await expect(editor).toBeFocused();

    await emitGoCommand("search-notes");
    await expect(search()).toBeFocused();
    await expect(query()).not.toExist();
    await emitGoCommand("search-notes");
    await expect(search()).not.toExist();
    await expect(editor).toBeFocused();

    await emitGoCommand("command-palette");
    await expect(query()).toBeFocused();
    await emitGoCommand("command-palette");
    await expect(query()).not.toExist();
    await expect(editor).toBeFocused();
  });

  registerDiceRollSuite(() => emitGoCommand("command-palette"));
});

describe("PFM reading and import in WKWebView", () => {
  beforeEach(openSharedCampaign);

  registerStickyHeadingsTest();

  it("keeps the blank row after a random table reachable and rolls the table in reading mode", async () => {
    await $("button=Block catalog").click();
    const activeEditor = ".editor-session:not([inert])";
    const table = '[data-random-table][aria-label="Relay signals"]';
    await expect($(`${activeEditor} .note-document-title h1`)).toHaveText("Block catalog");
    await browser.execute(() => {
      document.querySelector(".editor-session:not([inert]) .cm-content").focus();
    });
    await browser.keys([Key.Command, Key.ArrowDown]);
    await $(table).waitForDisplayed();
    const prose = "The crew records the signal.";
    await $(`.cm-line=${prose}`).scrollIntoView({ block: "center" });
    await clickTextEdge(`${activeEditor} .cm-line`, prose);

    await browser.waitUntil(() => paintedCaretOnLine(prose), {
      timeoutMsg: "The click missed the prose after the table.",
    });
    await browser.keys(Key.ArrowUp);
    await browser.waitUntil(() => paintedCaretOnLine(prose, true), {
      timeoutMsg: "Up skipped the blank row after the table.",
    });

    await toggleReading();
    const preview = $('[aria-label="Note preview"]');
    const readerTable = preview.$(table);
    await readerTable.$('button[aria-label="Roll d12"]').click();
    await expect(readerTable.$('[role="status"]')).toHaveText(expect.stringMatching(/^\d+\. /));
    await expect(preview.$(".pfm-literal")).toHaveText(
      expect.stringContaining(":::RandomTable[Random table]"),
    );
    await toggleReading();
  });

  it("renders Markdown heading sizes, rules, and spacing in writing and reading modes", async () => {
    await $("button=Transmission Log").click();

    const headingStyles = [
      { fontSize: "30px", paddingBottom: "15px", ruleSize: "100% 1px" },
      { fontSize: "21px", paddingBottom: "15px", ruleSize: "100% 1px" },
      { fontSize: "18px", paddingBottom: "9px", ruleSize: null },
      { fontSize: "16px", paddingBottom: "9px", ruleSize: null },
      { fontSize: "14px", paddingBottom: "9px", ruleSize: null },
      { fontSize: "13px", paddingBottom: "9px", ruleSize: null },
    ];

    const editor = $(".editor-session:not([inert]) .cm-content");
    const writingTitle = editor.$(".note-document-title h1");
    const preview = $('[aria-label="Note preview"]');

    async function appearance(heading) {
      return Promise.all(
        headingStyles.map(async (_, index) => {
          const element = heading(index + 1);
          await element.waitForDisplayed();
          const background = await element.getCSSProperty("background-image");

          return {
            fontSize: (await element.getCSSProperty("font-size")).value,
            paddingBottom: (await element.getCSSProperty("padding-bottom")).value,
            ruleSize:
              background.value === "none"
                ? null
                : (await element.getCSSProperty("background-size")).value,
          };
        }),
      );
    }

    await writingTitle.waitForDisplayed();
    await expect((await writingTitle.getCSSProperty("font-size")).value).toBe("36px");
    await expect(
      await appearance((level) => editor.$(`[role="heading"][aria-level="${level}"]`)),
    ).toEqual(headingStyles);
    captureTestArtifact("markdown-headings-writing.png");

    await toggleReading();
    const readingTitle = preview.$(".note-document-title h1");
    await readingTitle.waitForDisplayed();
    await expect((await readingTitle.getCSSProperty("font-size")).value).toBe("36px");
    await expect(await appearance((level) => preview.$(`h${level}[data-note-heading]`))).toEqual(
      headingStyles,
    );
    captureTestArtifact("markdown-headings-reading.png");
    await toggleReading();
  });

  it("follows an escaped destination and leaves a missing link in the draft", async () => {
    const draft = $("button=Signal Under Glass");
    const shortcuts = () => $('footer[aria-label="Active shortcuts"]');
    await draft.click();
    await expect(draft).toHaveAttribute("aria-current", "true");
    await expect($(".cm-line=Signal Under Glass")).toBeDisplayed();

    const missing = "The station is quiet. Missing log.";
    await selectLines(missing, missing.indexOf("Missing log") + 2);
    await emitGoCommand("follow");
    await expect(draft).toHaveAttribute("aria-current", "true");
    await expect(shortcuts()).not.toHaveText(expect.stringContaining("⌘↵ Follow"));
    await expect($(".cm-line=" + missing)).toBeDisplayed();

    const original = "See The Relay Gallery.";
    const head = original.indexOf("Relay");
    await selectLines(original, head + 5, { focusOffset: head });
    const before = await selection();
    await expect(shortcuts()).toHaveText(expect.stringContaining("⌘↵ Follow"));
    await emitGoCommand("follow");

    await expect($("button=The Relay Gallery")).toHaveAttribute("aria-current", "true");
    await expect($(".cm-line=The Relay Gallery")).toBeDisplayed();
    await expect(shortcuts()).toHaveText(expect.stringContaining("⌘⇧↵ Return"));

    await emitGoCommand("return");
    await expect(draft).toHaveAttribute("aria-current", "true");
    await browser.waitUntil(async () => (await selection()).headOffset === before.headOffset);
    await expect(await selection()).toEqual(before);
    await expect($(".cm-content")).toBeFocused();
    const path = join(fixtureDirectory(), "Glass Station", "Sessions", sceneFilename);
    await browser.keys("X");
    await expectBytes(path, sceneSource.replace("[The Relay Gallery]", "[The X Gallery]"));
    await browser.keys([Key.Command, "z"]);
    await expectBytes(path, sceneSource);
  });

  it("reads and edits three directives from the same BOM and mixed-ending note", async () => {
    const note = join(fixtureDirectory(), "Glass Station", "Sessions", sceneFilename);
    await $("button=Signal Under Glass").click();
    await expect($(".note-bold=relay crew")).toBeDisplayed();
    await expect($(".note-italic=unlit")).toBeDisplayed();
    await toggleReading();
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
    await toggleReading();

    const line = "Mara repeats the call sign 🛰️ from the far side of the door.";
    const emoji = line.indexOf("🛰️");
    await selectLines(line, emoji + "🛰️".length, { focusOffset: emoji });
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
    await toggleReading();
    await expect(preview.$("h2=Relay hazard")).toBeDisplayed();
    await expect(preview).toHaveText(expect.stringContaining("_See The Relay Gallery."));
    await toggleReading();

    await $("button=Draft Fidelity").click();
    await $("button=Signal Under Glass").click();
    await expect($(".cm-line=_See The Relay Gallery.")).toBeDisplayed();
    await expectBytes(note, incomplete);
  });

  it("makes passages linkable and saves their anchors with the surrounding bytes intact", async () => {
    const file = join(fixtureDirectory(), "Glass Station", "Notes", "Block catalog.md");

    const paragraph = "The beacon pulses 🛰️ twice.";
    const blockBody = "Blue status lamps flicker in the observation glass.";

    const source =
      "\uFEFF<!-- prep-vibe: pfm-v1 -->\r\n\r\n# Block catalog\r\n\r\n" +
      paragraph +
      "\r\n\r\n:::ReadAloud[Entering the gallery]\r\n\r\n" +
      blockBody +
      "\r\r\n:::\r\n\r\n## Wants and requests\r\n\r\n" +
      "- [ ] Wants someone to witness the last broadcast.\r\n" +
      "- [x] Asks the crew to leave the relay powered.\r\n\r\n## Lore\r\n\r\nThe crew waited.\r\n\r\n" +
      ":::InfoBox[Relay access]\r\n\r\n- *Deck:* 02\r\n\r\n:::\r\n";

    writeFileSync(file, source);
    await $("button=Block catalog").click();
    const shortcut = async () => browser.keys([Key.Command, Key.Alt, "l"]);

    const waitForMarkers = async (count) => {
      await browser.waitUntil(
        () =>
          [...readFileSync(file, "utf8").matchAll(/<!-- prep-vibe:block [a-f0-9-]+ -->/g)]
            .length === count,
      );

      return [...readFileSync(file, "utf8").matchAll(/<!-- prep-vibe:block [a-f0-9-]+ -->/g)].map(
        ([marker]) => marker,
      );
    };

    await selectLines(paragraph, paragraph.indexOf(" twice"));
    await shortcut();
    const [proseMarker] = await waitForMarkers(1);
    const anchoredProse = source.replace(paragraph, proseMarker + "\r\n" + paragraph);
    await expectBytes(file, anchoredProse);
    await shortcut();
    await expectBytes(file, anchoredProse);

    await selectLines(blockBody, 5);
    await browser.waitUntil(async () => (await selection()).head === blockBody);
    await shortcut();
    const [, blockMarker] = await waitForMarkers(2);
    const anchored = anchoredProse.replace(":::ReadAloud", blockMarker + "\r\n:::ReadAloud");
    await expectBytes(file, anchored);
    await browser.keys([Key.Command, "z"]);
    await expectBytes(file, anchoredProse);
    await browser.keys([Key.Command, Key.Shift, "Z"]);
    await expectBytes(file, anchored);

    await $("button=Signal Under Glass").click();
    const sceneStart = anchored.indexOf(blockMarker);
    const sceneEnd = anchored.indexOf(":::\r\n", sceneStart + blockMarker.length + 3) + 5;
    const scene = anchored.slice(sceneStart, sceneEnd);

    const moved = anchored.replace(scene, "").replace("## Lore", scene + "\r\n## Lore");

    const renamed = moved.replace("Entering the gallery", "At the gallery hatch");
    writeFileSync(file, renamed);
    await $("button=Block catalog").click();
    await selectLines(blockBody, 5);
    await browser.waitUntil(async () => (await selection()).head === blockBody);
    await shortcut();
    await expect($('[role="status"]')).toHaveText("Passage is linkable.");
    await expectBytes(file, renamed);
    await expect($(".cm-content")).not.toHaveText(expect.stringContaining("prep-vibe:block"));

    const checked = renamed.replace("- [ ] Wants", "- [x] Wants");
    await $(".cm-content input.note-task-checkbox").click();
    await expectBytes(file, checked);
    await browser.keys([Key.Command, "z"]);
    await expectBytes(file, renamed);
    await toggleReading();
    const preview = $('[aria-label="Note preview"]');
    await preview.$("input.note-task-checkbox").click();
    await expectBytes(file, checked);
    await expect(
      preview.$(".note-task-complete=Wants someone to witness the last broadcast."),
    ).toBeDisplayed();

    await toggleReading();
    await browser.execute(() => {
      const scroller = document.querySelector(".cm-scroller");
      scroller.scrollTop = scroller.scrollHeight;
    });
    // The element click endpoint focuses the button after dispatching its click.
    await $(".note-field-action button").click({ button: "left" });
    const inserted = checked.replace("- *Deck:* 02", "- *Deck:* 02\r\n- *Field:* Value");
    await expectBytes(file, inserted);
    await expect($(".cm-content")).toBeFocused();

    for (const key of ["A", "i", "r", Key.Tab, "T", "h", "i", "n"]) {
      await browser.keys(key);
    }

    const filled = inserted.replace("*Field:* Value", "*Air:* Thin");
    await expectBytes(file, filled);

    await expectFieldBoundaryEditing("Air:", "Thin");
    await clickTextEdge(".note-field-label", "Air:");
    await browser.keys("H");
    const renamedField = filled.replace("*Air:* Thin", "*HAir:* Thin");
    await expectBytes(file, renamedField);
    await clickTextEdge(".note-directive-label", "Relay access", true);
    await browser.keys(Key.Backspace);
    await expectBytes(file, renamedField.replace("[Relay access]", "[Relay acces]"));

    await toggleReading();
    await expect(preview.$("dt=HAir:")).toBeDisplayed();
    await expect(preview.$("dd=Thin")).toBeDisplayed();
  });

  it("opens an unmarked native note without writing and reopens its deliberate edit", async () => {
    const path = join(fixtureDirectory(), "Glass Station", "Notes", "Dispatch Notes.md");
    const original = readFileSync(path, "utf8");

    await $("button=Dispatch Notes").click();
    await expect($(".cm-line=Dispatch Notes")).toBeDisplayed();
    await expect($(".note-bold=bold")).toBeDisplayed();
    await expectBytes(path, original);

    await toggleReading();
    const preview = $('[aria-label="Note preview"]');
    await expect(preview.$("strong=bold")).toBeDisplayed();
    await expect(preview.$("em=italics")).toBeDisplayed();
    await expect(preview).not.toHaveText(expect.stringContaining("Dispatch metadata"));
    await expectBytes(path, original);

    await toggleReading();
    await selectLines("Dispatch Notes", 0);
    await browser.keys("X");
    const expected = original.replace("# Dispatch Notes", "# XDispatch Notes");
    await expectBytes(path, expected);

    await $("button=Draft Fidelity").click();
    await $("button=Dispatch Notes").click();
    await expect($(".cm-line=XDispatch Notes")).toBeDisplayed();
    await expectBytes(path, expected);
  });
});

describe("save recovery and external edits in bundled WKWebView", () => {
  beforeEach(openSharedCampaign);

  const original = `\uFEFF${pfmHeader}Opening\r\nSecond\rThird`;

  function sessions() {
    return join(fixtureDirectory(), "Glass Station", "Sessions");
  }

  it("keeps focus and saves all pending input once when Retry succeeds", async () => {
    const note = join(sessions(), "Retry Draft.md");
    await $("button=Retry Draft").click();
    await selectLines("Opening", 7);
    chmodSync(sessions(), 0o555);

    try {
      await browser.keys("A");
      await expect($("button=Retry")).toBeDisplayed();
      expect(await browser.execute(() => document.activeElement.matches(".cm-content"))).toBe(true);
      await browser.keys("B");
      await browser.keys("C");
      await expect($(".cm-line=OpeningABC")).toBeDisplayed();
      await expectBytes(note, original);
    } finally {
      chmodSync(sessions(), 0o755);
    }

    await $("button=Retry").click();
    await expectBytes(note, original.replace("Opening", "OpeningABC"));
    await browser.waitUntil(() =>
      browser.execute(() => document.activeElement.matches(".cm-content")),
    );
    await browser.keys("D");
    await expectBytes(note, original.replace("Opening", "OpeningABCD"));
  });

  it("stops after Retry detects a file conflict", async () => {
    const note = join(sessions(), "External Choice.md");
    await $("button=External Choice").click();
    await selectLines("Opening", 7);
    chmodSync(sessions(), 0o555);

    try {
      await browser.keys("X");
      await expect($("button=Retry")).toBeDisplayed();
      await browser.keys("Y");
    } finally {
      chmodSync(sessions(), 0o755);
    }

    const external = original.replace("Opening", "External revision");
    writeFileSync(note, external);
    await $("button=Retry").click();
    await expect($('//*[@role="alert" and contains(., "External Choice.md")]')).toBeDisplayed();
    await expect($(".cm-line=OpeningXY")).toBeDisplayed();
    await expect($("button=Retry")).not.toExist();
    await expectBytes(note, external);
    await browser.keys([Key.Command, "w"]);
    await $(".cm-line=OpeningXY").waitForDisplayed({ reverse: true });
  });

  it("can read a self-reference during a failed save without creating a conflict on Retry", async () => {
    const path = join(sessions(), "Self Preview.md");
    const before = readFileSync(path, "utf8");
    await $("button=Self Preview").click();
    await selectLines("Opening", 7);
    chmodSync(sessions(), 0o555);

    try {
      await browser.keys("X");
      await $("button=Retry").waitForDisplayed();
      const recovery = join(fixtureDirectory(), "isolated-state", "recovery");
      await browser.waitUntil(
        () =>
          existsSync(recovery) &&
          readdirSync(recovery, { recursive: true, withFileTypes: true }).some((entry) =>
            entry.isFile(),
          ),
      );
      await toggleReading();
      await $("p=Guard · Resolve 3").waitForDisplayed();
    } finally {
      chmodSync(sessions(), 0o755);
    }

    await $("button=Retry").click();
    await expectBytes(path, before.replace("Opening", "OpeningX"));
    await expect($('[aria-modal="true"]')).not.toBeDisplayed();
  });

  it("reports a recovered draft and blocks close when a fresh recovery copy fails", async () => {
    const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-close-"));
    const root = join(fixture, "Glass Station");
    const note = join(root, "Close Recovery.md");
    const state = join(fixture, "isolated-state", "recovery");
    mkdirSync(root);
    writeFileSync(note, pfmHeader + "Opening");
    let app;

    try {
      app = await launchFixture(fixture);
      const client = app.client;
      const open = client.$("button=Open Campaign Folder…");
      await client.waitUntil(async () => (await open.getAttribute("aria-disabled")) === "false");
      await open.click();
      await client.$("button=Close Recovery").click();
      await client.$(".cm-line=Opening").waitForDisplayed();
      chmodSync(root, 0o555);
      await selectLines("Opening", 7, { client });
      await client.keys("A");
      await client.$("button=Retry").waitForDisplayed();
      await client.keys("B");
      await client.closeWindow().catch(() => undefined);
      expect(await app.exited).toEqual([0, null]);
      expect(readFileSync(note, "utf8")).toBe(pfmHeader + "Opening");

      chmodSync(root, 0o755);
      const fresh = join(root, "Fresh Draft.md");
      writeFileSync(fresh, pfmHeader + "Fresh");
      app = await launchFixture(fixture);
      const reopened = app.client;
      await reopened.$("button=Close Recovery").click();
      await expect(
        reopened.$('//*[@role="alert" and contains(., "Close Recovery.md")]'),
      ).toHaveText(expect.stringContaining("Recovery copy"));
      expect(readFileSync(note, "utf8")).toBe(pfmHeader + "Opening");
      const copies = readdirSync(state, { recursive: true, withFileTypes: true });
      expect(
        copies
          .filter((entry) => entry.isFile())
          .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8")),
      ).toContain("P" + pfmHeader + "OpeningAB");

      await reopened.$("button=Fresh Draft").click();
      await reopened.$(".cm-line=Fresh").waitForDisplayed();
      renameSync(state, `${state}-saved`);
      writeFileSync(state, "blocks recovery directory creation");
      chmodSync(root, 0o555);
      await selectLines("Fresh", 5, { client: reopened });
      await reopened.keys("C");
      await reopened.$("button=Retry").waitForDisplayed();
      await reopened.closeWindow();
      await reopened.$("button=Keep Editing").click();
      await reopened.$(".cm-line=FreshC").waitForDisplayed();
      await reopened.closeWindow();
      await reopened
        .$("button=Discard Changes and Close")
        .click()
        .catch(() => undefined);
      expect(await app.exited).toEqual([0, null]);
      expect(readFileSync(fresh, "utf8")).toBe(pfmHeader + "Fresh");
    } finally {
      app?.child.kill();
      chmodSync(root, 0o755);
      rmSync(fixture, { recursive: true, force: true });
    }
  });
});

registerCreateAndLinkSuite();

registerNoteTabsSuite();

registerCampaignPdfSuite();

registerPdfExportSuite();

registerNoteSearchSuite();

registerNoteTypeSuite();

registerRecentFoldersSuite();

registerRoomParentSuite();

registerNoteEmbedsSuite();

registerNoteImageSuite();

registerNoteLinkPreviewSuite();

registerNoteConnectionsSuite();

registerNoteRenameSuite();

registerSourceNavigationSuite();

registerPointerSelectionSuite();

registerNoteDeletionSuite();
