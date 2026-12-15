import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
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
      const open = client.$('button[aria-disabled="false"]=Open Campaign Folder…');
      await open.waitForDisplayed();
      await open.click();
      await client.$('button[data-rail-note="Glass Station.md"]').click();
      await observePreview(client);

      await client.$("button=Export PDF").click();
      const attached = await previewBytes(client);
      const attachedPage = await inspectPacket(attached);

      const dialog = client.$('[role="dialog"]');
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
      captureTestArtifact("packet-pdf-export.png");

      writeFileSync(cancel, "");
      await dialog.$("button=Save PDF").click();
      await client.waitUntil(() => dialog.$("button=Save PDF").isEnabled());
      expect(existsSync(destination)).toBe(false);
      rmSync(cancel);
      await dialog.$("button=Save PDF").click();
      await client.waitUntil(() => existsSync(destination));
      expect(readFileSync(destination).equals(detached)).toBe(true);
    } finally {
      app?.child.kill();
      await app?.exited;
      rmSync(fixture, { recursive: true, force: true });
    }
  });
}
