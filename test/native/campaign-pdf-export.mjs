import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { Key } from "webdriverio";
import { pfmHeader } from "./draft-fixture.mjs";
import { captureTestArtifact } from "./wdio.conf.mjs";
import { launchFixture } from "./webdriver-fixture.mjs";

const outcomes = Array.from({ length: 100 }, (_, index) => {
  const roll = index + 1;

  return `${roll}. Relay signal ${String(roll).padStart(3, "0")}. Monitor the frequency and record the time.`;
});

const map = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGNIPfP//8xQBggFADqNCDsTwT9/AAAAAElFTkSuQmCC",
  "base64",
);

function seedPacket(root) {
  mkdirSync(root);
  const file = createHash("sha256").update(map).digest("hex") + ".png";
  const assets = join(root, "Glass Station.assets");
  mkdirSync(assets);
  writeFileSync(join(assets, file), map);
  const image = `![Floor plan](Glass%20Station.assets/${file})`;
  const wrapped = "The crew checks the console and listens to the station. ".repeat(5);
  writeFileSync(
    join(root, "Glass Station.md"),
    `---\ntype: location\n---\n${pfmHeader}${wrapped}See [Gallery](Relay%20Gallery.md) and [Debrief](Debrief.md).\n\n` +
      ":::ReadAloud[**Entering** the gallery]\n\nBlue lights flicker in the observation glass. 你好世界 🛰️\n\n:::\n\n" +
      ":::RandomTable[Relay outcomes]\n\nLayout: 1\n\n" +
      outcomes.join("\n") +
      `\n\n:::\n\n## Station plan ${image}\n\n[${image}](Relay%20Gallery.md)\n`,
  );
  writeFileSync(
    join(root, "Relay Gallery.md"),
    `---\ntype: room\nparent: Glass%20Station.md\n---\n${pfmHeader}The glass hums.\n`,
  );
  writeFileSync(join(root, "Debrief.md"), `${pfmHeader}Return to the bridge.\n`);
}

function seedPacketOutline(root) {
  mkdirSync(root);

  const notes = {
    "Glass Station":
      "---\ntype: location\n---\n" +
      `${pfmHeader}The station tracks arriving ships. See [Annex](Relay%20Annex.md) and [Debrief](Debrief.md).\n`,
    "Relay Annex":
      "---\ntype: location\nparent: Glass%20Station.md\n---\n" +
      `${pfmHeader}The annex receives telemetry. See [Gallery](Relay%20Gallery.md), [Vault](Signal%20Vault.md), and [Station](Glass%20Station.md).\n`,
    "Relay Gallery": `---\ntype: room\nparent: Relay%20Annex.md\n---\n${pfmHeader}Light enters through the gallery windows.\n`,
    "Signal Vault": `---\ntype: room\nparent: Relay%20Annex.md\n---\n${pfmHeader}The vault stores the original signal recordings.\n`,
    Debrief: `${pfmHeader}Return to the bridge.\n`,
    "Field Log": `${pfmHeader}The crew filed three reports.\n`,
  };

  for (const [title, source] of Object.entries(notes)) {
    writeFileSync(join(root, `${title}.md`), source);
  }
}

async function openStation(client) {
  const open = client.$('button[aria-disabled="false"]=Open Campaign Folder…');
  await open.waitForDisplayed();
  await open.click();
  await client.$('button[data-rail-note="Glass Station.md"]').click();
}

async function capturePacketStep(filename) {
  captureTestArtifact(filename);

  if (process.env.PREP_VIBE_PDF_EVIDENCE === "1") await delay(1_250);
}

async function observePreview(client) {
  await client.execute(() => {
    window.Blob = class extends Blob {
      async arrayBuffer() {
        const buffer = await super.arrayBuffer();

        if (this.type === "application/pdf") {
          if (window.holdExportPreview) {
            window.holdExportPreview = false;
            await new Promise((resolve) => (window.releaseExportPreview = resolve));
          }

          window.exportedPreviewBytes = [...new Uint8Array(buffer)];
          window.exportedPreviewGeneration = (window.exportedPreviewGeneration ?? 0) + 1;
        }

        return buffer;
      }
    };
  });
}

async function previewBytes(client) {
  const dialog = client.$('[role="dialog"]');
  await dialog.$('canvas[data-rendered-page="1"]').waitForExist();
  await client.waitUntil(() => dialog.$("button=Save PDF").isEnabled());

  return Buffer.from(await client.execute(() => window.exportedPreviewBytes));
}

