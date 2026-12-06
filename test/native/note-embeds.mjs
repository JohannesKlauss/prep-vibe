import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Key } from "webdriverio";
import { pfmHeader } from "./draft-fixture.mjs";
import { launchFixture, selectLines } from "./webdriver-fixture.mjs";

const sessionName = "Signal at Glass Station";
const sessionSource = "---\ntype: session\n---\n" + pfmHeader + "The session begins.";

const npcSource =
  "---\ntype: npc\n---\n" +
  pfmHeader +
  "# Relay Custodian\n\nOutside the summary.\n\n## At a glance\n\nThe caretaker watches the relay.\n\nThey keep the archive key.";

const clue = "The access log shows a door opening one minute into the future.";
const changedClue = "The access log now shows two doors opening.";
const gallerySource = "# The Relay Gallery\n\n## Features\n\n";
const hostEditor = ".editor-session:not([inert]) .cm-content";

async function openCampaign(client) {
  const button = client.$("button=Open Campaign Folder…");
  await client.waitUntil(async () => (await button.getAttribute("aria-disabled")) === "false");
  await button.click();
}

async function startEmbed(client, note) {
  await client.keys("/");
  await client.$('[role="listbox"][aria-label="Insert"]').waitForDisplayed();
  await client.keys(Key.Enter);
  const search = client.$('input[aria-label="Choose a note"]');
  await client.waitUntil(() => search.isFocused());
  await client.keys(note);
  await client.keys(Key.Enter);
  const contents = client.$('input[aria-label="Choose what to embed"]');
  await client.waitUntil(() => contents.isFocused());
}

async function choosePassage(client) {
  await client.keys("access log");
  const option = client.$('[role="option"][aria-selected="true"]');
  await expect(option).toHaveText(expect.stringContaining("access log"));
  await client.keys(Key.Enter);
}

