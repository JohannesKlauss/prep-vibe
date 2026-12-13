import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Key } from "webdriverio";
import { pfmHeader } from "./draft-fixture.mjs";
import { launchFixture, selectLines, toggleReading } from "./webdriver-fixture.mjs";
import { captureTestArtifact } from "./wdio.conf.mjs";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGNIPfP//8xQBggFADqNCDsTwT9/AAAAAElFTkSuQmCC",
  "base64",
);

const alt = "Relay map.png";
const activeEditor = ".editor-session:not([inert]) .cm-content";
const preview = '[aria-label="Note preview"]';
const noteImage = `img[alt="${alt}"]`;

async function dropImage(client, bytes) {
  await client.execute(
    (editor, name, bytes) => {
      const line = [...document.querySelectorAll(`${editor} .cm-line`)].find(
        (line) => line.textContent === "Drop here",
      );

      const range = document.createRange();
      range.selectNodeContents(line);
      const caret = range.getBoundingClientRect();
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([new Uint8Array(bytes)], name, { type: "image/png" }));
      line.dispatchEvent(
        new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          clientX: caret.left + 1,
          clientY: caret.top + caret.height / 2,
          dataTransfer,
        }),
      );
    },
    activeEditor,
    alt,
    [...bytes],
  );
}

async function expectRenderedImage(client, container, mode) {
  const image = await client.$(`${container} ${noteImage}`);
  await image.waitForDisplayed({
    timeoutMsg: `The imported image did not render in ${mode} mode.`,
  });
  await client.waitUntil(
    () => client.execute((image) => image.naturalWidth === 2 && image.naturalHeight === 2, image),
    { timeoutMsg: `The imported image did not decode in ${mode} mode.` },
  );

  const offset = await client.execute(
    (content, element) => {
      const { paddingLeft, paddingRight } = getComputedStyle(content);
      const bounds = content.getBoundingClientRect();
      const image = element.getBoundingClientRect();

      const center =
        bounds.left + (bounds.width + parseFloat(paddingLeft) - parseFloat(paddingRight)) / 2;

      return Math.abs(image.left + image.width / 2 - center);
    },
    await client.$(container),
    image,
  );

  expect(offset).toBeLessThan(1);
}

async function waitForSave(client, note, expected) {
  try {
    await client.waitUntil(() => readFileSync(note, "utf8") === expected);
  } catch {
    const markdown = readFileSync(note, "utf8");
    const message = await client.$$("p.notice").map((notice) => notice.getText());

    throw new Error(
      `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(markdown)}. Notices: ${message.join(" ")}`,
    );
  }
}

async function interruptRename(app, fixture, title) {
  const pause = join(fixture, "pause-rename-move");
  const paused = join(fixture, "rename-move-paused");
  const { client } = app;

  writeFileSync(pause, "");
  await client.$(".editor-session:not([inert]) .note-document-title button").click();
  await client.$('input[aria-label="Note title"]').setValue(title);
  await client.keys(Key.Return);
  await client.waitUntil(() => existsSync(paused));

  app.child.kill("SIGKILL");
  expect(await app.exited).toEqual([null, "SIGKILL"]);
  unlinkSync(pause);
}