async function observeImages(page) {
  const { fnArray } = await page.getOperatorList();
  const images = fnArray.filter((operation) => operation === OPS.paintImageXObject).length;
  const annotations = await page.getAnnotations();
  const linkedImage = annotations.some(({ dest, rect }) => dest && rect[3] - rect[1] > 50);

  return { images, linkedImage };
}

async function inspectPacket(bytes) {
  const task = getDocument({ data: Uint8Array.from(bytes), useWasm: false });

  try {
    const document = await task.promise;
    const pages = [];
    const images = [];

    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      expect(page.view[2]).toBeCloseTo(595.28, 1);
      expect(page.view[3]).toBeCloseTo(841.89, 1);
      const text = (await page.getTextContent()).items.map((item) => item.str ?? "").join(" ");
      expect(text).toContain("Glass Station");
      expect(text).not.toContain("GM packet");
      pages.push(text);

      images.push(await observeImages(page));
    }

    const text = pages.join(" ").replace(/\s+/g, " ");
    const galleryPage = pages.findIndex((page) => page.includes("Relay Gallery")) + 1;
    const printedPage = text.match(/Gallery\s*\(p\.\s*(\d+)\)/)?.[1];
    expect(galleryPage).toBeGreaterThan(0);
    expect(printedPage).toBe(String(galleryPage));
    expect(text).toContain("Entering the gallery");
    expect(text).toContain("Blue lights flicker");
    expect(text).toContain("你好世界");
    expect(text).toContain("🛰");
    expect(text.match(/Relay signal \d{3}/g)).toHaveLength(100);
    expect(pages.filter((page) => page.includes("Relay outcomes")).length).toBeGreaterThan(1);
    expect(images.reduce((count, page) => count + page.images, 0)).toBe(2);
    expect(images.some((page) => page.linkedImage)).toBe(true);

    return galleryPage;
  } finally {
    await task.destroy();
  }
}

async function renderedPageText(bytes) {
  const task = getDocument({ data: Uint8Array.from(bytes), useWasm: false });

  try {
    const document = await task.promise;
    const pages = [];

    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const { items } = await page.getTextContent();

      pages.push(
        items
          .map((item) => item.str ?? "")
          .join(" ")
          .replace(/\s+/g, " "),
      );
    }

    return pages;
  } finally {
    await task.destroy();
  }
}

async function outline(client) {
  return client.execute(() => {
    const rows = document.querySelectorAll('[role="dialog"] [data-export-note]');
    const title = (row) => row?.dataset.exportNote.replace(/\.md$/, "") ?? null;

    return [...rows].map((row) => [
      title(row),
      title(row.parentElement.closest("[data-export-note]")),
    ]);
  });
}

async function captureDragPosition(client, source, target, placement) {
  await client.waitUntil(
    () =>
      client.execute(
        (source, target, placement) => {
          const top = (title) =>
            document.querySelector(`[data-export-note="${title}.md"]`).getBoundingClientRect().top;

          return top(source) < top(target) === (placement === "before");
        },
        source,
        target,
        placement,
      ),
    { timeout: 5_000, timeoutMsg: `Dragging ${source} did not shift it ${placement} ${target}.` },
  );
  await capturePacketStep(`packet-drag-${source.toLowerCase().replaceAll(" ", "-")}.png`);
}

async function dragRow(client, source, target, placement) {
  const accepted = await client.execute(
    (source, target, placement) => {
      const row = (title) => document.querySelector(`[data-export-note="${title}.md"]`);
      const grip = row(source).querySelector('[draggable="true"]');
      const destination = row(target).firstElementChild;
      const dataTransfer = new DataTransfer();
      const start = grip.getBoundingClientRect();
      const end = destination.getBoundingClientRect();
      const dropY = placement === "before" ? end.top + 5 : end.bottom - 5;

      const dispatch = (element, type, clientX, clientY) =>
        element.dispatchEvent(
          new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX, clientY }),
        );

      dispatch(grip, "dragstart", start.left + 5, start.top + 5);
      const accepted = !dispatch(destination, "dragover", end.left + 5, dropY);

      window.finishPacketDrag = () => {
        dispatch(destination, "drop", end.left + 5, dropY);
        dispatch(grip, "dragend", end.left + 5, dropY);
        delete window.finishPacketDrag;
      };

      return accepted;
    },
    source,
    target,
    placement,
  );

  try {
    expect(accepted).toBe(true);
    await captureDragPosition(client, source, target, placement);
  } finally {
    await client.execute(() => window.finishPacketDrag());
  }
}

