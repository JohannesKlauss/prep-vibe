import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Key } from "webdriverio";
import { commandClick, launchFixture } from "./webdriver-fixture.mjs";

const gallery = "Rooms/The Relay Gallery.md";
const booth = "Observation/Observation Booth.md";
const lock = "Deck Plans/Pressure Lock.md";
const annex = "Places/West Annex.md";
const relay = "Locations/Outer Relay.md";
const session = "Sessions/The Signal.md";
const missing = "Deck Plans/Calibration Bay.md";
const galleryProse = "Blue status lamps reflect in the observation glass.";
const roomYaml = "type: room\nkeep: '🔑' # preserve exactly\n";
const relayParent = "parent: ../Locations/Outer%20Relay.md\n";
const annexParent = "parent: ../Places/West%20Annex.md\n";

function note(yaml, title, prose) {
  return `---\n${yaml}---\n<!-- prep-vibe: pfm-v1 -->\n\n# ${title}\n\n${prose}\n`;
}

function gallerySource(parent = "") {
  return (
    "\uFEFF" + note(roomYaml + parent, "The Relay Gallery", galleryProse).replaceAll("\n", "\r\n")
  );
}

const boothSource = note(
  roomYaml + "parent: ../Sessions/The%20Signal.md\n",
  "Observation Booth",
  "A chart marks the intervals between signals.",
);

const missingSource = note(
  roomYaml + "parent: ../Places/Missing.md\n",
  "Calibration Bay",
  "The equipment rack is empty.",
);

function campaignFixture(fixture) {
  const root = join(fixture, "Glass Station");

  const files = new Map([
    [gallery, gallerySource()],
    [booth, boothSource],
    [lock, note(roomYaml + relayParent, "Pressure Lock", "Two suits hang beside the hatch.")],
    [missing, missingSource],
    [annex, note("type: location\n", "West Annex", "A raised gangway overlooks the bay.")],
    [relay, note("type: location\n", "Outer Relay", "The repeater is still transmitting.")],
    [
      session,
      note(
        "type: session\n",
        "The Signal",
        "[The Relay Gallery](../Rooms/The%20Relay%20Gallery.md)",
      ),
    ],
  ]);

  for (const [path, source] of files) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source);
  }

  return root;
}

const row = (path) => `[data-rail-note="${path}"]`;
const active = ".editor-session:not([inert])";
const choose = `${active} :not([inert]).note-content [data-room-parent-choose], ${active} .note-preview [data-room-parent-choose]`;
const parentLink = `${active} :not([inert]).note-content .room-parent-details a, ${active} .note-preview .room-parent-details a`;

async function withCampaign(run) {
  const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-room-parents-"));
  const root = campaignFixture(fixture);
  let app;

  async function stop() {
    if (app) {
      app.child.kill();
      await app.exited;
      app = undefined;
    }
  }

  try {
    app = await launchFixture(fixture);
    const open = app.client.$('.start button[aria-disabled="false"]');
    await open.waitForDisplayed();
    await open.click();
    await app.client.$(row(gallery)).waitForDisplayed();
    await run(app.client, root, async () => {
      await stop();
      app = await launchFixture(fixture, { offline: true });

      return app.client;
    });
  } finally {
    await stop();
    rmSync(fixture, { recursive: true, force: true });
  }
}

async function expectParent(client, room, parent) {
  await client.waitUntil(() =>
    client.execute(
      (room, parent) => {
        const matches = [...document.querySelectorAll("[data-rail-note]")].filter(
          (button) => button.dataset.railNote === room,
        );

        const owningLocation =
          matches[0]?.closest("ul.rooms")?.previousElementSibling?.dataset.railNote;

        return matches.length === 1 && (owningLocation ?? null) === parent;
      },
      room,
      parent ?? null,
    ),
  );
}

async function dragRoom(client, source, target, destination) {
  const point = async (path) =>
    client.execute((selector) => {
      const { left, top, width, height } = document.querySelector(selector).getBoundingClientRect();

      return { x: Math.round(left + width / 2), y: Math.round(top + height / 2) };
    }, row(path));

  const start = await point(source);
  const end = await point(target);

  await client
    .action("pointer")
    .move(start)
    .down({ button: 0 })
    .move({ x: start.x + 12, y: start.y, duration: 100 })
    .move({ ...end, duration: 150 })
    .perform(true);
  await expect(client.$(row(target))).toHaveAttribute(
    "class",
    expect.stringContaining("drop-target"),
  );
  await expect(client.$(row(destination))).toHaveAttribute(
    "class",
    expect.stringContaining("destination"),
  );
  await client.action("pointer").up({ button: 0 }).perform();
}

