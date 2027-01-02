import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Key } from "webdriverio";
import { pfmHeader } from "./draft-fixture.mjs";
import { launchFixture } from "./webdriver-fixture.mjs";
import { captureTestArtifact } from "./wdio.conf.mjs";

const passage = "Telemetry checksum confirmed";

function writeCampaign(fixture) {
  const root = join(fixture, "Glass Station");
  mkdirSync(root);
  writeFileSync(join(root, "Departure.md"), `${pfmHeader}# Departure\n\nAwait instructions.`);

  const leadIn = Array.from({ length: 60 }, (_, index) => `Unrelated record ${index + 1}.`).join(
    "\n\n",
  );

  writeFileSync(
    join(root, "Archive.md"),
    `${pfmHeader}# Archive\n\n${leadIn}\n\n## ${passage}\n\nFiled.`,
  );
}

function searchInput(client) {
  return client.$('input[role="combobox"][aria-label="Search Notes"]');
}

async function emitSearch(client) {
  // WKWebView WebDriver delivers DOM events. Invoke the native Go event at the menu seam.
  await client.execute(() =>
    window.__TAURI_INTERNALS__.invoke("emit_test_go_command", { command: "search-notes" }),
  );
}

export function registerNoteSearchSuite() {
  describe("Search Notes in installed WKWebView", () => {
    it("finds fragments in the active note and returns focus to the editor", async () => {
      const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-find-"));
      let app;

      try {
        writeCampaign(fixture);
        app = await launchFixture(fixture);
        const { client } = app;
        const open = client.$('.start button[aria-disabled="false"]');
        await open.waitForDisplayed();
        await open.click();
        await client.$("button=Departure").click();
        const editor = client.$(".editor-session:not([inert]) .cm-content");
        await editor.click();
        await client.execute(() =>
          window.__TAURI_INTERNALS__.invoke("emit_test_go_command", { command: "find-in-note" }),
        );

        const field = client.$('input[aria-label="Find in note"]');
        const status = client.$('[role="search"] [role="status"]');
        await expect(field).toBeFocused();
        await field.setValue("PART");
        await expect(status).toHaveText("1 of 2");
        await client.keys(Key.Enter);
        await expect(status).toHaveText("2 of 2");
        await expect(editor.$(".find-current")).toHaveText("part");
        await client.keys([Key.Shift, Key.Enter]);
        await expect(status).toHaveText("1 of 2");
        await client.keys(Key.Escape);
        await expect(field).not.toExist();
        await expect(editor).toBeFocused();
        await expect(editor.$(".find-current")).not.toExist();
      } finally {
        app?.child.kill();
        await app?.exited;
        rmSync(fixture, { recursive: true, force: true });
      }
    });

    it("keeps modal focus and opens a text-only match at its passage with outgoing network access denied", async () => {
      const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-offline-search-"));
      let app;

      try {
        writeCampaign(fixture);
        app = await launchFixture(fixture, { offline: true });

        const { client } = app;
        const open = client.$('.start button[aria-disabled="false"]');
        await open.waitForDisplayed();
        await open.click();
        await client.$("button=Departure").click();
        const editor = () => client.$(".editor-session:not([inert]) .cm-content");
        await editor().click();
        await expect(editor()).toBeFocused();

        await client.keys([Key.Command, "n"]);
        const modalInput = client.$('[role="dialog"] input');
        await modalInput.waitForDisplayed();
        await emitSearch(client);
        await expect(searchInput(client)).not.toExist();
        await expect(modalInput).toBeFocused();
        await client.keys(Key.Escape);

        await emitSearch(client);
        await expect(searchInput(client)).toBeFocused();
        await expect(searchInput(client)).toHaveValue("");
        await client.keys(Key.Tab);
        await expect(searchInput(client)).toBeFocused();
        await emitSearch(client);
        await expect(editor()).toBeFocused();

        await emitSearch(client);
        await searchInput(client).setValue(passage);
        await expect(client.$('[role="group"][aria-label="content"]')).toBeDisplayed();
        await expect(client.$('[role="group"][aria-label="Notes"]')).not.toExist();
        captureTestArtifact("search-notes.png");
        await client.keys([Key.Command, "1"]);
        await expect(client.$('[role="tab"][aria-selected="true"]')).toHaveText(
          expect.stringContaining("Archive"),
        );
        await expect(editor()).toBeFocused();

        await client.waitUntil(() =>
          client.execute((text) => {
            const scroller = document.querySelector(".editor-session:not([inert]) .cm-scroller");

            const heading = [...scroller.querySelectorAll(".cm-line")].find(
              (line) => line.textContent === text,
            );

            const viewport = scroller.getBoundingClientRect();
            const target = heading?.getBoundingClientRect();

            return (
              !!target &&
              target.top >= viewport.top &&
              target.bottom <= viewport.bottom &&
              scroller.scrollTop > 0
            );
          }, passage),
        );
      } finally {
        app?.child.kill();
        await app?.exited;
        rmSync(fixture, { recursive: true, force: true });
      }
    });
  });
}
