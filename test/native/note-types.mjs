import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pfmHeader } from "./draft-fixture.mjs";
import { launchFixture, paste, selectLines } from "./webdriver-fixture.mjs";

const types = ["General", "Session", "NPC", "Room", "Location", "Item", "Faction"];
const npcYaml = 'type: npc\ntags: ["Glass", "Crew"]\nprivate: Keep this\n';
const npcHeader = '\uFEFF---\r\ntype: npc\rtags: ["Glass", "Crew"]\nprivate: Keep this\r\n---\r\n';

const legacyHeaders = {
  Missing: "---\r\nprivate: Keep this\r---\n",
  Unknown: "---\r\ntype: creature\r---\n",
  Duplicate: "---\r\ntype: npc\rtype: room\n---\r\n",
  Malformed: "---\r\ntype: [npc\r---\n",
  TOML: '+++\r\n[note]\rtype = "npc"\n+++\r\n',
};

async function openNote(client, name, label) {
  await client.$(`button=${name}`).click();
  await expect(client.$(".editor-session:not([inert]) .note-body")).toHaveAttribute(
    "data-note-type",
    label,
  );
}

export function registerNoteTypeSuite() {
  describe("frontmatter note types in WKWebView", () => {
    let fixture;
    let rooms;
    let app;
    let catalog;

    before(async () => {
      fixture = mkdtempSync(join(tmpdir(), "prep-vibe-note-types-"));
      rooms = join(fixture, "Glass Station", "Rooms");
      mkdirSync(rooms, { recursive: true });

      for (const type of types) {
        const source =
          type === "NPC"
            ? npcHeader + pfmHeader + "Old opening\n\nOld ending"
            : `---\ntype: ${type.toLowerCase()}\n---\n${pfmHeader}# Glass ${type}\n\nA field note.`;

        writeFileSync(join(rooms, `Glass ${type}.md`), source);
      }

      for (const [name, header] of Object.entries(legacyHeaders)) {
        for (const format of ["PFM", "Obsidian"]) {
          writeFileSync(join(rooms, `${name} ${format}.md`), `${header}Old body`);
        }
      }

      app = await launchFixture(fixture);
      const { client } = app;
      const open = client.$("button=Open Campaign Folder…");
      await client.waitUntil(async () => (await open.getAttribute("aria-disabled")) === "false");

      catalog = await client.execute(() => window.__TAURI_INTERNALS__.invoke("choose_and_open"));
      await open.click();
    });

    after(async () => {
      app?.child.kill();
      await app?.exited;

      if (fixture) rmSync(fixture, { recursive: true, force: true });
    });

    it("opens all seven catalogued types, including different types in the same folder", async () => {
      const { client } = app;
      expect(catalog.status).toBe("ok");

      for (const type of types) {
        const name = `Glass ${type}`;
        const entry = catalog.value.notes.find(({ path }) => path === `Rooms/${name}.md`);
        expect(entry.yamlFrontmatterLf).toBe(
          type === "NPC" ? npcYaml : `type: ${type.toLowerCase()}\n`,
        );
        await openNote(client, name, type === "General" ? null : type);
      }

      await openNote(client, "Glass General", null);
      await client.$("button=Read").click();
      await expect(client.$(".note-reader h1")).toHaveText("Glass General");
      await expect(client.$(".editor-session:not([inert]) .note-body")).toHaveAttribute(
        "data-note-type",
        null,
      );
    });

    it("preserves the NPC header byte for byte when its entire body changes", async () => {
      const { client } = app;
      await openNote(client, "Glass NPC", "NPC");
      await selectLines("Old opening", 0, {
        focusText: "Old ending",
        focusOffset: "Old ending".length,
        client,
      });
      await paste({ "text/plain": "The relay is operational." }, client);

      const note = join(rooms, "Glass NPC.md");
      const expected = npcHeader + pfmHeader + "The relay is operational.";
      await client.waitUntil(() => readFileSync(note).equals(Buffer.from(expected)));
      await openNote(client, "Glass Room", "Room");
      await openNote(client, "Glass NPC", "NPC");
      await expect(client.$(".cm-content")).toHaveText(
        expect.stringContaining("The relay is operational."),
      );
      await client.$("button=Read").click();
      await expect(client.$(".note-reader h1")).toHaveText("Glass NPC");
    });

    it("opens legacy metadata as General and preserves it when saving in either format", async () => {
      const { client } = app;

      for (const [name, header] of Object.entries(legacyHeaders)) {
        for (const [format, choice] of [
          ["PFM", "Open as PFM"],
          ["Obsidian", "Import Obsidian Markdown"],
        ]) {
          const title = `${name} ${format}`;
          const note = join(rooms, `${title}.md`);
          await client.$(`button=${title}`).click();
          await client.$(`button=${choice}`).click();
          await expect(client.$(".editor-session:not([inert]) .note-body")).toHaveAttribute(
            "data-note-type",
            null,
          );
          await selectLines("Old body", 0, { client });
          await client.keys("X");
          await client.waitUntil(
            () => {
              const saved = readFileSync(note);

              return (
                saved.subarray(0, Buffer.byteLength(header)).equals(Buffer.from(header)) &&
                saved.includes("XOld body")
              );
            },
            { timeoutMsg: `Expected a saved ${title} note with its original metadata` },
          );
        }
      }
    });
  });
}