export function registerNoteImageSuite() {
  it("keeps an embedded image visible while inserting and removing lines above it", async () => {
    const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-image-lines-"));
    const root = join(fixture, "Glass Station");
    const note = join(root, "Relay.md");
    const assets = join(root, "Relay.assets");
    const file = createHash("sha256").update(png).digest("hex") + ".png";
    const embed = `![${alt}](Relay.assets/${file})`;
    const line = "Relay access";
    const markdown = pfmHeader + `${line}\n\n${embed}\n`;
    let app;

    try {
      mkdirSync(assets, { recursive: true });
      writeFileSync(join(assets, file), png);
      writeFileSync(note, markdown);
      app = await launchFixture(fixture);
      const { client } = app;
      const open = client.$('.start button[aria-disabled="false"]');
      await open.waitForDisplayed();
      await open.click();
      await client.$('button[data-rail-note="Relay.md"]').click();
      await expectRenderedImage(client, activeEditor, "editing");
      await selectLines(line, line.length, { client });
      await client.keys(Key.ArrowRight);
      await client.keys(Key.ArrowRight);
      await client.execute(
        (editor, selector) => {
          const content = document.querySelector(editor);

          const observer = new MutationObserver(() => {
            if (!content.querySelector(selector)?.naturalWidth) {
              content.dataset.imageDisappeared = "true";
            }
          });

          observer.observe(content, { childList: true, subtree: true });
        },
        activeEditor,
        noteImage,
      );

      await client.keys(Key.Return);
      await waitForSave(client, note, markdown.replace(`\n${embed}`, `\n\n${embed}`));
      await client.keys(Key.Backspace);
      await waitForSave(client, note, markdown);

      const content = client.$(activeEditor);
      await expect(content).not.toHaveAttribute("data-image-disappeared", "true");
      await expectRenderedImage(client, activeEditor, "editing");
    } finally {
      app?.child.kill();
      await app?.exited;
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("keeps a dropped note image through history, interrupted rename, and Trash/Restore", async () => {
    const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-image-"));
    const root = join(fixture, "Glass Station");
    const name = `Relay (北) ${randomUUID()}`;
    const note = join(root, "Rooms", `${name}.md`);
    const assetsName = `${name}.assets`;
    const assets = join(root, "Rooms", assetsName);
    const file = createHash("sha256").update(png).digest("hex") + ".png";
    const destination = `${assetsName.replaceAll(" ", "%20").replace("(北)", "%28%E5%8C%97%29")}/${file}`;
    const markdown = pfmHeader + "Drop here";
    const withImage = pfmHeader + `![${alt}](${destination})Drop here`;
    const selector = `button[data-rail-note="Rooms/${name}.md"]`;
    const renamed = name.replace("Relay", "Archive");
    const movedNote = join(root, "Rooms", `${renamed}.md`);
    const movedAssets = join(root, "Rooms", `${renamed}.assets`);
    const movedSelector = `button[data-rail-note="Rooms/${renamed}.md"]`;
    const movedMarkdown = withImage.replace("](Relay%20", "](Archive%20");

    mkdirSync(join(root, "Rooms"), { recursive: true });
    writeFileSync(note, markdown);
    let app;

    try {
      app = await launchFixture(fixture);
      const { client } = app;
      const open = client.$('.start button[aria-disabled="false"]');
      await open.waitForDisplayed();
      await open.click();
      await client.$(selector).click();
      await client.$(activeEditor).waitForDisplayed();
      await dropImage(client, Buffer.from("not an image"));
      await expect(client.$('p[role="status"].notice')).toHaveText(
        "Choose a valid PNG, JPEG, GIF, or WebP image.",
      );
      expect(existsSync(assets)).toBe(false);
      expect(readFileSync(note, "utf8")).toBe(markdown);

      await dropImage(client, png);
      await waitForSave(client, note, withImage);
      await expectRenderedImage(client, activeEditor, "editing");
      captureTestArtifact("note-image-editing.png");
      expect(readdirSync(assets)).toEqual([file]);
      expect(readFileSync(join(assets, file))).toEqual(png);
      writeFileSync(join(assets, ".DS_Store"), "Finder metadata");

      await client.keys([Key.Command, "z"]);
      await waitForSave(client, note, markdown);
      await expect(client.$(`${activeEditor} ${noteImage}`)).not.toExist();
      expect(readFileSync(join(assets, file))).toEqual(png);
      await client.keys([Key.Command, Key.Shift, "Z"]);
      await waitForSave(client, note, withImage);
      await expectRenderedImage(client, activeEditor, "editing");
      await client.$(`${activeEditor} ${noteImage}`).click();
      await expect(client.$(activeEditor)).toHaveText(expect.stringContaining(`![${alt}](`));
      await interruptRename(app, fixture, renamed);
      expect(existsSync(note)).toBe(false);
      expect(readFileSync(movedNote, "utf8")).toBe(withImage);
      expect(readFileSync(join(assets, file))).toEqual(png);
      expect(existsSync(movedAssets)).toBe(false);

      app = await launchFixture(fixture);
      const reopened = app.client;
      await reopened.$(movedSelector).click();
      await expectRenderedImage(reopened, activeEditor, "editing");
      await toggleReading(reopened);
      await expectRenderedImage(reopened, preview, "reading");
      expect(readFileSync(movedNote, "utf8")).toBe(movedMarkdown);
      expect(readFileSync(join(movedAssets, file))).toEqual(png);
      expect(existsSync(assets)).toBe(false);
      captureTestArtifact("note-image-reopened.png");
      await toggleReading(reopened);

      await reopened.$(movedSelector).click({ button: "right" });
      await reopened.$('[role="menuitem"]=Delete').click();
      const dialog = reopened.$('[role="alertdialog"]');
      await dialog.$("button=Move to Trash").click();
      await reopened.waitUntil(() => !existsSync(movedNote) && !existsSync(movedAssets));
      await expect(reopened.$(movedSelector)).not.toExist();

      await reopened.keys([Key.Command, "z"]);
      await dialog.$("button=Restore").click();
      await reopened.$(movedSelector).click();
      await toggleReading(reopened);
      await expectRenderedImage(reopened, preview, "reading");
      expect(readFileSync(movedNote, "utf8")).toBe(movedMarkdown);
      expect(readFileSync(join(movedAssets, file))).toEqual(png);
      expect(readFileSync(join(movedAssets, ".DS_Store"), "utf8")).toBe("Finder metadata");
      captureTestArtifact("note-image-restored.png");
    } finally {
      app?.child.kill();
      await app?.exited;
      rmSync(fixture, { recursive: true, force: true });
    }
  });
}
