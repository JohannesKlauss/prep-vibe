import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { Key } from "webdriverio";
import { pfmHeader } from "./draft-fixture.mjs";
import { commandClick, launchFixture, selectLines, toggleReading } from "./webdriver-fixture.mjs";
import { captureTestArtifact } from "./wdio.conf.mjs";

const activeEditor = ".editor-session:not([inert]) .cm-content";
const dialog = '[role="alertdialog"]';

function fixtureWithNotes(files) {
  const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-delete-"));
  const root = join(fixture, "Glass Station");

  for (const [path, content] of Object.entries(files)) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }

  return { fixture, root };
}

async function openCampaign(client) {
  const open = client.$('.start button[aria-disabled="false"]');
  await open.waitForDisplayed();
  await open.click();
}

async function backspaceOnRow(client, path) {
  await client.waitUntil(() =>
    client.execute((path) => {
      const row = Array.from(document.querySelectorAll("button[data-rail-note]")).find(
        (button) => button.dataset.railNote === path,
      );

      row?.focus();

      return !!row;
    }, path),
  );
  await client.keys(Key.Backspace);
}

export function registerNoteDeletionSuite() {
  describe("note deletion in the installed WKWebView app", () => {
    it("opens the same confirmation from right-click and Backspace and lists grouped references", async () => {
      const room = "---\ntype: room\nparent: ../Locations/Target.md\n---\n\n# Duplicate";

      const prose = [
        "# Duplicate",
        "",
        "[First](../Locations/Target.md#spot) [Second](../Locations/Target.md)",
        "",
        "[Ref][target] and [target][]",
        "",
        "[target]: ../Locations/Target.md",
        "",
        '<NoteEmbed destination="../Locations/Target.md" />',
        "",
        '<NpcStatBlock label="Card" note="../Locations/Target.md" />',
      ].join("\n");

      const files = {
        "Active.md": pfmHeader + "# Active\n\nOpening",
        "Locations/Target.md": "---\ntype: location\n---\n\n# Target",
        "Notes/Source.md": prose,
        "Rooms/Source.md": room,
      };

      const { fixture, root } = fixtureWithNotes(files);
      let app;

      try {
        app = await launchFixture(fixture);
        const { client } = app;
        await openCampaign(client);
        await client.$('button[data-rail-note="Active.md"]').click();
        await client.$(activeEditor).waitForDisplayed();
        const row = client.$('button[data-rail-note="Locations/Target.md"]');

        const box = await client.execute(() => {
          const { x, y, width, height } = document
            .querySelector('button[data-rail-note="Locations/Target.md"]')
            .getBoundingClientRect();

          return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
        });

        await client.action("pointer").move(box).down({ button: 2 }).up({ button: 2 }).perform();
        const item = client.$('[role="menuitem"]=Delete');
        await expect(item).toHaveText("Delete");
        await item.click();
        const sheet = client.$(dialog);
        await expect(sheet).toHaveText(expect.stringContaining("Delete Target?"));
        await expect(sheet.$('[aria-label="Incoming references"]')).toBeDisplayed();
        await expect(sheet.$$("h3")).toBeElementsArrayOfSize(2);
        await expect(sheet).toHaveText(expect.stringContaining("Notes/Source.md"));
        await expect(sheet).toHaveText(expect.stringContaining("Rooms/Source.md"));
        await expect(sheet.$$("code")).toBeElementsArrayOfSize(8);

        for (const excerpt of [
          "[First]",
          "[Second]",
          "[Ref][target]",
          "[target][]",
          "[target]:",
          "NoteEmbed",
          "NpcStatBlock",
          "parent:",
        ]) {
          await expect(sheet).toHaveText(expect.stringContaining(excerpt));
        }

        await expect(sheet.$("button=Move to Trash")).toBeDisplayed();
        await sheet.$("button=Cancel").click();
        await expect(row).toBeFocused();

        await backspaceOnRow(client, "Locations/Target.md");
        await expect(sheet).toHaveText(expect.stringContaining("Delete Target?"));
        await client.keys(Key.Escape);
        await expect(sheet).not.toBeDisplayed();
        await expect(row).toBeFocused();
        await expect(client.$('[role="tab"][aria-selected="true"]')).toHaveText(
          expect.stringContaining("Active"),
        );

        for (const [path, source] of Object.entries(files)) {
          expect(readFileSync(join(root, path), "utf8")).toBe(source);
        }

        await selectLines("Opening", 7, { client });
        await client.keys(Key.Backspace);
        await expect(client.$(".cm-line=Openin")).toBeDisplayed();
        await expect(client.$(".cm-line=Opening")).not.toExist();
        await expect(sheet).not.toBeDisplayed();
      } finally {
        app?.child.kill();
        await app?.exited;
        rmSync(fixture, { recursive: true, force: true });
      }
    });

    it("restores the saved Trash item with Undo, retaining the tab and retrying an occupied path", async () => {
      const filename = `Prep Vibe deletion fixture ${randomUUID()}.md`;
      const source = `${pfmHeader}# Delete target\r\n\r[Keep](Keep.md)\n\nDraft text`;

      const { fixture, root } = fixtureWithNotes({
        [filename]: source,
        "Keep.md": pfmHeader + "# Keep\n\nKeep this note",
      });

      const target = join(root, filename);
      const pause = join(fixture, "pause-save");
      let app;
      let trashed;

      try {
        app = await launchFixture(fixture);
        const { client } = app;
        const targetRow = () => client.$(`button[data-rail-note="${filename}"]`);
        await openCampaign(client);
        await targetRow().click();
        await client.$(activeEditor).waitForDisplayed();
        await commandClick(client, `${activeEditor} [data-note-path]`);
        await expect(client.$('[role="tab"][aria-selected="true"]')).toHaveText(
          expect.stringContaining("Keep"),
        );
        await client.keys([Key.Command, "1"]);
        await expect(client.$(".cm-line=Draft text")).toBeDisplayed();

        await backspaceOnRow(client, filename);
        const sheet = client.$(dialog);
        const move = sheet.$("button=Move to Trash");
        await move.waitForDisplayed();
        await sheet.$("button=Cancel").click();
        await expect(targetRow()).toBeFocused();
        expect(readFileSync(target, "utf8")).toBe(source);

        writeFileSync(pause, "");
        await client.$(activeEditor).click();
        await client.keys([Key.Command, Key.ArrowDown]);
        await client.keys("X");
        await client.waitUntil(() => existsSync(join(fixture, "save-paused")));
        await backspaceOnRow(client, filename);
        await move.click();
        await expect(client.$(dialog)).toHaveText(expect.stringContaining("Saving changes"));
        expect(readFileSync(target, "utf8")).toBe(source);
        unlinkSync(pause);

        await client.waitUntil(() => !existsSync(target));
        await expect(targetRow()).not.toExist();
        await expect(client.$('[role="tab"][aria-selected="true"]')).toHaveText(
          expect.stringContaining("Keep"),
        );
        await expect(client.$(activeEditor)).toBeFocused();
        trashed = join(homedir(), ".Trash", filename);
        const trashedInode = statSync(trashed).ino;
        expect(readFileSync(trashed, "utf8")).toBe(source + "X");

        await client.keys([Key.Command, "z"]);
        await expect(sheet).toHaveText(expect.stringContaining(`Restore ${filename}?`));
        await sheet.$("button=Cancel").click();
        await expect(client.$(activeEditor)).toBeFocused();
        expect(existsSync(target)).toBe(false);

        writeFileSync(target, "# Replacement");
        await client.keys([Key.Command, "z"]);
        await sheet.$("button=Restore").click();
        await expect(sheet).toHaveText(expect.stringContaining("already exists"));
        await expect(sheet).toHaveText(expect.stringContaining(filename));
        expect(readFileSync(target, "utf8")).toBe("# Replacement");
        await sheet.$("button=OK").click();
        unlinkSync(target);

        await client.keys([Key.Command, "z"]);
        await sheet.$("button=Restore").click();
        await expect(targetRow()).toBeDisplayed();
        await expect(client.$('[role="tab"][aria-selected="true"]')).toHaveText(
          expect.stringContaining("Keep"),
        );
        expect(readFileSync(target, "utf8")).toBe(source + "X");
        expect(statSync(target).ino).toBe(trashedInode);
        expect(existsSync(trashed)).toBe(false);
      } finally {
        app?.child.kill();
        await app?.exited;

        if (trashed && existsSync(trashed)) renameSync(trashed, target);
        rmSync(fixture, { recursive: true, force: true });
      }
    });

    it("restores deletions newest first after comparing per-tab history", restoreAcrossTabs);
    it("cleans up inline backlinks and restores only the file", cleanUpAndRestoreBacklinks);
    it("cleans up Markdown references and preserves source writing on restore", cleanUpReferences);
    it(
      "cleans up embeds, links and Room parents and restores only the Location",
      cleanUpLinkedContent,
    );
    it("keeps mixed line endings across successive backlink cleanups", cleanUpSuccessiveTargets);
    it(
      "keeps reading mode aligned when cleanup is the first save of an unmarked note",
      cleanUpWhileReading,
    );
    it(
      "keeps backlinks on Trash failure and reports cleanup failure after deletion",
      reportsDeleteAndCleanupFailures,
    );

    it("names unreadable notes and keeps the target tab open when Trash fails", async () => {
      const { fixture, root } = fixtureWithNotes({
        "Target.md": pfmHeader + "# Target\n\nDraft",
        "Source.md": "# Source",
      });

      const source = join(root, "Source.md");
      let app;

      try {
        app = await launchFixture(fixture);
        const { client } = app;
        await openCampaign(client);
        const row = client.$('button[data-rail-note="Target.md"]');
        await row.click();
        await client.$(activeEditor).waitForDisplayed();
        const sheet = client.$(dialog);

        writeFileSync(source, Buffer.from([255]));
        await backspaceOnRow(client, "Target.md");
        await expect(sheet).toHaveText(expect.stringContaining("Source.md"));
        await expect(sheet.$("button=Move to Trash")).not.toExist();
        await sheet.$("button=Close").click();
        await expect(row).toBeFocused();

        writeFileSync(source, "# Source");
        writeFileSync(join(fixture, "fail-trash"), "");
        await backspaceOnRow(client, "Target.md");
        await sheet.$("button=Move to Trash").waitForDisplayed();
        await sheet.$("button=Move to Trash").click();
        await expect(sheet).toHaveText(expect.stringContaining("couldn’t move this note to Trash"));
        await expect(sheet).toHaveText(expect.stringContaining("Target.md"));
        await sheet.$("button=Close").click();
        await expect(row).toBeFocused();
        await expect(client.$('[role="tab"][aria-selected="true"]')).toHaveText(
          expect.stringContaining("Target"),
        );
        expect(readFileSync(join(root, "Target.md"), "utf8")).toBe(pfmHeader + "# Target\n\nDraft");
      } finally {
        app?.child.kill();
        await app?.exited;
        rmSync(fixture, { recursive: true, force: true });
      }
    });
  });
}

