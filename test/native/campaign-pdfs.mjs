import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Key } from "webdriverio";
import { pfmHeader } from "./draft-fixture.mjs";
import { launchFixture, paste, selectLines } from "./webdriver-fixture.mjs";
import { captureTestArtifact } from "./wdio.conf.mjs";

const guide = readFileSync(
  new URL("../fixtures/pdf/glass-station-field-guide.pdf", import.meta.url),
);

const rail = 'nav[aria-label="Campaign notes"]';

async function openCampaign(client) {
  const open = client.$('button[aria-disabled="false"]=Open Campaign Folder…');
  await open.waitForDisplayed();
  await open.click();
  await client.$(rail).waitForDisplayed();
}

async function dropPdf(client, name, bytes) {
  await client.execute(
    (filename, contents) => {
      const editor = document.querySelector(".editor-session:not([inert]) .cm-content");
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([new Uint8Array(contents)], filename));
      const dragOver = new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer });

      if (editor.dispatchEvent(dragOver)) throw new Error("PDF dragover was not accepted");

      editor.dispatchEvent(
        new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }),
      );
    },
    name,
    [...bytes],
  );
}

async function renderedPage(client, name, page) {
  const selector = `canvas[data-rendered-page="${page}"][aria-label="Page ${page} of ${name}"]`;
  const canvas = client.$(selector);
  await canvas.waitForExist();
  await client.waitUntil(() =>
    client.execute((target) => {
      const view = document.querySelector(target);

      if (!view) return false;

      return view.getContext("2d")?.getImageData(10, 10, 1, 1).data[3] === 255;
    }, selector),
  );
}

async function selectPdfAction(client, name, action) {
  await client.$(`button[aria-label="Actions for ${name}"]`).click();
  await client.$(`//*[@role="menuitem" and normalize-space(.)="${action}"]`).click();
}

async function copyRelayHeading(client) {
  await client.waitUntil(() =>
    client.execute(() =>
      document.querySelector("[data-pdf-viewport]").textContent.includes("Relay level"),
    ),
  );

  const copied = await client.execute(() => {
    const page = document.querySelector("[data-pdf-viewport] canvas[aria-label]");
    const { x, y, width } = page.getBoundingClientRect();
    const scale = width / 404.88;
    const caret = (left) => document.caretRangeFromPoint(x + left * scale, y + 86 * scale);
    const start = caret(30);
    const end = caret(184);
    const selection = getSelection();
    selection.setBaseAndExtent(
      start.startContainer,
      start.startOffset,
      end.startContainer,
      end.startOffset,
    );

    const data = new DataTransfer();
    start.startContainer.parentElement.dispatchEvent(
      new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }),
    );

    return data.getData("text/plain");
  });

  expect(copied).toBe("Relay level");
  await client.$('[role="tab"][title="Prep"]').click();
  await selectLines("Prep notes", 10, { client });
  await paste({ "text/plain": copied }, client);
  await expect(client.$(".editor-session:not([inert]) .cm-content")).toHaveText(
    expect.stringContaining("Prep notesRelay level"),
  );
}

export function registerCampaignPdfSuite() {
  it("imports a campaign PDF, rejects a duplicate, and preserves its tab through rename", async () => {
    const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-pdfs-"));
    const root = join(fixture, "Glass Station");
    const name = "Écho.pdf";
    const renamed = "Field Guide.pdf";
    let app;

    try {
      mkdirSync(root);
      writeFileSync(join(root, "Prep.md"), pfmHeader + "Prep notes\n");
      app = await launchFixture(fixture);
      const { client } = app;
      await openCampaign(client);
      await client.$('button[data-rail-note="Prep.md"]').click();
      await client.$(".editor-session:not([inert]) .cm-content").waitForDisplayed();
      await dropPdf(client, "Broken.pdf", Buffer.from("%PDF-1.7\ntruncated"));
      await expect(client.$('.pdf-notice [role="alert"]')).toHaveText(
        expect.stringContaining("couldn’t open"),
      );
      expect(existsSync(join(root, "Broken.pdf"))).toBe(false);

      await dropPdf(client, name, guide);
      await renderedPage(client, name, 1);
      expect(readFileSync(join(root, name)).equals(guide)).toBe(true);
      await expect(client.$('[role="tab"][aria-selected="true"] .tab-label')).toHaveText("Écho");

      await client.$("[data-pdf-viewport]").click();
      await client.keys(Key.ArrowRight);
      await renderedPage(client, name, 2);

      await copyRelayHeading(client);
      await dropPdf(
        client,
        "e\u0301CHO.PDF",
        Buffer.concat([guide, Buffer.from("\n% second drop\n")]),
      );
      const error = client.$('.pdf-notice [role="alert"]');
      await error.waitForDisplayed();
      await expect(error).toHaveText(expect.stringContaining("already"));
      expect(readdirSync(root).filter((entry) => /\.pdf$/i.test(entry))).toEqual([name]);
      expect(readFileSync(join(root, name)).equals(guide)).toBe(true);

      await client.$('[role="tab"][title="Écho"]').click();
      await renderedPage(client, name, 2);
      const id = await client.$('[role="tab"][title="Écho"]').getAttribute("id");
      await selectPdfAction(client, name, "Rename PDF…");
      const filename = client.$('[role="dialog"] input');
      await filename.setValue("Field Guide");
      await client.$("button=Rename").click();
      await renderedPage(client, renamed, 2);
      expect(await client.$('[role="tab"][title="Field Guide"]').getAttribute("id")).toBe(id);
      expect(readFileSync(join(root, renamed)).equals(guide)).toBe(true);
      expect(existsSync(join(root, name))).toBe(false);

      await client.execute(() => document.querySelector('[aria-label="Go to page 2"]')?.focus());
      await client.waitUntil(() =>
        client.execute(
          () =>
            Number(getComputedStyle(document.querySelector('[aria-label="PDF pages"]')).opacity) ===
            1,
        ),
      );
      captureTestArtifact("campaign-pdf-thumbnails.png");

      await selectPdfAction(client, renamed, "Delete…");
      await client.$("button=Move to Trash").click();
      await expect(client.$('[role="tab"][aria-selected="true"] .tab-label')).toHaveText("Prep");
      expect(existsSync(join(root, renamed))).toBe(false);
      await expect(client.$(`[data-rail-pdf="${renamed}"]`)).not.toExist();
    } finally {
      app?.child.kill();
      await app?.exited;
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("opens a campaign whose root contains only PDFs", async () => {
    const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-pdfs-only-"));
    const root = join(fixture, "Glass Station");
    const name = "Field Guide.pdf";
    let app;

    try {
      mkdirSync(root);
      writeFileSync(join(root, name), guide);
      app = await launchFixture(fixture);
      const { client } = app;
      await openCampaign(client);
      await client.$(`[data-rail-pdf="${name}"]`).click();
      await renderedPage(client, name, 1);
    } finally {
      app?.child.kill();
      await app?.exited;
      rmSync(fixture, { recursive: true, force: true });
    }
  });
}