export function registerNoteEmbedsSuite() {
  describe("local blocks and embeds in WKWebView", () => {
    it("keeps local stats and source anchors across a bundled app restart", async () => {
      const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-embeds-"));
      const root = join(fixture, "Glass Station");
      const session = join(root, "Sessions", sessionName + ".md");
      const npc = join(root, "NPCs", "Relay Custodian.md");
      const room = join(root, "Rooms", "The Relay Gallery.md");
      let app;

      try {
        for (const folder of ["Sessions", "NPCs", "Rooms"]) {
          mkdirSync(join(root, folder), { recursive: true });
        }

        writeFileSync(session, sessionSource);
        writeFileSync(npc, npcSource);
        writeFileSync(room, "\uFEFF" + (pfmHeader + gallerySource + clue).replaceAll("\n", "\r\n"));

        app = await launchFixture(fixture);
        const { client } = app;
        await openCampaign(client);
        await client.$("button=" + sessionName).click();
        await selectLines("The session begins.", "The session begins.".length, { client });
        await client.keys(Key.Enter);
        await client.keys(Key.Enter);
        await client.keys("/");
        await client.$('[role="listbox"][aria-label="Insert"]').waitForDisplayed();
        await client.keys("stat");
        await client.keys(Key.Enter);
        await expect(client.$(".note-field-label=Armor:")).toBeDisplayed();
        await client.keys("7");
        await client.waitUntil(() => readFileSync(session, "utf8").includes("*Hits:* 7"));
        expect(readFileSync(npc, "utf8")).toBe(npcSource);

        await client.keys([Key.Command, Key.ArrowDown]);
        await client.keys(Key.Enter);
        await client.keys(Key.Enter);
        await startEmbed(client, "relay custodian");
        await client.keys(Key.Enter);
        const summary = client.$('[aria-label="Summary"].note-embed');
        await expect(summary).toHaveText(expect.stringContaining("NPC"));
        await expect(summary).toHaveText(
          expect.stringContaining("The caretaker watches the relay."),
        );
        await expect(summary).not.toHaveText(expect.stringContaining("Outside the summary."));

        await startEmbed(client, "the relay gallery");
        await choosePassage(client);
        await expect(client.$('[aria-label="Linked block"].note-embed')).toHaveText(
          expect.stringContaining(clue),
        );
        await client.waitUntil(() => readFileSync(session, "utf8").includes("::NoteEmbed[Block]"));
        const savedHost = readFileSync(session, "utf8");
        const savedRoom = readFileSync(room, "utf8");
        const marker = /<!-- prep-vibe:block ([a-f0-9-]+) -->\r\n/.exec(savedRoom);

        expect(marker).not.toBeNull();
        expect(savedRoom).toBe(
          "\uFEFF" + (pfmHeader + gallerySource).replaceAll("\n", "\r\n") + marker[0] + clue,
        );
        expect(savedHost).toContain(
          '::NoteEmbed[Summary](destination="../NPCs/Relay%20Custodian.md")',
        );
        expect(savedHost).toContain(
          `destination="../Rooms/The%20Relay%20Gallery.md", anchor="${marker[1]}"`,
        );
        expect(readFileSync(npc, "utf8")).toBe(npcSource);

        app.child.kill();
        await app.exited;
        writeFileSync(room, savedRoom.replace(clue, changedClue));

        app = await launchFixture(fixture);
        const reopened = app.client;
        await reopened.$("button=" + sessionName).click();
        await expect(reopened.$(hostEditor + ' [aria-label="Linked block"]')).toHaveText(
          expect.stringContaining(changedClue),
        );
        await expect(reopened.$(hostEditor + ' [aria-label="Summary"]')).toHaveText(
          expect.stringContaining("Relay Custodian"),
        );
        await reopened.$("button=Read").click();
        await expect(reopened.$('.note-reader [aria-label="Linked block"]')).toHaveText(
          expect.stringContaining(changedClue),
        );
        expect(readFileSync(session, "utf8")).toBe(savedHost);
      } finally {
        if (app) {
          app.child.kill();
          await app.exited;
        }

        rmSync(fixture, { recursive: true, force: true });
      }
    });

    it("shows a readable reason for deleted, ambiguous and cyclic targets", async () => {
      const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-unavailable-embeds-"));
      const root = join(fixture, "Glass Station");
      const anchor = "6a92bca9-6395-46e7-9e1d-33212c6ebc23";
      const marker = `<!-- prep-vibe:block ${anchor} -->`;

      const embed = (name) => `::NoteEmbed[Block](destination="${name}.md", anchor="${anchor}")`;

      const host = [sessionSource, embed("Deleted"), embed("Duplicate"), embed("Recursive")].join(
        "\n\n",
      );

      let app;

      try {
        mkdirSync(root);
        writeFileSync(join(root, sessionName + ".md"), host);
        writeFileSync(join(root, "Deleted.md"), pfmHeader + marker + "\n\nUnrelated paragraph.");
        writeFileSync(
          join(root, "Duplicate.md"),
          pfmHeader + marker + "\nFirst passage.\n\n" + marker + "\nSecond passage.",
        );
        writeFileSync(
          join(root, "Recursive.md"),
          pfmHeader + marker + "\n## Recursive section\n\n" + embed("Recursive"),
        );

        app = await launchFixture(fixture);
        const { client } = app;
        await openCampaign(client);
        await client.$("button=" + sessionName).click();
        await client.$("button=Read").click();
        const reader = client.$('[aria-label="Note preview"]');

        for (const reason of [
          "This passage is no longer in the source note.",
          "More than one passage uses this anchor in the source note.",
          "This embed would show content that is already being shown.",
        ]) {
          await expect(reader).toHaveText(expect.stringContaining(reason));
        }

        expect(readFileSync(join(root, sessionName + ".md"), "utf8")).toBe(host);
      } finally {
        if (app) {
          app.child.kill();
          await app.exited;
        }

        rmSync(fixture, { recursive: true, force: true });
      }
    });
  });
}
