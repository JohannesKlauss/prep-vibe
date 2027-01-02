import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Key } from "webdriverio";
import { pfmHeader } from "./draft-fixture.mjs";
import { commandClick, launchFixture, selectLines, toggleReading } from "./webdriver-fixture.mjs";
import { captureTestArtifact } from "./wdio.conf.mjs";

const clueAnchor = "6a92bca9-6395-46e7-9e1d-33212c6ebc23";
const statsAnchor = "6a92bca9-6395-46e7-9e1d-33212c6ebc24";
const missingAnchor = "6a92bca9-6395-46e7-9e1d-33212c6ebc25";
const duplicateAnchor = "6a92bca9-6395-46e7-9e1d-33212c6ebc26";
const marker = (id) => `<!-- prep-vibe:block ${id} -->`;
const galleryPath = "The Relay Gallery.md";
const galleryDestination = "The%20Relay%20Gallery.md";
const sessionTitle = "Signal at Glass Station";
const galleryTitle = "The Relay Gallery";
const opening = "The receiver repeats the crew manifest until the station answers.";
const handoff = "The session waits.";
const clue = "The access log shows a door opening one minute into the future.";
const spacer = (length) => "The relay echoes across the station.\n\n".repeat(length);
const embed = (destination, id) => `<NoteEmbed destination="${destination}" anchor="${id}" />`;
const activeEditor = ".editor-session:not([inert]) .cm-content";
const selectedTab = '[role="tab"][aria-selected="true"] .tab-label';

function sourceFixture() {
  const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-source-navigation-"));
  const root = join(fixture, "Glass Station");
  const session = join(root, sessionTitle + ".md");
  const gallery = join(root, galleryPath);

  mkdirSync(root);
  writeFileSync(
    session,
    [
      `${pfmHeader}# ${sessionTitle}\n\n${opening}`,
      spacer(40),
      handoff,
      embed(galleryDestination, clueAnchor),
      `[Read the access log](${galleryDestination}#${clueAnchor})`,
      embed("Relay%20Custodian.md", statsAnchor),
      `<NoteEmbed destination="Relay%20Custodian.md" />`,
      embed("Missing.md", missingAnchor),
      embed("Duplicate.md", duplicateAnchor),
      "[Dispatch notes](Dispatch.md)",
    ].join("\n\n"),
  );
  writeFileSync(gallery, gallerySource());
  writeFileSync(
    join(root, "Relay Custodian.md"),
    [
      "---\ntype: npc\n---",
      pfmHeader + "# Relay Custodian",
      "## At a glance\n\nThe caretaker watches the relay and keeps the archive key.",
      spacer(40),
      `${marker(statsAnchor)}\n:::StatSheet[Relay Custodian]\n\n- *Hits:* 7\n\n:::`,
    ].join("\n\n"),
  );
  writeFileSync(join(root, "Missing.md"), `${pfmHeader}# Missing\n\nAn unrelated note.`);
  writeFileSync(
    join(root, "Duplicate.md"),
    `${pfmHeader}# Duplicate\n\n${marker(duplicateAnchor)}\nOne.\n\n${marker(duplicateAnchor)}\n- Two.`,
  );
  writeFileSync(join(root, "Dispatch.md"), `${pfmHeader}# Dispatch\n\nThe terminal buzzes.`);

  return { fixture, gallery, session, npc: join(root, "Relay Custodian.md") };
}

function gallerySource(heading = "Features", text = clue, preceding = spacer(45)) {
  return [
    pfmHeader + "# " + galleryTitle,
    preceding,
    `${marker(clueAnchor)}\n## ${heading}\n\n${text}`,
    "## Maintenance log\n\nA brass key hangs from the archive terminal.",
    spacer(20),
  ].join("\n\n");
}

async function openSession(client, firstLaunch = true) {
  if (firstLaunch) {
    const open = client.$("button=Open Campaign Folder…");
    await client.waitUntil(async () => (await open.getAttribute("aria-disabled")) === "false");
    await open.click();
  }

  await client.$("button=" + sessionTitle).click();
  await selectLines(opening, opening.length, { client });
  await client.keys([Key.Command, Key.ArrowDown]);
}