export function registerPdfExportSuite() {
  it("exports the reviewed A4 packet after detaching a linked Room", async () => {
    const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-export-"));
    const root = join(fixture, "Glass Station");
    const destination = join(fixture, "Exported packet.pdf");
    const cancel = join(fixture, "cancel-pdf-export");
    let app;

    try {
      seedPacket(root);
      app = await launchFixture(fixture, { offline: true });
      const { client } = app;
      await openStation(client);
      await observePreview(client);

      const open = () =>
        client.execute(() =>
          window.__TAURI_INTERNALS__.invoke("perform_test_file_item", {
            submenu: "Export",
            title: "PDF…",
          }),
        );

      const editor = client.$(".editor-session:not([inert]) .cm-content");
      const dialog = client.$('[role="dialog"]');
      const note = join(root, "Glass Station.md");
      const source = readFileSync(note);
      await editor.click();
      await expect(editor).toBeFocused();
      await client.keys([Key.Shift, Key.ArrowRight]);
      await client.keys([Key.Command, "e"]);
      await expect(dialog.$('input[aria-label="Export title"]')).toHaveValue("Glass Station");
      await dialog.$("button=Cancel").click();
      await expect(dialog).not.toExist();
      await expect(editor).toBeFocused();

      await open();
      const attached = await previewBytes(client);
      const attachedPage = await inspectPacket(attached);
      await capturePacketStep("packet-pdf-attached.png");

      const previousGeneration = await client.execute(() => window.exportedPreviewGeneration);
      await client.execute(() => (window.holdExportPreview = true));
      await dialog.$('button[aria-label="Detach Relay Gallery"]').click();
      await client.waitUntil(() => client.execute(() => Boolean(window.releaseExportPreview)));
      await expect(dialog.$("button=Save PDF")).toBeDisabled();
      await client.execute(() => window.releaseExportPreview());
      await client.waitUntil(() =>
        client.execute(
          (previous) => window.exportedPreviewGeneration > previous,
          previousGeneration,
        ),
      );
      const detached = await previewBytes(client);
      expect(await inspectPacket(detached)).toBeGreaterThan(attachedPage);
      await capturePacketStep("packet-pdf-export.png");

      writeFileSync(cancel, "");
      await dialog.$("button=Save PDF").click();
      await client.waitUntil(() => dialog.$("button=Save PDF").isEnabled());
      expect(existsSync(destination)).toBe(false);
      await expect(client.$("button=Show in Finder")).not.toExist();
      rmSync(cancel);
      await dialog.$("button=Save PDF").click();
      await client.waitUntil(() => existsSync(destination));
      expect(readFileSync(destination).equals(detached)).toBe(true);
      await expect(dialog).not.toExist();
      await expect(editor).toBeFocused();
      await expect(client.$("div=PDF exported.")).toBeDisplayed();
      await expect(client.$("button=Show in Finder")).toBeDisplayed();

      if (process.env.PREP_VIBE_PDF_EVIDENCE === "1") {
        await capturePacketStep("packet-pdf-saved.png");
      }

      rmSync(destination);
      await client.$("button=Show in Finder").click();
      await expect(client.$("div=Could not show the PDF in Finder.")).toBeDisplayed();
      expect(readFileSync(note).equals(source)).toBe(true);
    } finally {
      app?.child.kill();
      await app?.exited;
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("assembles and reorders a nested PDF packet before resetting the export", async () => {
    const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-packet-outline-"));
    let app;

    try {
      seedPacketOutline(join(fixture, "Glass Station"));
      app = await launchFixture(fixture, { offline: true });
      const { client } = app;
      await openStation(client);
      await observePreview(client);

      const dialog = client.$('[role="dialog"]');
      const include = (title) => dialog.$(`[role="checkbox"][aria-label="Include ${title}"]`);
      const detach = (title) => dialog.$(`button[aria-label="Detach ${title}"]`);
      const title = dialog.$('input[aria-label="Export title"]');
      const search = dialog.$('input[aria-label="Find a note"]');

      const open = async () => {
        await client.execute(() =>
          window.__TAURI_INTERNALS__.invoke("emit_test_go_command", { command: "command-palette" }),
        );
        await client.$('input[aria-label="Search commands"]').setValue("pdf");
        await client.$('[role="option"]*=Export PDF').click();
      };

      const initial = [
        ["Glass Station", null],
        ["Relay Annex", "Glass Station"],
        ["Relay Gallery", "Relay Annex"],
        ["Signal Vault", "Relay Annex"],
        ["Debrief", null],
        ["Field Log", null],
      ];

      await open();
      await expect(title).toHaveValue("Glass Station");
      expect(await outline(client)).toEqual(initial);
      await expect(dialog.$("select")).not.toExist();
      await expect(include("Relay Gallery")).toHaveAttribute("aria-checked", "true");
      await expect(include("Field Log")).toHaveAttribute("aria-checked", "false");
      await previewBytes(client);
      await capturePacketStep("packet-outline-initial.png");

      await dragRow(client, "Glass Station", "Debrief", "after");
      expect(await outline(client)).toEqual([initial[4], ...initial.slice(0, 4), initial[5]]);
      await capturePacketStep("packet-outline-root-reordered.png");

      await dragRow(client, "Signal Vault", "Relay Gallery", "before");
      expect(await outline(client)).toEqual([
        initial[4],
        initial[0],
        initial[1],
        initial[3],
        initial[2],
        initial[5],
      ]);
      await capturePacketStep("packet-outline-rooms-reordered.png");

      await detach("Relay Annex").click();
      expect(await outline(client)).toEqual([
        initial[4],
        initial[0],
        ["Relay Annex", null],
        initial[3],
        initial[2],
        initial[5],
      ]);
      await capturePacketStep("packet-outline-branch-detached.png");

      await detach("Relay Gallery").click();
      expect(await outline(client)).toEqual([
        initial[4],
        initial[0],
        ["Relay Annex", null],
        initial[3],
        ["Relay Gallery", null],
        initial[5],
      ]);
      await include("Relay Annex").click();
      await expect(include("Signal Vault")).toHaveAttribute("aria-checked", "false");
      await expect(include("Relay Gallery")).toHaveAttribute("aria-checked", "true");
      await include("Signal Vault").click();
      await expect(include("Relay Annex")).toHaveAttribute("aria-checked", "false");
      await expect(include("Signal Vault")).toHaveAttribute("aria-checked", "true");
      const pages = await renderedPageText(await previewBytes(client));
      expect(pages).toHaveLength(4);
      expect(pages[0]).toContain("Return to the bridge.");
      expect(pages[1]).toContain("The station tracks arriving ships.");
      expect(pages[2]).toContain("The vault stores the original signal recordings.");
      expect(pages[3]).toContain("Light enters through the gallery windows.");
      expect(pages.join(" ")).not.toContain("The annex receives telemetry.");
      await capturePacketStep("packet-outline-excluded-parent.png");

      await search.setValue("Signal Vault");
      expect(await outline(client)).toEqual([["Relay Annex", null], initial[3]]);
      await search.setValue("Field Log");
      expect(await outline(client)).toEqual([initial[5]]);
      await include("Field Log").click();
      await expect(search).toHaveValue("Field Log");
      await expect(include("Field Log")).toHaveAttribute("aria-checked", "true");
      await capturePacketStep("packet-outline-search-included.png");

      await search.clearValue();
      await title.setValue("Bridge reference");
      const renamed = await renderedPageText(await previewBytes(client));
      expect(renamed).toHaveLength(5);
      expect(renamed.every((page) => page.includes("Bridge reference"))).toBe(true);
      expect(renamed[4]).toContain("The crew filed three reports.");

      await dialog.$('button[aria-label="Next page"]').click();
      await dialog.$('canvas[data-rendered-page="2"]').waitForExist();
      await capturePacketStep("packet-outline-preview-next.png");
      await dialog.$('button[aria-label="Previous page"]').click();
      await dialog.$('canvas[data-rendered-page="1"]').waitForExist();

      await dialog.$('button[aria-label="Close export"]').click();
      await expect(dialog).not.toExist();
      await open();
      await expect(title).toHaveValue("Glass Station");
      expect(await outline(client)).toEqual(initial);
      await expect(include("Field Log")).toHaveAttribute("aria-checked", "false");
      await expect(include("Relay Annex")).toHaveAttribute("aria-checked", "true");
      await previewBytes(client);
      await capturePacketStep("packet-outline-reopened.png");
    } finally {
      app?.child.kill();
      await app?.exited;
      rmSync(fixture, { recursive: true, force: true });
    }
  });
}