async function restoreAcrossTabs() {
  const id = randomUUID();
  const older = `Older ${id}.md`;
  const newer = `Newer ${id}.md`;

  const { fixture, root } = fixtureWithNotes({
    "Active.md": pfmHeader + "# Active\n\n[Second](Second.md)\n\nOpening",
    "Second.md": pfmHeader + "# Second\n\nDraft",
    [older]: "# Older\r\n\rOlder text",
    [newer]: "# Newer\r\n\rNewer text",
  });

  const chosenTab = '[role="tab"][aria-selected="true"]';
  const row = (path) => `button[data-rail-note="${path}"]`;
  const trashPath = (path) => join(homedir(), ".Trash", path);
  let app;

  const undo = (client) => client.keys([Key.Command, "z"]);

  async function deleteFromRail(client, path) {
    await backspaceOnRow(client, path);
    await client.$(dialog).$("button=Move to Trash").click();
    await expect(client.$(row(path))).not.toExist();
  }

  try {
    app = await launchFixture(fixture);
    const { client } = app;
    const sheet = client.$(dialog);
    await openCampaign(client);
    await client.$(row("Active.md")).click();
    await selectLines("Opening", 7, { client });
    await client.keys("A");
    await commandClick(client, `${activeEditor} [data-note-path]`);
    await expect(client.$(chosenTab)).toHaveText(expect.stringContaining("Second"));
    await deleteFromRail(client, older);
    await undo(client);
    await expect(sheet).toHaveText(expect.stringContaining(`Restore ${older}?`));
    await client.keys(Key.Escape);

    await deleteFromRail(client, newer);
    const newestTrashItem = trashPath(newer);
    await selectLines("Draft", 5, { client });
    await client.keys("B");
    await undo(client);
    await expect(client.$(".cm-line=Draft")).toBeDisplayed();
    await expect(sheet).not.toBeDisplayed();
    await client.keys([Key.Command, Key.Shift, "Z"]);
    await expect(client.$(".cm-line=DraftB")).toBeDisplayed();
    await expect(sheet).not.toBeDisplayed();

    await client.keys([Key.Command, "1"]);
    await expect(client.$(".cm-line=OpeningA")).toBeDisplayed();
    await undo(client);
    await expect(sheet).toHaveText(expect.stringContaining(`Restore ${newer}?`));
    await expect(client.$(".cm-line=OpeningA")).toBeDisplayed();
    renameSync(newestTrashItem, join(fixture, "unavailable.md"));
    await sheet.$("button=Restore").click();
    await expect(sheet).toHaveText(
      expect.stringContaining("couldn’t find the original note in Trash"),
    );
    await expect(sheet).toHaveText(expect.stringContaining(newer));
    await sheet.$("button=OK").click();
    renameSync(join(fixture, "unavailable.md"), newestTrashItem);
    await undo(client);
    await sheet.$("button=Restore").click();
    await expect(client.$(row(newer))).toBeDisplayed();
    await expect(client.$(chosenTab)).toHaveText(expect.stringContaining("Active"));
    expect(readFileSync(join(root, newer), "utf8")).toBe("# Newer\r\n\rNewer text");

    await client.keys([Key.Command, "w"]);
    await expect(client.$(chosenTab)).toHaveText(expect.stringContaining("Second"));
    await client.keys([Key.Command, "w"]);
    await expect(client.$(chosenTab)).not.toExist();
    await undo(client);
    await expect(sheet).toHaveText(expect.stringContaining(`Restore ${older}?`));
    await sheet.$("button=Restore").click();
    await expect(client.$(row(older))).toBeDisplayed();
    await expect(client.$(chosenTab)).not.toExist();
    expect(readFileSync(join(root, older), "utf8")).toBe("# Older\r\n\rOlder text");

    await deleteFromRail(client, older);
    app.child.kill();
    await app.exited;
    app = await launchFixture(fixture);
    await expect(app.client.$(row("Active.md"))).toBeDisplayed();
    await undo(app.client);
    await expect(app.client.$(dialog)).not.toBeDisplayed();
    expect(existsSync(join(root, older))).toBe(false);
  } finally {
    app?.child.kill();
    await app?.exited;

    for (const path of [older, newer]) rmSync(trashPath(path), { force: true });
    rmSync(fixture, { recursive: true, force: true });
  }
}

