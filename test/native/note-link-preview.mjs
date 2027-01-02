import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Key } from "webdriverio";
import { pfmHeader } from "./draft-fixture.mjs";
import { launchFixture, selectLines, toggleReading } from "./webdriver-fixture.mjs";
import { captureTestArtifact } from "./wdio.conf.mjs";

const npc = "Relay Custodian";
const room = "The Relay Gallery";
const impression = "A red clock display and blue lamps reflect in the observation glass.";
const sentence = "The crew waits for a reply.";
const draft = "Signal at Glass Station";
const linksLine = `See ${npc} or ${room}.`;

const source =
  pfmHeader +
  `# ${draft}\n\nThe relay repeats its status report.\n\nA red lamp comes on.\n\n${sentence}\n\n` +
  `See [${npc}](<Relay%20Custodian.md>) or [${room}](<The%20Relay%20Gallery.md>).\n\n` +
  "Listen for [Voice Archive](<Voice%20Archive.md>)." +
  Array.from({ length: 28 }, (_, index) => `\n\nLog entry ${index + 1}.`).join("");

function draftPosition(client) {
  return client.execute(() => {
    const active = document.querySelector(".editor-session:not([inert])");
    const editor = active.querySelector(".cm-content");
    const selection = getSelection();

    return {
      focused: document.activeElement === editor,
      selected: selection.toString(),
      anchor: selection.anchorOffset,
      head: selection.focusOffset,
      scroll: active.querySelector(".cm-scroller").scrollTop,
    };
  });
}

function dispatchLinkHover(client, label, { from, surface = ".cm-content" } = {}) {
  return client.execute(
    (label, from, surface) => {
      const links = [
        ...document.querySelectorAll(`.editor-session:not([inert]) ${surface} .note-link`),
      ];

      const link = links.find((item) => item.textContent === label);
      const previous = links.find((item) => item.textContent === from);
      const { left, top, width, height } = link.getClientRects()[0];

      const pointer = {
        pointerType: "mouse",
        bubbles: true,
        clientX: left + width / 2,
        clientY: top + height / 2,
      };

      previous?.dispatchEvent(new PointerEvent("pointerout", { ...pointer, relatedTarget: link }));
      link.dispatchEvent(new PointerEvent("pointerover", { ...pointer, relatedTarget: previous }));
    },
    label,
    from ?? null,
    surface,
  );
}

export function registerNoteLinkPreviewSuite() {
  describe("linked note summaries in WKWebView", () => {
    it("previews the hovered note and dismisses it without moving the draft", async () => {
      const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-link-preview-"));
      const root = join(fixture, "Glass Station");
      let app;

      try {
        mkdirSync(root);
        writeFileSync(join(root, `${draft}.md`), source);
        writeFileSync(
          join(root, `${npc}.md`),
          `---\ntype: npc\n---\n${pfmHeader}# ${npc}\n\n## At a glance\n\n` +
            "**Role:** Station caretaker\n\n**Wants:** A witness to the last broadcast\n\n" +
            "## Notes\n\nCalls visitors by the names of former crew members.",
        );
        writeFileSync(
          join(root, `${room}.md`),
          `---\ntype: room\n---\n${pfmHeader}# ${room}\n\n## First impression\n\n${impression}`,
        );
        app = await launchFixture(fixture);
        const { client } = app;
        const open = client.$("button=Open Campaign Folder…");
        await client.waitUntil(async () => (await open.getAttribute("aria-disabled")) === "false");
        await open.click();

        const draftButton = client.$(`button=${draft}`);
        await draftButton.click();
        await selectLines(sentence, 8, { focusOffset: 4, client });
        const npcLink = client.$(`.note-link=${npc}`);
        const roomLink = client.$(`.note-link=${room}`);
        const card = () => client.$('[role="tooltip"].note-link-preview');

        await expect(npcLink).toHaveAttribute("data-note-path", "Relay Custodian.md");
        await expect(roomLink).toHaveAttribute("data-note-path", "The Relay Gallery.md");
        await client.execute(async () => {
          const scroller = document.querySelector(".editor-session:not([inert]) .cm-scroller");
          scroller.scrollTop = 90;
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
        });
        const before = await draftPosition(client);
        expect(before.focused).toBe(true);
        expect(before.selected).toBe("crew");
        expect(before.scroll).toBeGreaterThan(0);
        await dispatchLinkHover(client, npc);
        await dispatchLinkHover(client, room, { from: npc });
        await card().waitForDisplayed();
        await expect(card()).toHaveText(expect.stringContaining(impression));
        await expect(card()).toHaveText(expect.stringContaining("First impression"));
        await expect(card()).toHaveText(expect.stringContaining(room));
        await expect(card()).toHaveText(expect.stringContaining("Room"));
        expect(await draftPosition(client)).toEqual(before);
        await expect(draftButton).toHaveAttribute("aria-current", "true");

        await client.keys(Key.Escape);
        await expect(card()).not.toBeDisplayed();
        expect(await draftPosition(client)).toEqual(before);

        await dispatchLinkHover(client, npc, { from: room });
        await card().waitForDisplayed();
        await expect(card()).toHaveText(expect.stringContaining("NPC"));
        await expect(card().$("dt=Role")).toBeDisplayed();
        await expect(card().$("dt=Wants")).toBeDisplayed();
        await expect(card()).toHaveText(expect.stringContaining("Station caretaker"));
        await expect(card()).toHaveText(expect.stringContaining("A witness to the last broadcast"));
        await expect(card()).toHaveText(expect.stringContaining("Calls visitors by the names"));
        captureTestArtifact("note-link-preview.png");

        await client.keys(Key.Escape);
        await dispatchLinkHover(client, "Voice Archive", { from: npc });
        await card().waitForDisplayed();
        await expect(card()).toHaveText(expect.stringContaining("Missing note"));
        await expect(draftButton).toHaveAttribute("aria-current", "true");
        await client.keys(Key.Escape);

        await selectLines(linksLine, 9, { client });
        const caret = await draftPosition(client);
        await client.keys([Key.Command, Key.Alt, Key.Enter]);
        await card().waitForDisplayed();
        await expect(card()).toHaveText(expect.stringContaining(npc));
        await expect(card()).toBeFocused();
        await client.keys(Key.Escape);
        expect(await draftPosition(client)).toEqual(caret);

        await toggleReading(client);
        const reader = client.$(".editor-session:not([inert]) .note-preview");
        await reader.waitForDisplayed();
        const readerLink = reader.$('[data-note-path="The Relay Gallery.md"]');
        await readerLink.scrollIntoView();
        await dispatchLinkHover(client, room, { surface: ".note-preview" });
        await card().waitForDisplayed();
        await expect(card()).toHaveText(expect.stringContaining(impression));
        await expect(reader).toBeFocused();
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
