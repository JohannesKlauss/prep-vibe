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
import { commandClick, launchFixture, selectLines } from "./webdriver-fixture.mjs";
import { captureTestArtifact } from "./wdio.conf.mjs";

const activeEditor = ".editor-session:not([inert])";
const titleButton = `${activeEditor} .note-document-title button`;
const titleInput = `${activeEditor} input[aria-label="Note title"]`;
const activeTab = '[role="tab"][aria-selected="true"] .tab-label';

async function renameThroughRail(client) {
  const row = client.$('button[data-rail-note="Notes/Relay.md"]');
  await row.moveTo();
  await row.click({ button: "right" });
  await expect(client.$('[role="menuitem"]=Rename Note…')).toBeDisplayed();
  await client.keys(Key.Escape);
  await row.moveTo();
  await client.$('button[aria-label="Actions for Relay"]').click();
  await client.$('[role="menuitem"]=Rename Note…').click();
  const field = client.$('[role="dialog"] input');
  await field.waitForDisplayed();
  await field.setValue("Relay Archive");
  await client.keys(Key.Return);
  await client.$('button[data-rail-note="Notes/Relay Archive.md"]').waitForDisplayed();
}

export function registerNoteRenameSuite() {
  it("renames open and inactive notes, retargets links, and restores the moved tab in WKWebView", async () => {
    const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-rename-"));
    const directory = join(fixture, "Glass Station", "Notes");
    const old = join(directory, "Relay.md");
    const renamed = join(directory, "Relay Archive.md");
    const final = join(directory, "Signal.md");
    const draft = join(directory, "Dispatch.md");
    const closed = join(directory, "Closed.md");
    const pause = join(fixture, "pause-save");
    const paused = join(fixture, "save-paused");
    const body = `${pfmHeader}# Authored heading\n\nBody`;
    const inbound = `${pfmHeader}[Read relay](Relay.md)`;
    const reference = "\uFEFF[Read relay][relay]\r\n\r[relay]: <Relay.md>\r\n";

    mkdirSync(directory, { recursive: true });
    writeFileSync(old, body);
    writeFileSync(draft, inbound);
    writeFileSync(closed, reference);
    let app;

    try {
      app = await launchFixture(fixture);
      const { client } = app;
      const open = client.$('.start button[aria-disabled="false"]');
      await open.waitForDisplayed();
      await open.click();
      await client.$('button[data-rail-note="Notes/Dispatch.md"]').click();
      await commandClick(client, `${activeEditor} .cm-content [data-note-path="Notes/Relay.md"]`);
      await expect(client.$(titleButton)).toHaveText("Relay");
      await expect(client.$(`${activeEditor} .cm-line[role="heading"]`)).toHaveText(
        "Authored heading",
      );

      const sameTab = await client.$('[role="tab"][aria-selected="true"]').getAttribute("id");
      await client.$(titleButton).click();
      await expect(client.$(titleInput)).toBeFocused();
      const shortcuts = () => client.$('footer[aria-label="Active shortcuts"]');
      await expect(shortcuts()).toHaveText(expect.stringContaining("Enter Rename"));
      await expect(shortcuts()).toHaveText(expect.stringContaining("Esc Revert"));
      await shortcuts().click();
      await expect(client.$(titleButton)).toHaveText("Relay");
      await expect(client.$(titleInput)).not.toExist();

      await client.$(titleButton).click();
      await client.$(titleInput).setValue("Abandoned");
      await client.keys(Key.Escape);
      await expect(client.$(titleButton)).toHaveText("Relay");
      await expect(shortcuts()).toHaveText(expect.stringContaining("Fn+F6 Rename Note"));

      await selectLines("Body", 4, { client });
      await client.keys(Key.F6);
      const field = client.$(titleInput);
      await expect(field).toBeFocused();
      await client.keys([Key.Command, "a"]);
      await client.keys(Key.Backspace);
      await expect(field).toHaveAttribute("placeholder", "Note Title");
      await client.keys(Key.Return);
      await expect(client.$(`${activeEditor} [role="alert"]`)).toHaveText("Enter a note title.");
      await field.setValue("dIsPaTcH");
      await shortcuts().click();
      await expect(field).toHaveValue("dIsPaTcH");
      await expect(client.$(`${activeEditor} [role="alert"]`)).toHaveText(
        expect.stringContaining("already exists"),
      );
      expect(readFileSync(old, "utf8")).toBe(body);
      await client.keys(Key.Escape);

      await client.keys([Key.Command, "1"]);
      await expect(client.$(activeTab)).toHaveText("Dispatch");
      await renameThroughRail(client);
      await expect(client.$(activeTab)).toHaveText("Dispatch");
      await expect(
        client.$(`${activeEditor} [data-note-path="Notes/Relay Archive.md"]`),
      ).toBeDisplayed();
      expect(existsSync(old)).toBe(false);
      expect(readFileSync(renamed, "utf8")).toBe(body);
      expect(readFileSync(draft, "utf8")).toContain("[Read relay](Relay%20Archive.md)");
      expect(readFileSync(closed, "utf8")).toBe(
        reference.replace("Relay.md", "Relay%20Archive.md"),
      );

      await client.keys([Key.Command, "2"]);
      await expect(client.$(titleButton)).toHaveText("Relay Archive");
      writeFileSync(pause, "");
      await selectLines("Body", 4, { client });
      await client.keys("!");
      await client.waitUntil(() => existsSync(paused));
      await client.$(titleButton).click();
      await client.$(titleInput).setValue("Signal");
      await shortcuts().click();
      unlinkSync(pause);

      await expect(client.$(titleButton)).toHaveText("Signal");
      await expect(client.$('[role="tab"][aria-selected="true"]')).toHaveAttribute("id", sameTab);
      expect(readFileSync(final, "utf8")).toBe(body + "!");
      expect(readFileSync(closed, "utf8")).toBe(reference.replace("Relay.md", "Signal.md"));
      captureTestArtifact("note-renamed.png");
      await client.closeWindow().catch(() => undefined);
      expect(await app.exited).toEqual([0, null]);

      app = await launchFixture(fixture);
      const reopened = app.client;
      await expect(reopened.$(activeTab)).toHaveText("Signal");
      await selectLines("Body!", 5, { client: reopened });
      await reopened.keys("?");
      await reopened.waitUntil(() => readFileSync(final, "utf8") === body + "!?");
      expect(existsSync(renamed)).toBe(false);
    } finally {
      if (existsSync(pause)) unlinkSync(pause);
      app?.child.kill();
      await app?.exited;
      rmSync(fixture, { recursive: true, force: true });
    }
  });
}