function surveyLogFixture() {
  const target = `Survey log ${randomUUID().slice(0, 8)}.md`;
  const destination = encodeURIComponent(target);
  const first = `[**Radio log**](${destination}#signal)`;
  const second = `[brack\\[et\\]](${destination})`;
  const third = `[Field report](${destination})`;
  const fourth = `[Archive copy](${destination})`;
  const literal = `\`[Literal](${destination})\``;
  const targetBytes = "\uFEFF# Survey log\r\n\r## Signal\n\nFrequency 29";
  const before = `${pfmHeader}# North tower\r\n\r\n${first} and ${second}.\r\n\r${literal}\n\nFollow-up`;
  const cleaned = `${pfmHeader}# North tower\r\n\r\n**Radio log** and brack\\[et\\].\r\n\r${literal}\n\nFollow-up`;

  const { fixture, root } = fixtureWithNotes({
    [target]: targetBytes,
    "North tower.md": before,
    "Supply room.md": `# Supply room\n\n${third}`,
    "West tower.md": `# West tower\n\n${fourth}`,
  });

  return {
    fixture,
    root,
    target,
    targetBytes,
    before,
    cleaned,
    previews: [first, second, third, fourth],
  };
}

async function previewBacklinks(client, target, expected) {
  await backspaceOnRow(client, target);
  const sheet = client.$(dialog);
  const move = sheet.$("button=Move to Trash");
  await move.waitForDisplayed();
  await expect(sheet.$$("code")).toBeElementsArrayOfSize(expected.length);
  const previews = await sheet.$$("code").map((element) => element.getText());
  expect(previews.sort()).toEqual(expected.sort());

  return { sheet, move };
}

