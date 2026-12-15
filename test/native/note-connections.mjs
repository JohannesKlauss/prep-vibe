import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pfmHeader } from "./draft-fixture.mjs";
import { captureTestArtifact } from "./wdio.conf.mjs";
import { launchFixture, toggleReading } from "./webdriver-fixture.mjs";

export function registerNoteConnectionsSuite() {
  it("opens connected notes and shares the sidebar setting across notes in WKWebView", async () => {
    const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-note-connections-"));
    const root = join(fixture, "Glass Station");

    const notes = {
      Relay: "[log](Log%20Book.md) and [entry](Log%20Book.md#entry)\n\n[missing](Lost.md)",
      "Log Book": "The last transmission.",
      Station: "[the relay][relay]\n\n[relay]: Relay.md",
      Isolated: "No signal here.",
    };

    mkdirSync(root);

    for (const [title, body] of Object.entries(notes)) {
      writeFileSync(join(root, `${title}.md`), `${pfmHeader}# ${title}\n\n${body}\n`);
    }

    let app;

    try {
      app = await launchFixture(fixture);
      const { client } = app;
      const railNote = (title) => client.$(`button[data-rail-note="${title}.md"]`);
      const toggle = client.$('button[aria-label="Connections sidebar"]');
      const sidebar = () => client.$('aside[aria-label="Note connections"]');
      const rows = (group) => group.$$("button").map((button) => button.getText());

      const expectActiveTab = (title) =>
        client.waitUntil(
          async () =>
            (await client.$('[role="tab"][aria-selected="true"] .tab-label').getText()) === title,
          { timeoutMsg: `Expected “${title}” to be the selected tab.` },
        );

      const shortcutInsets = () =>
        client.execute(() => {
          const footer = document.querySelector('footer[aria-label="Active shortcuts"]');
          const rect = footer.getBoundingClientRect();

          return {
            right: window.innerWidth - rect.right,
            bottom: window.innerHeight - rect.bottom,
          };
        });

      const open = client.$('.start button[aria-disabled="false"]');
      await open.waitForDisplayed();
      await open.click();
      await railNote("Relay").click();
      await sidebar().waitForDisplayed();
      await expect(sidebar().$$("section")).toBeElementsArrayOfSize(2);
      const outgoing = sidebar().$("section:first-of-type");
      const incoming = sidebar().$("section:last-of-type");
      await expect(outgoing.$("h2")).toHaveText(expect.stringContaining("Links to"));
      await expect(incoming.$("h2")).toHaveText(expect.stringContaining("Linked from"));
      expect(await rows(outgoing)).toEqual(["Log Book"]);
      expect(await rows(incoming)).toEqual(["Station"]);
      const insets = await shortcutInsets();
      expect(insets).toEqual({ right: 24, bottom: 10 });
      captureTestArtifact("note-connections-overview.png");

      await toggleReading(client);
      await expect(sidebar()).toBeDisplayed();
      await toggle.click();
      await expect(sidebar()).not.toBeDisplayed();
      expect(await shortcutInsets()).toEqual(insets);
      await railNote("Station").click();
      await expectActiveTab("Station");
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
      await expect(sidebar()).not.toBeDisplayed();

      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      await sidebar().waitForDisplayed();
      await expect(sidebar().$$("section")).toBeElementsArrayOfSize(1);
      await expect(sidebar().$("h2")).toHaveText(expect.stringContaining("Links to"));
      await sidebar().$('button[aria-label="Open Relay"]').click();
      await expectActiveTab("Relay");
      await sidebar().$('button[aria-label="Open Log Book"]').click();
      await expectActiveTab("Log Book");
      await expect(sidebar().$$("section")).toBeElementsArrayOfSize(1);
      await expect(sidebar().$("h2")).toHaveText(expect.stringContaining("Linked from"));
      await sidebar().$('button[aria-label="Open Relay"]').click();
      await expectActiveTab("Relay");

      await railNote("Isolated").click();
      await expectActiveTab("Isolated");
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      await expect(sidebar()).not.toBeDisplayed();
    } finally {
      app?.child.kill();
      await app?.exited;
      rmSync(fixture, { recursive: true, force: true });
    }
  });
}