export function registerRoomParentSuite() {
  it("chooses, detaches, drags and reopens Room parents without moving the notes", async () => {
    await withCampaign(async (client, root, reopenOffline) => {
      await client.$(row(booth)).click();
      await expect(client.$(`${active} .room-parent-details`)).toHaveText(
        expect.stringContaining("Parent location unavailable"),
      );
      await expect(readFileSync(join(root, booth), "utf8")).toBe(boothSource);
      await client.$(row(gallery)).click();
      await expect(client.$(choose)).toHaveText("Set parent location…");
      await client.$(choose).click();
      await expect(client.$('[aria-label="Parent location shortcuts"]')).toHaveText("Esc Cancel");
      await expect(client.$('nav [aria-current="true"]')).not.toExist();
      await expect(client.$(row(session))).not.toExist();
      await client.keys(Key.ArrowDown);
      await expect(client.$(row(relay))).toBeFocused();
      await client.keys(Key.Return);
      await expectParent(client, gallery, relay);
      await expect(client.$(choose)).toBeFocused();
      await expect(client.$(parentLink)).toHaveText("Outer Relay");
      await expect(client.$(`${active} .cm-content`)).toHaveText(
        expect.stringContaining(galleryProse),
      );
      await client.waitUntil(
        () => readFileSync(join(root, gallery), "utf8") === gallerySource(relayParent),
      );

      await client.$(choose).moveTo();
      await expect(client.$('[role="tooltip"]')).toHaveText("Change parent location");
      await client.$(choose).click();
      await expect(client.$(row(relay))).toBeFocused();
      await client.keys(Key.Escape);
      await expect(client.$(choose)).toBeFocused();

      await client.$(active).$("button=Read").click();
      await expect(client.$(parentLink)).toHaveText("Outer Relay");
      await client.$(parentLink).click();
      await expect(client.$(row(relay))).toHaveAttribute("aria-current", "true");
      await client.$(row(gallery)).click();
      await client.$(active).$("button=Read").click();
      await client.$('button[aria-label="Notes rail"]').click();
      await client.$(choose).click();
      await expect(client.$(".rail.overlay")).toBeDisplayed();
      await expect(client.$(row(relay))).toBeFocused();
      await client.keys(Key.ArrowDown);
      await expect(client.$(row(annex))).toBeFocused();
      await client.keys(Key.Return);
      await expect(client.$(".rail")).not.toBeDisplayed();
      await expect(client.$(choose)).toBeFocused();
      await expect(client.$(parentLink)).toHaveText("West Annex");
      await expect(client.$(`${active} .note-preview`)).toHaveText(
        expect.stringContaining(galleryProse),
      );
      await client.waitUntil(
        () => readFileSync(join(root, gallery), "utf8") === gallerySource(annexParent),
      );

      await client.$(`${active} .note-preview [aria-label="Detach from Location"]`).click();
      await expect(client.$(choose)).toHaveText("Set parent location…");
      await expect(client.$(choose)).toBeFocused();
      await client.waitUntil(() => readFileSync(join(root, gallery), "utf8") === gallerySource());

      await client.$('button[aria-label="Notes rail"]').click();
      await expectParent(client, booth);
      await expectParent(client, missing);

      // The embedded driver dispatches synthetic PointerEvents with no capturable pointer.
      await client.execute(() => {
        document.body.setPointerCapture = () => undefined;
      });
      await dragRoom(client, booth, lock, relay);
      await expectParent(client, booth, relay);
      await client.waitUntil(
        () =>
          readFileSync(join(root, booth), "utf8") ===
          boothSource.replace("parent: ../Sessions/The%20Signal.md\n", relayParent),
      );
      await expect(client.$(row(gallery))).toHaveAttribute("aria-current", "true");
      await dragRoom(client, booth, annex, annex);
      await expectParent(client, booth, annex);
      await client.waitUntil(
        () =>
          readFileSync(join(root, booth), "utf8") ===
          boothSource.replace("parent: ../Sessions/The%20Signal.md\n", annexParent),
      );
      await expect(client.$(row(gallery))).toHaveAttribute("aria-current", "true");

      await client.$(row(session)).click();
      await client.$(active).$("button=Read").click();
      await commandClick(client, `${active} .note-preview [data-note-path="${gallery}"]`);
      await expect(client.$(row(gallery))).toHaveAttribute("aria-current", "true");

      const reopened = await reopenOffline();
      await reopened.$(row(booth)).waitForDisplayed();
      await expectParent(reopened, booth, annex);
      await expectParent(reopened, missing);
      await reopened.$(row(missing)).click();
      await expect(reopened.$(`${active} .room-parent-details`)).toHaveText(
        expect.stringContaining("Parent location unavailable"),
      );
      await expect(readFileSync(join(root, missing), "utf8")).toBe(missingSource);
    });
  });

  it("regroups the Room using either accepted version of a native parent conflict", async () => {
    await withCampaign(async (client, root) => {
      const file = join(root, gallery);
      await client.$(row(gallery)).click();
      await client.$(choose).waitForDisplayed();
      await client.$(active).$("button=Read").click();
      writeFileSync(file, gallerySource(annexParent));
      await client.$(choose).click();
      await client.$(row(relay)).click();
      await client.$("button=Keep External Change").click();
      await expectParent(client, gallery, annex);
      await expect(client.$(parentLink)).toHaveText("West Annex");
      await expect(client.$(`${active} .note-preview`)).toHaveText(
        expect.stringContaining(galleryProse),
      );
      await expect(readFileSync(file, "utf8")).toBe(gallerySource(annexParent));

      writeFileSync(file, gallerySource());
      await client.$(choose).click();
      await client.$(row(relay)).click();
      await client.$("button=Keep Prep Vibe Change").click();
      await client.waitUntil(() => readFileSync(file, "utf8") === gallerySource(relayParent));
      await expectParent(client, gallery, relay);
      await expect(client.$(parentLink)).toHaveText("Outer Relay");
      await expect(client.$(`${active} .note-preview`)).toHaveText(
        expect.stringContaining(galleryProse),
      );
      await expect(readFileSync(file, "utf8")).toBe(gallerySource(relayParent));
    });
  });
}