function linkedContentFixture() {
  const anchor = "e61ac0d2-8b78-4fe6-8a11-38d81dca588b";
  const name = `Calibration Deck ${randomUUID().slice(0, 8)}.md`;
  const target = `Locations/${name}`;
  const destination = `../Locations/${encodeURIComponent(name)}`;
  const parent = `parent: ${destination}`;
  const newParent = "parent: ../Locations/West%20Annex.md";
  const inline = `[**Calibration Deck**](${destination})`;
  const summary = `::NoteEmbed[Summary](destination="${destination}")`;
  const block = `::NoteEmbed[Block](destination="${destination}", anchor="${anchor}")`;
  const statBlock = `::NpcStatBlock[Deck guide](note="${destination}")`;
  const type = "type: room\n# Keep this note’s labels\n";
  const properties = "key: '🔑' # preserve exactly\n";
  const metadata = properties + "---\n";
  const gallery = "Rooms/Relay Gallery.md";
  const booth = "Rooms/Observation Booth.md";
  const annex = "Locations/West Annex.md";
  const before = "The handrail overlooks the ";
  const after = "The status lamps remain lit.\n";
  const original = `---\n${type}${parent}\n${metadata}${pfmHeader}# Relay Gallery\n\n${before}${inline}.\n\n${summary}\n\n${block}\n\n${statBlock}\n\n${after}`;
  const cleaned = `---\n${type}${metadata}${pfmHeader}# Relay Gallery\n\n${before}**Calibration Deck**.\n\n\n\n\n${after}`;
  const boothBody = `---\n${pfmHeader}# Observation Booth\n\nA star chart hangs above the console.\n`;

  const boothSource = (header) =>
    "\uFEFF" + `---\n${type}${header}${boothBody}`.replaceAll("\n", "\r\n");

  const location = `---\ntype: location\n---\n${pfmHeader}# Calibration Deck\n\n<!-- prep-vibe:block ${anchor} -->\nThe deck is quiet.\n`;
  const targetBytes = "\uFEFF" + location.replaceAll("\n", "\r\n");

  const { fixture, root } = fixtureWithNotes({
    [gallery]: original,
    [booth]: boothSource(parent + "\n" + properties),
    [target]: targetBytes,
    [annex]: "---\ntype: location\n---\n" + pfmHeader + "# West Annex\n",
  });

  return {
    fixture,
    root,
    gallery,
    booth,
    annex,
    target,
    targetBytes,
    trashed: join(homedir(), ".Trash", name),
    cleaned,
    clearedBooth: boothSource(properties),
    reassignedBooth: boothSource(properties + newParent + "\n"),
    previews: [parent, inline, summary, block, statBlock, parent],
  };
}

function readRoomPlacement(path, parent) {
  const buttons = [...document.querySelectorAll("button[data-rail-note]")];
  const index = buttons.findIndex((button) => button.dataset.railNote === path);
  const parentIndex = buttons.findIndex((button) => button.dataset.railNote === parent);
  const child = buttons[index];
  const parentButton = buttons[parentIndex];

  if (!child) return null;

  const enclosingItem = child.closest("li")?.parentElement?.closest("li");

  return {
    parent: enclosingItem?.querySelector("button[data-rail-note]")?.dataset.railNote ?? null,
    indented: Boolean(
      parentButton &&
      child.getBoundingClientRect().left > parentButton.getBoundingClientRect().left,
    ),
    followsParent: parentIndex >= 0 && index > parentIndex,
  };
}

