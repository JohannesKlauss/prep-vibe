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
import { join } from "node:path";
import { Key } from "webdriverio";
import { pfmHeader } from "./draft-fixture.mjs";
import { launchFixture, paste, selectLines } from "./webdriver-fixture.mjs";

async function withCreationFixture(run) {
  const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-create-"));
  const root = join(fixture, "Glass Station");
  const source = join(root, "Sessions", "Link Draft.md");
  mkdirSync(join(root, "Sessions"), { recursive: true });
  mkdirSync(join(root, "NPCs"));
  mkdirSync(join(root, "Notes"));
  writeFileSync(source, pfmHeader + "# Link Draft\r\n\r\nRecord.");
  let app;

  async function openFixture(mode = "choose", offline = false) {
    app = await launchFixture(fixture, { offline });
    const client = app.client;

    // On relaunch the startup button disappears as the remembered campaign loads.
    // Wait for that campaign rather than racing the chooser against restoration.
    if (mode === "choose") {
      const open = client.$('.start button[aria-disabled="false"]');
      await open.waitForDisplayed({ timeout: 15_000 });
      await open.click();
    }

    const note = client.$("button=Link Draft");
    await note.waitForDisplayed({ timeout: 15_000 });
    await note.click();

    return client;
  }

  async function interrupt() {
    app.child.kill("SIGKILL");
    await app.exited;
    app = undefined;
  }

  try {
    await run({ fixture, root, source, openFixture, interrupt });
  } finally {
    if (app) {
      app.child.kill();
      await app.exited;
    }

    rmSync(fixture, { recursive: true, force: true });
  }
}

async function submitCreateAtCaret(client, title, type = "General note") {
  await client.keys([" ", "@"]);
  await paste({ "text/plain": title }, client);
  const steps = ["General note", "Session", "NPC", "Room"].indexOf(type);
  const create = client.$(".note-type-picker").$("button*=Create");
  const selected = client.$('[role="option"][aria-selected="true"]');

  await client.waitUntil(
    async () => (await create.isDisplayed()) || (await selected.isDisplayed()),
  );

  if (await create.isDisplayed()) await client.keys([Key.ArrowUp, Key.Enter]);

  await selected.waitForDisplayed();
  await client.keys([...Array(steps).fill(Key.ArrowDown), Key.Enter]);
}

async function startCreate(client, title, type) {
  await selectLines("Record.", 7, { client });
  await submitCreateAtCaret(client, title, type);
}