async function openSource(client, label, scope = activeEditor) {
  const selector = `${scope} a[aria-label="Open source note: ${label}"]`;

  await client.$(selector).waitForDisplayed();
  await client.execute((selector) => {
    document.querySelector(selector)?.scrollIntoView({ block: "nearest" });
  }, selector);
  await expect(client.$(selector)).toBeDisplayedInViewport();
  await client.$(selector).click();
}

function expectActiveTab(client, title) {
  return client.waitUntil(async () => (await client.$(selectedTab).getText()) === title, {
    timeoutMsg: `Expected active tab: ${title}`,
  });
}

async function expectSource(client, title, text) {
  await expectActiveTab(client, title);
  const editor = client.$(activeEditor);
  await client.waitUntil(() => editor.isFocused());
  await expect(editor.$(`.cm-line=${text}`)).toBeDisplayedInViewport();
}

async function stopFixture(app) {
  app?.child.kill();
  await app?.exited;
}

function editorPosition(client) {
  return client.execute((selector) => {
    const selection = document.getSelection();
    const editor = document.querySelector(selector);

    return {
      line: selection.focusNode?.textContent,
      offset: selection.focusOffset,
      scroll: editor.closest(".cm-scroller").scrollTop,
    };
  }, activeEditor);
}

function observeOpenDraftReply(client, before, path) {
  return client.execute(
    (before, path) => {
      const { callbacks } = window.__TAURI_INTERNALS__;
      window.sourceDraftReturned = false;

      // The test fixture is holding the open receipt. Observe newly registered
      // callbacks without changing their delivery to the real frontend.
      for (const [id, callback] of callbacks) {
        if (before.includes(id)) continue;

        callbacks.set(id, (reply) => {
          callback(reply);

          if (reply?.value?.kind === "ready" && reply.value.snapshot.path === path) {
            setTimeout(() => {
              window.sourceDraftReturned = true;
            }, 0);
          }
        });
      }
    },
    before,
    path,
  );
}