async function expectRoomPlacement(client, path, parent) {
  const row = `button[data-rail-note="${path}"]`;
  const placement = parent ? `[data-rail-parent="${parent}"]` : ":not([data-rail-parent])";

  await expect(client.$$(row)).toBeElementsArrayOfSize(1);
  await expect(client.$(`${row}${placement}`)).toBeDisplayed();
  expect(await client.execute(readRoomPlacement, path, parent ?? null)).toEqual({
    parent: parent ?? null,
    indented: Boolean(parent),
    followsParent: Boolean(parent),
  });
}

async function expectCleanedGallery(client) {
  const reader = client.$('[aria-label="Note preview"]');
  await expect(reader).toHaveText(expect.stringContaining("The status lamps remain lit."));
  await expect(reader.$("strong=Calibration Deck")).toBeDisplayed();
  await expect(reader.$("[data-note-path]")).not.toExist();
  await expect(reader.$("[data-note-block]")).not.toExist();
}

async function cleanUpLinkedContent() {
  const files = linkedContentFixture();
  const { fixture, root, gallery, booth, annex, target, targetBytes, trashed } = files;
  const row = (path) => `button[data-rail-note="${path}"]`;
  const activeTab = '[role="tab"][aria-selected="true"]';
  let app;

  try {
    app = await launchFixture(fixture);
    const { client } = app;
    await openCampaign(client);
    await expectRoomPlacement(client, gallery, target);
    await expectRoomPlacement(client, booth, target);
    await client.$(row(gallery)).click();
    await client.$(activeEditor).waitForDisplayed();
    await toggleReading(client);
    await expect(client.$$(".note-preview [data-note-block]")).toBeElementsArrayOfSize(3);

    const { sheet, move } = await previewBacklinks(client, target, files.previews);
    captureTestArtifact("linked-content-confirmation.png");
    await client.execute(() => {
      const references = document.querySelector('[aria-label="Incoming references"]');
      references.scrollTop = references.scrollHeight;
    });
    captureTestArtifact("linked-content-embeds.png");
    await move.click();
    await expect(sheet).not.toBeDisplayed();
    expect(existsSync(join(root, target))).toBe(false);
    expect(readFileSync(trashed, "utf8")).toBe(targetBytes);
    expect(readFileSync(join(root, gallery), "utf8")).toBe(files.cleaned);
    expect(readFileSync(join(root, booth), "utf8")).toBe(files.clearedBooth);
    await expectCleanedGallery(client);
    await expectRoomPlacement(client, gallery);
    await expectRoomPlacement(client, booth);
    captureTestArtifact("linked-content-cleaned.png");

    await client.$(row(booth)).click();
    await client.$(".editor-session:not([inert]) .note-content [data-room-parent-choose]").click();
    await client.$(row(annex)).click();
    await expectRoomPlacement(client, booth, annex);
    await client.waitUntil(() => readFileSync(join(root, booth), "utf8") === files.reassignedBooth);
    await client.$(row(gallery)).click();
    await client.$(".cm-line=The status lamps remain lit.").waitForDisplayed();
    await toggleReading(client);
    await expectCleanedGallery(client);
    await client.keys([Key.Command, "z"]);
    await expect(sheet).toHaveText(expect.stringContaining(`Restore ${target.split("/").at(-1)}?`));
    await sheet.$("button=Restore").click();
    await expect(sheet).not.toBeDisplayed();
    await expect(client.$(activeTab)).toHaveText(expect.stringContaining("Relay Gallery"));
    expect(readFileSync(join(root, target), "utf8")).toBe(targetBytes);
    expect(readFileSync(join(root, gallery), "utf8")).toBe(files.cleaned);
    expect(readFileSync(join(root, booth), "utf8")).toBe(files.reassignedBooth);
    await expectRoomPlacement(client, gallery);
    await expectRoomPlacement(client, booth, annex);
    await expect(client.$(row(target))).toBeDisplayed();
    await expectCleanedGallery(client);
    captureTestArtifact("linked-content-restored.png");

    app.child.kill();
    await app.exited;
    app = await launchFixture(fixture, { offline: true });
    await expectRoomPlacement(app.client, gallery);
    await expectRoomPlacement(app.client, booth, annex);
    await expect(app.client.$(row(target))).toBeDisplayed();
  } finally {
    app?.child.kill();
    await app?.exited;
    rmSync(trashed, { force: true });
    rmSync(fixture, { recursive: true, force: true });
  }
}