export function registerCreateAndLinkSuite() {
  describe("Create and Link in bundled WKWebView", () => {
    it("writes exact Unicode PFM and resolves a folder-scoped link after reopen", async () => {
      await withCreationFixture(async ({ root, source, openFixture, interrupt }) => {
        const title = "Écho [船] #2?";
        const npc = join(root, "NPCs", title + ".md");
        const folder = "notes";
        renameSync(join(root, "Notes"), join(root, "Staging"));
        renameSync(join(root, "Staging"), join(root, folder));
        const target = join(root, folder, title + ".md");
        const targetText = pfmHeader + "# Écho \\[船\\] \\#2?\n\n";
        const npcText = pfmHeader + "# An existing NPC";
        writeFileSync(npc, npcText);
        const client = await openFixture();

        await startCreate(client, title);
        const line = "Record. Écho [船] #2?";
        await client.$(".cm-line=" + line).waitForDisplayed();
        expect(readdirSync(root)).not.toContain("Notes");
        expect(
          await client.execute(() => document.activeElement?.classList.contains("cm-content")),
        ).toBe(true);
        await client.keys([" ", "g", "o"]);

        const sourceText =
          pfmHeader +
          `# Link Draft\r\n\r\nRecord. [Écho \\[船\\] #2?](<../${folder}/%C3%89cho%20%5B%E8%88%B9%5D%20%232%3F.md>) go`;

        await client.waitUntil(() => readFileSync(source, "utf8") === sourceText);
        expect(readFileSync(target)).toEqual(Buffer.from(targetText));
        expect(readFileSync(npc, "utf8")).toBe(npcText);

        await interrupt();
        const reopened = await openFixture("restore");
        await reopened.$("button=Read").click();
        await reopened
          .$(`.note-reader [data-note-path="${folder}/Écho [船] #2?.md"]`)
          .waitForDisplayed();
        expect(readFileSync(source)).toEqual(Buffer.from(sourceText));
        expect(readFileSync(target)).toEqual(Buffer.from(targetText));
      });
    });

    it("reopens Unicode NPC and Room starters offline with their relative links", async () => {
      await withCreationFixture(async ({ root, source, openFixture, interrupt }) => {
        renameSync(join(root, "NPCs"), join(root, "Staging"));
        renameSync(join(root, "Staging"), join(root, "npcs"));
        mkdirSync(join(root, "rooms"));
        const client = await openFixture();
        const npc = "Écho 船";
        const room = "Dépôt 冷蔵";
        await startCreate(client, npc, "NPC");
        await client.$(".cm-line=Record. Écho 船").waitForDisplayed();
        await submitCreateAtCaret(client, room, "Room");
        await client.$(".cm-line=Record. Écho 船 Dépôt 冷蔵").waitForDisplayed();

        const npcPath = `npcs/${npc}.md`;
        const roomPath = `rooms/${room}.md`;

        const linked =
          pfmHeader +
          "# Link Draft\r\n\r\nRecord. [Écho 船](<../npcs/%C3%89cho%20%E8%88%B9.md>) " +
          "[Dépôt 冷蔵](<../rooms/D%C3%A9p%C3%B4t%20%E5%86%B7%E8%94%B5.md>)";

        await interrupt();
        const reopened = await openFixture("restore", true);
        await reopened.$("button=Read").click();
        expect(readFileSync(source)).toEqual(Buffer.from(linked));
        expect(readdirSync(root).sort()).toEqual(["Notes", "Sessions", "npcs", "rooms"]);

        for (const [path, title, type, body] of [
          [npcPath, npc, "npc", "## At a glance\n\n**Role:**\n\n**Wants:**\n\n## Notes\n\n"],
          [roomPath, room, "room", "## First impression\n\n## Features\n\n## Complications\n\n"],
        ]) {
          await reopened.$(`.note-reader [data-note-path="${path}"]`).waitForDisplayed();
          expect(readFileSync(join(root, path))).toEqual(
            Buffer.from(`---\ntype: ${type}\n---\n${pfmHeader}# ${title}\n\n${body}`),
          );
        }

        for (const [title, label] of [
          [npc, "NPC"],
          [room, "Room"],
        ]) {
          await reopened.$(`button=${title}`).click();
          await expect(reopened.$(".editor-session:not([inert]) .note-body")).toHaveAttribute(
            "data-note-type",
            label,
          );
        }
      });
    });

    it("keeps a raced destination untouched and orders later typing on the editable query", async () => {
      await withCreationFixture(async ({ fixture, root, source, openFixture }) => {
        const client = await openFixture();
        const pause = join(fixture, "pause-create-intent");
        writeFileSync(pause, "");
        await startCreate(client, "Claimed");
        await client.waitUntil(() => existsSync(join(fixture, "create-intent-paused")));

        const target = join(root, "Notes", "Claimed.md");
        writeFileSync(target, "# Another writer’s note\n");
        await client.keys("X");
        unlinkSync(pause);
        await client.$('p[role="alert"]').waitForDisplayed();
        await client.waitUntil(() => readFileSync(source, "utf8").endsWith("Record. @ClaimedX"));
        expect(readFileSync(target, "utf8")).toBe("# Another writer’s note\n");
        expect(
          await client.execute(() => document.activeElement?.classList.contains("cm-content")),
        ).toBe(true);
        await client.$('[role="option"][aria-selected="true"]').waitForDisplayed();
        await client.keys(Key.Enter);
        await client.$(".cm-line=Record. ClaimedX").waitForDisplayed();
      });
    });

    for (const stage of ["target", "source"]) {
      it(`resumes exactly once after interruption after the ${stage} write`, async () => {
        await withCreationFixture(async ({ fixture, root, source, openFixture, interrupt }) => {
          const client = await openFixture();
          const pause = join(fixture, `pause-create-${stage}`);
          writeFileSync(pause, "");
          await startCreate(client, "Archive");
          await client.waitUntil(() => existsSync(join(fixture, `create-${stage}-paused`)));
          await interrupt();
          unlinkSync(pause);

          const reopened = await openFixture("restore");
          await reopened.$(".cm-line=Record. Archive").waitForDisplayed();
          expect(readFileSync(source, "utf8")).toBe(
            pfmHeader + "# Link Draft\r\n\r\nRecord. [Archive](<../Notes/Archive.md>)",
          );
          expect(readdirSync(join(root, "Notes"))).toEqual(["Archive.md"]);
          expect(readFileSync(join(root, "Notes", "Archive.md"), "utf8")).toBe(
            pfmHeader + "# Archive\n\n",
          );
        });
      });
    }

    it("offers the retained query if either file changed during an interruption", async () => {
      await withCreationFixture(async ({ fixture, root, source, openFixture, interrupt }) => {
        const client = await openFixture();
        const pause = join(fixture, "pause-create-target");
        writeFileSync(pause, "");
        await startCreate(client, "Archive");
        await client.waitUntil(() => existsSync(join(fixture, "create-target-paused")));
        await interrupt();
        unlinkSync(pause);

        const target = join(root, "Notes", "Archive.md");
        const external = pfmHeader + "# Link Draft\n\nExternal source";
        writeFileSync(source, external);
        writeFileSync(target, "# External target");
        const reopened = await openFixture("restore");
        const review = reopened.$("dialog[open]");
        await review.waitForDisplayed();
        expect(await review.getText()).toContain("Review recovered changes");
        expect(await review.getText()).toContain("Record. @Archive");
        expect(readFileSync(source, "utf8")).toBe(external);
        expect(readFileSync(target, "utf8")).toBe("# External target");
      });
    });

    it("can restore the retained draft when the source was deleted", async () => {
      await withCreationFixture(async ({ fixture, root, source, openFixture, interrupt }) => {
        const client = await openFixture();
        const pause = join(fixture, "pause-create-target");
        writeFileSync(pause, "");
        await startCreate(client, "Archive");
        await client.waitUntil(() => existsSync(join(fixture, "create-target-paused")));
        await interrupt();
        unlinkSync(pause);
        unlinkSync(source);

        const reopened = await openFixture("restore");
        const review = reopened.$("dialog[open]");
        await review.waitForDisplayed();
        expect(await review.getText()).toContain("The original note is missing.");
        expect(existsSync(source)).toBe(false);
        await reopened.$("button=Restore Recovered Draft").click();
        await reopened.$(".cm-line=Record. @Archive").waitForDisplayed();
        expect(readFileSync(source, "utf8")).toBe(
          pfmHeader + "# Link Draft\r\n\r\nRecord. @Archive",
        );
        expect(readFileSync(join(root, "Notes", "Archive.md"), "utf8")).toBe(
          pfmHeader + "# Archive\n\n",
        );
      });
    });

    it("offers the retained draft when the source path is occupied by a directory", async () => {
      await withCreationFixture(async ({ fixture, source, openFixture, interrupt }) => {
        const client = await openFixture();
        const pause = join(fixture, "pause-create-target");
        writeFileSync(pause, "");
        await startCreate(client, "Archive");
        await client.waitUntil(() => existsSync(join(fixture, "create-target-paused")));
        await interrupt();
        unlinkSync(pause);
        unlinkSync(source);
        mkdirSync(source);
        writeFileSync(join(source, "External.md"), "Keep this file");

        const reopened = await openFixture("restore");
        const review = reopened.$("dialog[open]");
        await review.waitForDisplayed();
        expect(await review.getText()).toContain("The original note is unavailable.");
        expect(await review.getText()).toContain("Record. @Archive");
        await reopened.$("button=Keep External Change").click();
        await review.waitForDisplayed({ reverse: true });
        expect(readFileSync(join(source, "External.md"), "utf8")).toBe("Keep this file");
      });
    });
  });
}