export function registerSourceNavigationSuite() {
  describe("linked source navigation in WKWebView", () => {
    it("opens a clue and a stat sheet for immediate editing and saves both sources", async () => {
      const { fixture, gallery, session, npc } = sourceFixture();
      const initialSession = readFileSync(session, "utf8");
      let app;

      try {
        app = await launchFixture(fixture);
        const { client } = app;
        await openSession(client);
        captureTestArtifact("linked-source-session.png");
        await openSource(client, galleryTitle);
        await expectSource(client, galleryTitle, clue);
        await client.keys("Confirmed: ");
        await client.waitUntil(() => readFileSync(gallery, "utf8").includes("Confirmed: " + clue));
        captureTestArtifact("linked-source-clue.png");

        await client.keys([Key.Command, "1"]);
        await openSource(client, "Relay Custodian", `${activeEditor} [aria-label="Linked block"]`);
        await expectSource(client, "Relay Custodian", "Hits: 7");
        await client.keys("1");
        await client.waitUntil(() => readFileSync(npc, "utf8").includes("- *Hits:* 17"));
        captureTestArtifact("linked-source-stat-sheet.png");
        expect(readFileSync(session, "utf8")).toBe(initialSession);

        await stopFixture(app);
        app = await launchFixture(fixture);
        await openSession(app.client, false);
        await expect(app.client.$(`${activeEditor} [aria-label="Linked block"]`)).toHaveText(
          expect.stringContaining("Confirmed: " + clue),
        );
        await expect(
          app.client.$(`${activeEditor} [aria-label="Linked block"] .note-field dd`),
        ).toHaveText("17");
      } finally {
        await stopFixture(app);
        rmSync(fixture, { recursive: true, force: true });
      }
    });

    it("follows a renamed and moved passage and reports missing or ambiguous anchors", async () => {
      const { fixture, gallery } = sourceFixture();
      const moved = "The renamed access log records two openings.";
      writeFileSync(gallery, gallerySource("Renamed access log", moved, spacer(22)));
      let app;

      try {
        app = await launchFixture(fixture);
        const { client } = app;
        await openSession(client);
        await commandClick(client, `${activeEditor} [data-note-fragment="${clueAnchor}"]`);
        await expectSource(client, galleryTitle, moved);
        await client.keys("Moved: ");
        await client.waitUntil(() => readFileSync(gallery, "utf8").includes("Moved: " + moved));
        await client.keys([Key.Command, "1"]);
        await openSource(client, galleryTitle);
        await expectSource(client, galleryTitle, "Moved: " + moved);
        await client.keys([Key.Command, "1"]);

        for (const [title, notice] of [
          ["Missing", "This passage is no longer in the source note."],
          ["Duplicate", "More than one passage uses this anchor in the source note."],
        ]) {
          await openSource(client, title);
          await expectActiveTab(client, title);
          await expect(client.$(`[role="status"]=${notice}`)).toBeDisplayed();
          expect(await client.$(activeEditor).isFocused()).toBe(false);
          captureTestArtifact(`linked-source-${title.toLowerCase()}.png`);
          await client.keys([Key.Command, "1"]);
        }

        await toggleReading(client);
        await openSource(client, "Relay Custodian", '.note-preview [aria-label="Summary"]');
        await expectActiveTab(client, "Relay Custodian");
        await client.waitUntil(() => client.$(activeEditor).isFocused());
      } finally {
        await stopFixture(app);
        rmSync(fixture, { recursive: true, force: true });
      }
    });

    it("keeps the active tab and restores the Session after a superseded source open", async () => {
      const { fixture } = sourceFixture();
      const pause = join(fixture, "pause-open");
      let app;

      try {
        app = await launchFixture(fixture);
        const { client } = app;
        await openSession(client);
        await commandClick(client, `${activeEditor} [data-note-path="Dispatch.md"]`);
        await expectActiveTab(client, "Dispatch");
        await client.keys([Key.Command, "1"]);
        await client.execute(
          async (selector, text) => {
            const lines = document.querySelectorAll(`${selector} .cm-line`);
            const line = [...lines].find((line) => line.textContent === text);
            line.scrollIntoView({ block: "center" });
            await new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            );
          },
          activeEditor,
          handoff,
        );
        await selectLines(handoff, handoff.length, { client });
        await client.keys(" Ready.");
        const before = await editorPosition(client);
        expect(before.line).toBe(handoff + " Ready.");

        const callbacks = await client.execute(() => [
          ...window.__TAURI_INTERNALS__.callbacks.keys(),
        ]);

        writeFileSync(pause, "");
        await openSource(client, galleryTitle);
        await client.waitUntil(() => existsSync(join(fixture, "open-paused")));
        await observeOpenDraftReply(client, callbacks, galleryPath);
        const departure = await editorPosition(client);
        expect(departure.scroll).toBeGreaterThan(0);

        await client.keys([Key.Command, "2"]);
        await expectActiveTab(client, "Dispatch");
        unlinkSync(pause);
        await client.waitUntil(() => client.execute(() => window.sourceDraftReturned));
        await expectActiveTab(client, "Dispatch");
        expect(await client.$(activeEditor).isFocused()).toBe(true);

        await client.keys([Key.Command, "1"]);
        await expectActiveTab(client, sessionTitle);
        const after = await editorPosition(client);
        expect(after.line).toBe(before.line);
        expect(after.offset).toBe(before.offset);
        expect(Math.abs(after.scroll - departure.scroll)).toBeLessThanOrEqual(1);
        captureTestArtifact("linked-source-session-return.png");
        await client.keys([Key.Command, "z"]);
        await expect(client.$(activeEditor).$(".cm-line=" + handoff)).toBeDisplayed();
      } finally {
        await stopFixture(app);
        rmSync(fixture, { recursive: true, force: true });
      }
    });
  });
}