async function cleanUpSuccessiveTargets() {
  const suffix = randomUUID().slice(0, 8);
  const gate = `Gate ${suffix}.md`;
  const other = `Other ${suffix}.md`;
  const gateLink = "[Gate][ref]";
  const definition = `[ref]: ${encodeURIComponent(gate)}`;
  const otherLink = `[Other](${encodeURIComponent(other)})`;
  const original = `${gateLink}\n\r${definition}\n\nBefore ${otherLink} after.`;

  const { fixture, root } = fixtureWithNotes({
    [gate]: "# Gate",
    [other]: "# Other",
    "Watch.md": original,
  });

  const watch = join(root, "Watch.md");
  const firstCleanup = `Gate\n\r\n\nBefore ${otherLink} after.`;
  let app;

  try {
    app = await launchFixture(fixture);
    const { client } = app;
    await openCampaign(client);

    const first = await previewBacklinks(client, gate, [gateLink, definition]);

    expect(readFileSync(watch, "utf8")).toBe(original);
    await first.move.click();
    await expect(first.sheet).not.toBeDisplayed();
    expect(readFileSync(watch, "utf8")).toBe(firstCleanup);

    const second = await previewBacklinks(client, other, [otherLink]);

    expect(readFileSync(watch, "utf8")).toBe(firstCleanup);
    await second.move.click();
    await expect(second.sheet).not.toBeDisplayed();
    expect(readFileSync(watch, "utf8")).toBe("Gate\n\r\n\nBefore Other after.");
  } finally {
    app?.child.kill();
    await app?.exited;

    for (const target of [gate, other]) rmSync(join(homedir(), ".Trash", target), { force: true });

    rmSync(fixture, { recursive: true, force: true });
  }
}

async function cleanUpAndRestoreBacklinks() {
  const { fixture, root, target, targetBytes, before, cleaned, previews } = surveyLogFixture();
  const north = join(root, "North tower.md");
  const west = join(root, "West tower.md");
  const targetPath = join(root, target);
  const trashed = join(homedir(), ".Trash", target);
  const pause = join(fixture, "pause-save");
  let app;

  try {
    app = await launchFixture(fixture);
    const { client } = app;
    await openCampaign(client);
    const northRow = 'button[data-rail-note="North tower.md"]';
    await client.$(northRow).click();
    await client.$(activeEditor).waitForDisplayed();
    writeFileSync(pause, "");
    await selectLines("Follow-up", 9, { client });
    await client.keys("X");
    await client.waitUntil(() => existsSync(join(fixture, "save-paused")));

    const { sheet, move } = await previewBacklinks(client, target, previews);
    captureTestArtifact("inline-backlink-confirmation.png");
    await move.click();
    await expect(sheet).toHaveText(expect.stringContaining("Saving changes"));
    expect(readFileSync(north, "utf8")).toBe(before);
    unlinkSync(pause);

    await expect(sheet).not.toBeDisplayed();
    await client.waitUntil(() => !existsSync(targetPath));
    expect(readFileSync(trashed, "utf8")).toBe(targetBytes);
    expect(readFileSync(north, "utf8")).toBe(cleaned + "X");
    expect(readFileSync(join(root, "Supply room.md"), "utf8")).toBe(
      "# Supply room\n\nField report",
    );
    expect(readFileSync(west, "utf8")).toBe("# West tower\n\nArchive copy");
    await expect(client.$(".cm-line=Radio log and brack[et].")).toBeDisplayed();
    await expect(client.$(".cm-line=Follow-upX")).toBeDisplayed();

    writeFileSync(west, "# West tower\n\nArchive copy\n\nNew writing");
    unlinkSync(join(root, "Supply room.md"));

    const sourceMetadata = [north, west].map((path) => {
      const { ino, mtimeNs } = statSync(path, { bigint: true });

      return { ino, mtimeNs };
    });

    await client.keys([Key.Command, "z"]);
    await expect(sheet).toHaveText(expect.stringContaining(`Restore ${target}?`));
    await sheet.$("button=Restore").click();
    await expect(sheet).not.toBeDisplayed();
    expect(readFileSync(targetPath, "utf8")).toBe(targetBytes);
    expect(existsSync(trashed)).toBe(false);
    expect(readFileSync(north, "utf8")).toBe(cleaned + "X");
    expect(readFileSync(west, "utf8")).toBe("# West tower\n\nArchive copy\n\nNew writing");
    expect(existsSync(join(root, "Supply room.md"))).toBe(false);
    expect(
      [north, west].map((path) => {
        const { ino, mtimeNs } = statSync(path, { bigint: true });

        return { ino, mtimeNs };
      }),
    ).toEqual(sourceMetadata);

    await client.keys([Key.Command, "z"]);
    await expect(client.$(".cm-line=Follow-up")).toBeDisplayed();
    await client.waitUntil(() => readFileSync(north, "utf8") === cleaned);
    expect(readFileSync(west, "utf8")).toBe("# West tower\n\nArchive copy\n\nNew writing");

    app.child.kill();
    await app.exited;
    app = await launchFixture(fixture);
    await expect(app.client.$(northRow)).toBeDisplayed();
    await expect(app.client.$(`button[data-rail-note="${target}"]`)).toBeDisplayed();
    expect(readFileSync(targetPath, "utf8")).toBe(targetBytes);
    expect(readFileSync(north, "utf8")).toBe(cleaned);
    expect(readFileSync(west, "utf8")).toBe("# West tower\n\nArchive copy\n\nNew writing");
    expect(existsSync(join(root, "Supply room.md"))).toBe(false);
  } finally {
    app?.child.kill();
    await app?.exited;
    rmSync(trashed, { force: true });
    rmSync(fixture, { recursive: true, force: true });
  }
}

