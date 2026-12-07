import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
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

    it("waits for the pending save, puts the saved bytes in macOS Trash, and focuses the adjacent document", async () => {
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
        const journal = join(fixture, "isolated-state", "delete-intents");
        const [record] = readdirSync(journal);
        trashed = JSON.parse(readFileSync(join(journal, record), "utf8")).trash_item;
        expect(basename(dirname(trashed))).toBe(".Trash");
        expect(basename(trashed)).toBe(filename);
        expect(readFileSync(trashed, "utf8")).toBe(source + "X");
      } finally {
        app?.child.kill();
        await app?.exited;

        if (trashed) renameSync(trashed, target);
        rmSync(fixture, { recursive: true, force: true });
      }
    });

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
