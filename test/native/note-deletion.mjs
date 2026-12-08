import {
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
import { commandClick, launchFixture, selectLines } from "./webdriver-fixture.mjs";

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
  await client.execute((path) => {
    Array.from(document.querySelectorAll("button[data-rail-note]"))
      .find((button) => button.dataset.railNote === path)
      .focus();
  }, path);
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
        "[Ref][target] and [target]",
        "",
        "[target]: ../Locations/Target.md",
        "",
        '::NoteEmbed[Summary](destination="../Locations/Target.md")',
        "",
        '::NpcStatBlock[Card](note="../Locations/Target.md")',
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
        const item = client.$('[role="menuitem"]');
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
          "[target]:",
          "NoteEmbed",
          "NpcStatBlock",
          "parent:",
        ]) {
          await expect(sheet).toHaveText(expect.stringContaining(excerpt));
        }

        await expect(sheet.$("button=Move to Trash")).not.toExist();
        await sheet.$("button=Close").click();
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
        await openCampaign(client);
        await client.$("button=Delete target").click();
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
        await expect(client.$("button=Delete target")).toBeFocused();
        expect(readFileSync(target, "utf8")).toBe(source);

        writeFileSync(pause, "");
        await selectLines("Draft text", 10, { client });
        await client.keys("X");
        await client.waitUntil(() => existsSync(join(fixture, "save-paused")));
        await backspaceOnRow(client, filename);
        await move.click();
        await expect(client.$(dialog)).toHaveText(expect.stringContaining("Saving changes"));
        expect(readFileSync(target, "utf8")).toBe(source);
        unlinkSync(pause);

        await client.waitUntil(() => !existsSync(target));
        await expect(client.$("button=Delete target")).not.toExist();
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
        await expect(client.$("button=Delete target")).toBeDisplayed();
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

    it("cleans up inline backlinks and restores them around later writing", restoreInlineBacklinks);

    it(
      "retries unconfirmed Delete and Restore using their journaled requests",
      retryUnconfirmedMutations,
    );

    it("restores deletions newest first after comparing per-tab history", restoreAcrossTabs);

    it("names unreadable and changed notes and keeps the target tab open when Trash fails", async () => {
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
        await backspaceOnRow(client, "Target.md");
        await sheet.$("button=Move to Trash").waitForDisplayed();
        writeFileSync(source, "# Source\n\n[New backlink](Target.md)");
        await sheet.$("button=Move to Trash").click();
        await expect(sheet).toHaveText(expect.stringContaining("The campaign’s notes changed"));
        await expect(sheet).toHaveText(expect.stringContaining("Source.md"));
        await sheet.$("button=Close").click();
        await expect(row).toBeFocused();
        await expect(client.$('[role="tab"][aria-selected="true"]')).toHaveText(
          expect.stringContaining("Target"),
        );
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

async function expectBacklinkPreview(sheet, excerpts) {
  await expect(sheet.$$("code")).toBeElementsArrayOfSize(excerpts.length);

  for (const excerpt of excerpts) {
    await expect(sheet).toHaveText(expect.stringContaining(excerpt));
  }
}

async function editAndUndoAfterCleanup(client, name) {
  const sheet = client.$(dialog);
  await client.keys([Key.Command, "z"]);
  await expect(sheet).toHaveText(expect.stringContaining(`Restore ${name}?`));
  await sheet.$("button=Cancel").click();
  await selectLines("Draft textX", 11, { client });
  await client.keys("Y");
  await client.keys([Key.Command, "z"]);
  await expect(client.$(".cm-line=Draft textX")).toBeDisplayed();
  await expect(client.$(`${activeEditor} [data-note-path]`)).not.toExist();
  await client.keys([Key.Command, Key.Shift, "Z"]);
  await expect(client.$(".cm-line=Draft textXY")).toBeDisplayed();
  await client.$('button[data-rail-note="Keep.md"]').click();
  await expect(client.$(".cm-line=Unrelated")).toBeDisplayed();
}

async function restoreInlineBacklinks() {
  const name = `Target ${randomUUID()}.md`;
  const target = `Locations/${name}`;
  const link = `../${target.replaceAll(" ", "%20")}`;
  const first = `[_Harbor_ and *docks*](${link}#north)`;
  const second = `[read [map]](${link})`;
  const edge = `[1. item](${link})`;
  const literal = "`" + first + "`";
  const opening = pfmHeader + "# Source\r\n\rDraft text\n\n";
  const original = opening + `${first} then ${second}\r\n\r${literal}\n`;
  const cleaned = opening + `_Harbor_ and *docks* then read \\[map\\]\r\n\r${literal}\n`;
  const other = pfmHeader + "# Other\n\n" + edge + "\r\n";
  const otherCleaned = pfmHeader + "# Other\n\n1\\. item\r\n";
  const targetBytes = pfmHeader + "# Harbor\r\n\r## North\n";

  const { fixture, root } = fixtureWithNotes({
    [target]: targetBytes,
    "Notes/Source.md": original,
    "Notes/Other.md": other,
    "Keep.md": pfmHeader + "# Keep\n\nUnrelated",
  });

  const source = join(root, "Notes/Source.md");
  const otherPath = join(root, "Notes/Other.md");
  const pause = join(fixture, "pause-save");
  const trash = join(homedir(), ".Trash", name);
  let app;

  const drafted = (text, append) => text.replace("Draft text", "Draft text" + append);
  const undo = (client) => client.keys([Key.Command, "z"]);

  try {
    app = await launchFixture(fixture);
    const { client } = app;
    const sheet = client.$(dialog);
    await openCampaign(client);
    await client.$('button[data-rail-note="Notes/Source.md"]').click();
    await client.$(activeEditor).waitForDisplayed();

    writeFileSync(pause, "");
    await selectLines("Draft text", 10, { client });
    await client.keys("X");
    await client.waitUntil(() => existsSync(join(fixture, "save-paused")));
    await backspaceOnRow(client, target);
    await expectBacklinkPreview(sheet, [first, second, edge]);
    await sheet.$("button=Move to Trash").click();
    await expect(sheet).toHaveText(expect.stringContaining("Saving changes"));
    expect(readFileSync(source, "utf8")).toBe(original);
    unlinkSync(pause);

    await expect(sheet).not.toBeDisplayed();
    await expect(client.$(activeEditor)).toBeFocused();
    expect(existsSync(join(root, target))).toBe(false);
    expect(readFileSync(source, "utf8")).toBe(drafted(cleaned, "X"));
    expect(readFileSync(otherPath, "utf8")).toBe(otherCleaned);
    await expect(client.$(".cm-line=Draft textX")).toBeDisplayed();
    await expect(client.$(`${activeEditor} [data-note-path]`)).not.toExist();

    await editAndUndoAfterCleanup(client, name);

    // Two copies give the same inverse patch two possible locations.
    const ambiguous = otherCleaned + "\n" + otherCleaned;
    writeFileSync(otherPath, ambiguous);
    await undo(client);
    await sheet.$("button=Restore").click();
    await expect(sheet).toHaveText(expect.stringContaining("Notes/Other.md"));
    expect(existsSync(join(root, target))).toBe(false);
    expect(readFileSync(source, "utf8")).toBe(drafted(cleaned, "XY"));
    expect(readFileSync(otherPath, "utf8")).toBe(ambiguous);
    await sheet.$("button=OK").click();

    writeFileSync(otherPath, otherCleaned);
    await undo(client);
    await sheet.$("button=Restore").click();
    await expect(sheet).not.toBeDisplayed();
    expect(readFileSync(join(root, target), "utf8")).toBe(targetBytes);
    expect(readFileSync(source, "utf8")).toBe(drafted(original, "XY"));
    expect(readFileSync(otherPath, "utf8")).toBe(other);
    await expect(client.$(".cm-line=Unrelated")).toBeDisplayed();

    app.child.kill();
    await app.exited;
    app = await launchFixture(fixture);
    await expect(app.client.$('button[data-rail-note="Notes/Source.md"]')).toBeDisplayed();
    await app.client.$('button[data-rail-note="Notes/Source.md"]').click();
    await expect(app.client.$(`${activeEditor} [data-note-path]`)).toBeDisplayed();
    await expect(app.client.$(".cm-line=Draft textXY")).toBeDisplayed();
  } finally {
    app?.child.kill();
    await app?.exited;
    rmSync(trash, { force: true });
    rmSync(fixture, { recursive: true, force: true });
  }
}

async function retryRestoreAfterUnavailableJournal(client, fixture, target) {
  const sheet = client.$(dialog);

  writeFileSync(join(fixture, "unconfirmed-restore"), "");
  await client.keys([Key.Command, "z"]);
  await sheet.$("button=Restore").click();
  await expect(sheet).toHaveText(expect.stringContaining("Couldn’t restore note"));
  expect(existsSync(target)).toBe(true);
  await sheet.$("button=OK").click();

  writeFileSync(join(fixture, "unavailable-restore-journal"), "");
  await client.keys([Key.Command, "z"]);
  await sheet.$("button=Restore").click();
  await expect(sheet).toHaveText(expect.stringContaining("saved campaign state"));
  await sheet.$("button=OK").click();

  await client.keys([Key.Command, "z"]);
  await sheet.$("button=Restore").click();
  await expect(sheet).not.toBeDisplayed();
}

async function retryUnconfirmedMutations() {
  const name = `Harbor ${randomUUID()}.md`;
  const linked = pfmHeader + `# Source\r\n\r[Harbor](<${name}>)\n`;
  const cleaned = pfmHeader + "# Source\r\n\rHarbor\n";

  const { fixture, root } = fixtureWithNotes({
    [name]: pfmHeader + "# Harbor\r\n",
    "Source.md": linked,
  });

  const target = join(root, name);
  const source = join(root, "Source.md");
  let app;

  try {
    app = await launchFixture(fixture);
    const { client } = app;
    const sheet = client.$(dialog);
    await openCampaign(client);
    await client.$('button[data-rail-note="Source.md"]').click();
    await client.$(activeEditor).waitForDisplayed();

    writeFileSync(join(fixture, "unconfirmed-delete"), "");
    await backspaceOnRow(client, name);
    await sheet.$("button=Move to Trash").click();
    await expect(sheet.$("button=Retry deletion")).toBeDisplayed();
    expect(existsSync(target)).toBe(false);
    expect(readFileSync(source, "utf8")).toBe(cleaned);

    await sheet.$("button=Close").click();
    await backspaceOnRow(client, name);
    await sheet.$("button=Retry deletion").click();
    await expect(sheet).not.toBeDisplayed();
    await expect(client.$(activeEditor)).toBeFocused();
    await expect(client.$("button=Harbor")).not.toExist();

    await retryRestoreAfterUnavailableJournal(client, fixture, target);
    await expect(client.$("button=Harbor")).toBeDisplayed();
    await expect(client.$(`${activeEditor} [data-note-path]`)).toBeDisplayed();
    expect(readFileSync(source, "utf8")).toBe(linked);
  } finally {
    app?.child.kill();
    await app?.exited;
    rmSync(join(homedir(), ".Trash", name), { force: true });
    rmSync(fixture, { recursive: true, force: true });
  }
}