function harborReferenceFixture() {
  const target = `Harbor archive ${randomUUID().slice(0, 8)}.md`;
  const destination = encodeURIComponent(target);
  const targetBytes = "\uFEFF# Harbor archive\r\n\rOriginal log\n";
  const full = "[**Survey log**][ARCHIVE]";
  const collapsed = "[archive][]";
  const inline = `[Shift\\[log\\]](${destination})`;
  const shared = "[Chart notes][chart]";
  const stale = `[archive]: <${destination}#log> "Harbor log"`;
  const shadowed = `[ROUTE]: ${destination}`;
  const header = "\uFEFF# Harbor watch\r\n\r\n";
  const surviving = "![Chart][CHART] and [Route details][route]";

  const definitions = [
    stale,
    "[ARCHIVE]: Bridge.md",
    `[chart]: ${destination}#chart`,
    "[CHART]: Bridge.md",
    "[route]: Bridge.md",
    shadowed,
    '[unrelated]: <Bridge.md> "Keep this title"',
    `[ref]: ${destination}`,
  ];

  const unresolved = "[Gate][r%%hidden%%ef]";

  const footer = [
    "",
    "",
    unresolved,
    "",
    ":::Unsupported[Literal region]",
    "",
    shared,
    "",
    ":::",
    "",
    "`[Literal][archive]`",
    "",
    "Watch",
  ].join("\r\n");

  const body = `:::ReadAloud[Harbor briefing]\r\n\r\n${full}, ${collapsed}, ${inline}, ${shared}.\r\n\r\n:::\r\n\r\n`;
  const cleanedBody = `:::ReadAloud[Harbor briefing]\r\n\r\n**Survey log**, archive, Shift\\[log\\], Chart notes.\r\n\r\n:::\r\n\r\n`;
  const source = `${header}${body}${surviving}\r\n\r\n${definitions.join("\r\n")}${footer}`;
  const cleanedDefinitions = ["", ...definitions.slice(1, 5), "", definitions[6], ""].join("\r\n");
  const cleaned = `${header}${cleanedBody}${surviving}\r\n\r\n${cleanedDefinitions}${footer}`;

  const { fixture, root } = fixtureWithNotes({
    [target]: targetBytes,
    "Harbor watch.md": source,
    "Bridge.md": pfmHeader + "# Bridge\n\nContinuing watch",
  });

  return {
    fixture,
    root,
    target,
    targetBytes,
    original: source,
    cleaned,
    previews: [full, collapsed, inline, shared, stale, shadowed, definitions[7]],
  };
}

async function expectHarborBindings(client) {
  const reader = client.$('[aria-label="Note preview"]');
  await expect(reader).toHaveText(expect.stringContaining("Chart and Route details"));
  await expect(reader.$('[data-note-path="Bridge.md"]')).toHaveText("Route details");
}

async function cleanUpReferences() {
  const { fixture, root, target, targetBytes, original, cleaned, previews } =
    harborReferenceFixture();

  const harbor = 'button[data-rail-note="Harbor watch.md"]';
  const source = join(root, "Harbor watch.md");
  const targetPath = join(root, target);
  const trashed = join(homedir(), ".Trash", target);
  let app;

  try {
    app = await launchFixture(fixture);
    const { client } = app;
    await openCampaign(client);
    await client.$(harbor).click();
    const editor = client.$(activeEditor);
    await editor.waitForDisplayed();
    await expect(editor).toHaveText(expect.stringContaining("[Gate][r%%hidden%%ef]"));
    await expect(editor.$$("[data-note-path]")).toBeElementsArrayOfSize(5);
    expect(readFileSync(source).equals(Buffer.from(original))).toBe(true);

    await toggleReading(client);
    await expectHarborBindings(client);
    const reader = client.$('[aria-label="Note preview"]');
    await expect(reader).toHaveText(expect.stringContaining("[Gate][r%%hidden%%ef]"));
    await expect(reader.$$("[data-note-path]")).toBeElementsArrayOfSize(5);

    await client.execute(() =>
      window.__TAURI_INTERNALS__.invoke("emit_test_go_command", { command: "search-notes" }),
    );
    const search = client.$('input[role="combobox"][aria-label="Search Notes"]');
    await search.waitForDisplayed();
    await search.setValue("hidden");
    await expect(client.$('[role="group"][aria-label="content"]')).toHaveText(
      expect.stringContaining("[Gate][r%%hidden%%ef]"),
    );
    await client.keys(Key.Escape);

    const { sheet, move } = await previewBacklinks(client, target, previews);
    captureTestArtifact("reference-backlink-confirmation.png");
    await move.click();
    await expect(sheet).not.toBeDisplayed();
    expect(existsSync(targetPath)).toBe(false);
    expect(readFileSync(trashed).equals(Buffer.from(targetBytes))).toBe(true);
    expect(readFileSync(source).equals(Buffer.from(cleaned))).toBe(true);
    await expectHarborBindings(client);
    await expect(reader.$("strong=Survey log")).toBeDisplayed();
    await expect(reader).toHaveText(expect.stringContaining("[Gate][r%%hidden%%ef]"));
    captureTestArtifact("native-pfm-cleanup.png");

    await toggleReading(client);
    await selectLines("Watch", 5, { client });
    await client.keys("X");
    const later = Buffer.from(cleaned + "X");
    await client.waitUntil(() => readFileSync(source).equals(later));
    await client.$('button[data-rail-note="Bridge.md"]').click();
    await expect(client.$(".cm-line=Continuing watch")).toBeDisplayed();
    await client.keys([Key.Command, "z"]);
    await expect(sheet).toHaveText(expect.stringContaining(`Restore ${target}?`));
    await sheet.$("button=Restore").click();
    await expect(sheet).not.toBeDisplayed();
    expect(readFileSync(targetPath).equals(Buffer.from(targetBytes))).toBe(true);
    expect(readFileSync(source).equals(later)).toBe(true);

    app.child.kill();
    await app.exited;
    app = await launchFixture(fixture);
    await expect(app.client.$(`button[data-rail-note="${target}"]`)).toBeDisplayed();
    await app.client.$(harbor).click();
    await expect(app.client.$(".cm-line=WatchX")).toBeDisplayed();
    await toggleReading(app.client);
    await expectHarborBindings(app.client);
    expect(readFileSync(targetPath).equals(Buffer.from(targetBytes))).toBe(true);
    expect(readFileSync(source).equals(later)).toBe(true);
  } finally {
    app?.child.kill();
    await app?.exited;
    rmSync(trashed, { force: true });
    rmSync(fixture, { recursive: true, force: true });
  }
}

async function reportsDeleteAndCleanupFailures() {
  const target = `Target ${randomUUID().slice(0, 8)}.md`;
  const source = `[Map](../${encodeURIComponent(target)})`;
  const { fixture, root } = fixtureWithNotes({ [target]: "# Target", "Notes/Source.md": source });
  const folder = join(root, "Notes");
  const failure = join(fixture, "fail-trash");
  let app;

  try {
    writeFileSync(failure, "");
    app = await launchFixture(fixture);
    const { client } = app;
    await openCampaign(client);
    await backspaceOnRow(client, target);
    const sheet = client.$(dialog);
    await sheet.$("button=Move to Trash").click();
    await expect(sheet).toHaveText(expect.stringContaining("couldn’t move this note to Trash"));
    expect(readFileSync(join(root, target), "utf8")).toBe("# Target");
    expect(readFileSync(join(folder, "Source.md"), "utf8")).toBe(source);
    await sheet.$("button=Close").click();
    unlinkSync(failure);

    chmodSync(folder, 0o555);
    await backspaceOnRow(client, target);
    await sheet.$("button=Move to Trash").click();
    await expect(sheet).toHaveText(expect.stringContaining("Backlink cleanup stopped"));
    await expect(sheet).toHaveText(expect.stringContaining("Notes/Source.md"));
    await expect(client.$(`button[data-rail-note="${target}"]`)).not.toExist();
    expect(existsSync(join(root, target))).toBe(false);
    expect(readFileSync(join(folder, "Source.md"), "utf8")).toBe(source);
  } finally {
    app?.child.kill();
    await app?.exited;
    chmodSync(folder, 0o755);
    rmSync(join(homedir(), ".Trash", target), { force: true });
    rmSync(fixture, { recursive: true, force: true });
  }
}

async function cleanUpWhileReading() {
  const target = `Target ${randomUUID().slice(0, 8)}.md`;
  const before = `[Map](${encodeURIComponent(target)})\n\n- [ ] Check the radio`;
  const { fixture, root } = fixtureWithNotes({ [target]: "# Target", "Journal.md": before });
  const journal = join(root, "Journal.md");
  let app;

  try {
    app = await launchFixture(fixture);
    const { client } = app;
    await openCampaign(client);
    await client.$('button[data-rail-note="Journal.md"]').click();
    await client.$(activeEditor).waitForDisplayed();
    await toggleReading(client);
    const task = client.$('[aria-label="Note preview"] .note-task-checkbox');
    await task.waitForDisplayed();
    expect(readFileSync(journal, "utf8")).toBe(before);

    await backspaceOnRow(client, target);
    const sheet = client.$(dialog);
    await sheet.$("button=Move to Trash").click();
    await expect(sheet).not.toBeDisplayed();
    expect(readFileSync(journal, "utf8")).toBe("Map\n\n- [ ] Check the radio");
    await task.click();

    const expected = "Map\n\n- [x] Check the radio";
    await client.waitUntil(() => readFileSync(journal, "utf8") === expected);
    await expect(task).toBeSelected();
  } finally {
    app?.child.kill();
    await app?.exited;
    rmSync(join(homedir(), ".Trash", target), { force: true });
    rmSync(fixture, { recursive: true, force: true });
  }
}
