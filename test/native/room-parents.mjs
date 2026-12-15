import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Key } from "webdriverio";
import { commandClick, launchFixture, toggleReading } from "./webdriver-fixture.mjs";
import { captureTestArtifact } from "./wdio.conf.mjs";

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

const linkedRelay = note(
  "type: location\n",
  "Outer Relay",
  "The repeater is still transmitting. [West Annex](../Places/West%20Annex.md)",
);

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

function campaignFixture(fixture, extraNotes) {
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
    ...extraNotes,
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

const pendingParentNotice =
  '[role="status"]=Save the other parent change before replaying this one.';

async function withCampaign(run, extraNotes = []) {
  const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-room-parents-"));
  const root = campaignFixture(fixture, extraNotes);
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

async function expectParent(client, path, parent) {
  const placement = parent ? `[data-rail-parent="${parent}"]` : ":not([data-rail-parent])";
  await expect(client.$$(row(path))).toBeElementsArrayOfSize(1);
  await expect(client.$(`${row(path)}${placement}`)).toBeDisplayed();
}

async function dragNote(client, source, target, destination) {
  // The embedded driver dispatches synthetic PointerEvents with no capturable pointer.
  await client.execute(() => {
    document.body.setPointerCapture = () => undefined;
  });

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
  const targetRow = expect(client.$(row(target)));

  if (destination) {
    await targetRow.toHaveAttribute("class", expect.stringContaining("drop-target"));
    await expect(client.$(row(destination))).toHaveAttribute(
      "class",
      expect.stringContaining("destination"),
    );
  } else {
    await targetRow.not.toHaveAttribute("class", expect.stringContaining("drop-target"));
  }

  await client.action("pointer").up({ button: 0 }).perform();
}

function nestedLocationFixture() {
  const concourse = "Places/Inner Concourse.md";
  const namedAnnex = "Places/Signal Annex.md";
  const observatory = "Places/Signal Observatory.md";
  const concourseYaml = "type: location\nkeep: true # keep this metadata\n";

  const concourseBody = (parent = "") =>
    note(concourseYaml + parent, "Inner Concourse", "Follow the light strips through the annex.");

  const relayBody = note("type: location\n", "Outer Relay", "The repeater is still transmitting.");

  const annexBody = note(
    "type: location\nparent: ../Locations/Outer%20Relay.md\n",
    "West Annex",
    "A raised gangway overlooks the bay.",
  );

  const galleryBody = gallerySource("parent: ../Places/Inner%20Concourse.md\n");

  const extraNotes = [
    [concourse, concourseBody()],
    [observatory, note("type: location\n", "Signal Observatory", "The telescope is parked.")],
  ];

  return {
    concourse,
    namedAnnex,
    observatory,
    concourseBody,
    relayBody,
    annexBody,
    galleryBody,
    extraNotes,
  };
}

async function nestLocations(client, root, fixture) {
  const { concourse, concourseBody, annexBody, galleryBody } = fixture;
  await client.$(row(annex)).click();
  await expect(client.$(choose)).toHaveText("Set parent location…");
  await client.$(choose).click();
  await client.$(row(relay)).click();
  await expectParent(client, annex, relay);
  await client.waitUntil(() => readFileSync(join(root, annex), "utf8") === annexBody);

  await dragNote(client, concourse, annex, annex);
  await expectParent(client, concourse, annex);
  await client.waitUntil(
    () =>
      readFileSync(join(root, concourse), "utf8") === concourseBody("parent: West%20Annex.md\n"),
  );

  await client.$(row(gallery)).click();
  await client.$(choose).click();
  await client.$(row(concourse)).click();
  await expectParent(client, gallery, concourse);
  await client.waitUntil(() => readFileSync(join(root, gallery), "utf8") === galleryBody);
}

async function rejectCycle(client, root, fixture) {
  const { concourse, observatory, relayBody } = fixture;
  await client.$(row(relay)).click();
  await client.$(choose).click();
  await expect(client.$(row(observatory))).toBeDisplayed();

  for (const invalid of [relay, annex, concourse]) {
    await expect(client.$(row(invalid))).not.toExist();
  }

  await client.keys(Key.Escape);
  await dragNote(client, relay, gallery);
  await expectParent(client, relay);
  await expectParent(client, annex, relay);
  expect(readFileSync(join(root, relay), "utf8")).toBe(relayBody);
}

async function renameMiddleLocation(client, root, fixture) {
  const { concourse, concourseBody, namedAnnex, annexBody, galleryBody } = fixture;
  await client.$(row(annex)).moveTo();
  await client.$('button[aria-label="Actions for West Annex"]').click();
  await client.$('[role="menuitem"]=Rename Note…').click();
  const field = client.$('[role="dialog"] input');
  await field.waitForDisplayed();
  await field.setValue("Signal Annex");
  await client.keys(Key.Return);
  await expectParent(client, namedAnnex, relay);
  await expectParent(client, concourse, namedAnnex);
  await expectParent(client, gallery, concourse);
  expect(existsSync(join(root, annex))).toBe(false);
  expect(readFileSync(join(root, namedAnnex), "utf8")).toBe(annexBody);
  expect(readFileSync(join(root, concourse), "utf8")).toBe(
    concourseBody("parent: Signal%20Annex.md\n"),
  );
  expect(readFileSync(join(root, gallery), "utf8")).toBe(galleryBody);

  await client.$(row(gallery)).click();
  await expect(client.$(parentLink)).toHaveText("Inner Concourse");
  captureTestArtifact("nested-locations.png");
}

async function deleteAndRestoreMiddleLocation(client, root, fixture) {
  const { concourse, concourseBody, namedAnnex, annexBody, galleryBody } = fixture;
  await client.execute((selector) => document.querySelector(selector).focus(), row(namedAnnex));
  await client.keys(Key.Backspace);
  const sheet = client.$('[role="alertdialog"]');
  const move = sheet.$("button=Move to Trash");
  await move.waitForDisplayed();
  await expect(sheet.$$("code")).toBeElementsArrayOfSize(1);
  await expect(sheet.$("code")).toHaveText("parent: Signal%20Annex.md");
  await move.click();
  await sheet.waitForDisplayed({ reverse: true });
  await expectParent(client, concourse);
  await expectParent(client, gallery, concourse);
  expect(existsSync(join(root, namedAnnex))).toBe(false);
  expect(readFileSync(join(root, concourse), "utf8")).toBe(concourseBody());
  expect(readFileSync(join(root, gallery), "utf8")).toBe(galleryBody);

  await client.keys([Key.Command, "z"]);
  await expect(sheet).toHaveText(expect.stringContaining("Restore Signal Annex.md?"));
  await sheet.$("button=Restore").click();
  await sheet.waitForDisplayed({ reverse: true });
  await expectParent(client, namedAnnex, relay);
  await expectParent(client, concourse);
  expect(readFileSync(join(root, namedAnnex), "utf8")).toBe(annexBody);
  expect(readFileSync(join(root, concourse), "utf8")).toBe(concourseBody());
}

async function checkParentHistory(client, root) {
  const activate = async (path) => {
    const button = client.$(row(path));

    await button.click();
    await expect(button).toHaveAttribute("aria-current", "true");
  };

  const setParent = async (path, parent) => {
    await activate(path);
    await client.$(choose).click();
    await client.$(row(parent)).click();
    await expectParent(client, path, parent);
  };

  const detachParent = () => client.$(`${active} [aria-label="Detach from Location"]`).click();

  const hasParent = (path, value) => readFileSync(join(root, path), "utf8").includes(value);
  const cycleNotice = () => client.$('[role="status"]=That parent would create a cycle.');

  await setParent(annex, relay);
  await client.waitUntil(() => hasParent(annex, relayParent));
  await detachParent();
  await expectParent(client, annex);
  await client.waitUntil(() => !hasParent(annex, "parent:"));
  await commandClick(client, `${active} .cm-content [data-note-path="${relay}"]`);
  await expect(client.$('[role="tab"][aria-selected="true"] .tab-label')).toHaveText("Outer Relay");
  await expect(client.$(".tab-label=West Annex")).toBeDisplayed();
  await setParent(relay, annex);
  await client.waitUntil(() => hasParent(relay, annexParent));

  await activate(annex);
  await client.keys([Key.Command, "z"]);
  await expectParent(client, relay, annex);
  await expectParent(client, annex);
  await expect(cycleNotice()).toBeDisplayed();
  expect(hasParent(annex, "parent:")).toBe(false);

  await activate(relay);
  await detachParent();
  await expectParent(client, relay);
  await client.waitUntil(() => !hasParent(relay, "parent:"));
  await activate(annex);
  await toggleReading(client);
  await client.$(`${active} .note-preview`).waitForDisplayed();
  await client.keys([Key.Command, "z"]);
  await expectParent(client, annex, relay);
  await client.waitUntil(() => hasParent(annex, relayParent));

  await client.keys([Key.Command, "z"]);
  await expectParent(client, annex);
  await client.waitUntil(() => !hasParent(annex, "parent:"));
  await setParent(relay, annex);
  await client.waitUntil(() => hasParent(relay, annexParent));
  await activate(annex);
  await client.$(`${active} .note-preview`).click();
  await client.keys([Key.Command, Key.Shift, "Z"]);
  await expectParent(client, relay, annex);
  await expect(cycleNotice()).toBeDisplayed();
  expect(hasParent(annex, "parent:")).toBe(false);
}

async function checkPendingParentHistory(client, root) {
  const annexFile = join(root, annex);
  const relayFile = join(root, relay);
  const retry = client.$("button=Retry");

  await client.$(row(annex)).click();
  await client.$(choose).click();
  await client.$(row(relay)).click();
  await expectParent(client, annex, relay);
  await client.waitUntil(() => readFileSync(annexFile, "utf8").includes(relayParent));
  await client.$(`${active} [aria-label="Detach from Location"]`).click();
  await expectParent(client, annex);
  await client.waitUntil(() => !readFileSync(annexFile, "utf8").includes("parent:"));

  chmodSync(dirname(relayFile), 0o555);

  try {
    await dragNote(client, relay, annex, annex);
    await expect(retry).toBeDisplayed();
    await expectParent(client, relay);
    await client.keys([Key.Command, "z"]);
    await expectParent(client, annex);
    await expect(client.$(pendingParentNotice)).toBeDisplayed();
    expect(readFileSync(annexFile, "utf8")).not.toContain("parent:");
  } finally {
    chmodSync(dirname(relayFile), 0o755);
  }

  await retry.click();
  await expectParent(client, relay, annex);
  await client.waitUntil(() => readFileSync(relayFile, "utf8").includes(annexParent));
  expect(readFileSync(annexFile, "utf8")).not.toContain("parent:");
}

async function checkMountedPendingParentHistory(client, root, detachWithUndo) {
  const activate = async (path) => {
    const button = client.$(row(path));

    await button.click();
    await expect(button).toHaveAttribute("aria-current", "true");
  };

  const setParent = async (path, parent) => {
    await activate(path);
    await client.$(choose).click();
    await client.$(row(parent)).click();
    await expectParent(client, path, parent);
  };

  const detachParent = () => client.$(`${active} [aria-label="Detach from Location"]`).click();
  const hasParent = (path, value) => readFileSync(join(root, path), "utf8").includes(value);
  const retry = client.$("button=Retry");
  const annexFolder = dirname(join(root, annex));

  await setParent(relay, annex);
  await client.waitUntil(() => hasParent(relay, annexParent));
  await detachParent();
  await expectParent(client, relay);
  await client.waitUntil(() => !hasParent(relay, "parent:"));
  await commandClick(client, `${active} .cm-content [data-note-path="${annex}"]`);
  await expect(client.$('[role="tab"][aria-selected="true"] .tab-label')).toHaveText("West Annex");
  await expect(client.$(".tab-label=Outer Relay")).toBeDisplayed();
  await setParent(annex, relay);
  await client.waitUntil(() => hasParent(annex, relayParent));
  chmodSync(annexFolder, 0o555);

  try {
    if (detachWithUndo) await client.keys([Key.Command, "z"]);
    else await detachParent();

    await expectParent(client, annex);
    await expect(retry).toBeDisplayed();
    expect(hasParent(annex, relayParent)).toBe(true);

    await activate(relay);
    await client.keys([Key.Command, "z"]);
    await expectParent(client, relay);
    await expect(client.$(pendingParentNotice)).toBeDisplayed();
    expect(hasParent(relay, "parent:")).toBe(false);
  } finally {
    chmodSync(annexFolder, 0o755);
  }

  await retry.click();
  await client.waitUntil(() => !hasParent(annex, "parent:"));
  await expect(retry).not.toExist();
  await client.keys([Key.Command, "z"]);
  await expectParent(client, relay, annex);
  await client.waitUntil(() => hasParent(relay, annexParent));
}

async function checkMountedParentConflict(client, root) {
  const annexFile = join(root, annex);
  const relayFile = join(root, relay);
  const diskAnnex = readFileSync(annexFile, "utf8").replace("A raised gangway", "A blue gangway");
  const activeTab = client.$('[role="tab"][aria-selected="true"] .tab-label');

  await client.$(row(relay)).click();
  await commandClick(client, `${active} .cm-content [data-note-path="${annex}"]`);
  await expect(activeTab).toHaveText("West Annex");
  writeFileSync(annexFile, diskAnnex);

  await client.$(choose).click();
  await client.$(row(relay)).click();
  await expect(client.$('//*[@role="alert" and contains(., "West Annex.md")]')).toHaveText(
    expect.stringContaining("changed on disk"),
  );
  await expectParent(client, annex);
  expect(readFileSync(annexFile, "utf8")).toBe(diskAnnex);

  await client.keys([Key.Command, "w"]);
  await expect(activeTab).toHaveText("Outer Relay");
  await client.$(choose).click();
  await client.$(row(annex)).click();
  await expectParent(client, relay, annex);
  await client.waitUntil(() => readFileSync(relayFile, "utf8").includes(annexParent));
  expect(readFileSync(annexFile, "utf8")).toBe(diskAnnex);
}

async function checkRailDisclosure(client) {
  const section = client.$("button=Locations");
  const branch = (title) => client.$(`button[aria-label^="Child notes under ${title}"]`);
  const outer = () => branch("Outer Relay");
  const inner = () => branch("West Annex");
  const galleryRow = () => client.$(row(gallery));
  const editor = () => client.$(`${active} .cm-content`);
  const containsCurrent = expect.stringContaining("contains current note");

  async function press(button, key) {
    const id = await button.getAttribute("id");
    await client.execute((id) => document.getElementById(id).focus(), id);
    await expect(button).toBeFocused();
    await client.keys(key);
  }

  await expect(section).toHaveAttribute("aria-expanded", "true");
  await expect(outer()).toHaveAttribute("aria-expanded", "true");
  await expect(inner()).toHaveAttribute("aria-expanded", "true");
  await expect(branch("The Relay Gallery")).not.toExist();
  await galleryRow().click();
  await expect(editor()).toHaveText(expect.stringContaining(galleryProse));

  await press(inner(), Key.Return);
  await expect(inner()).toHaveAttribute("aria-expanded", "false");
  await expect(inner()).toHaveAttribute("aria-label", containsCurrent);
  await expect(galleryRow()).not.toBeDisplayed();
  await expect(editor()).toHaveText(expect.stringContaining(galleryProse));
  captureTestArtifact("sidebar-collapsed-branch.png");

  await section.click();
  await expect(section).toHaveAttribute("aria-expanded", "false");
  await expect(section).toHaveAttribute("aria-label", containsCurrent);
  await expect(outer()).not.toBeDisplayed();
  await expect(client.$(row(session))).toBeDisplayed();
  await expect(editor()).toHaveText(expect.stringContaining(galleryProse));
  captureTestArtifact("sidebar-collapsed-section.png");

  await press(section, Key.Space);
  await expect(section).toHaveAttribute("aria-expanded", "true");
  await expect(inner()).toHaveAttribute("aria-expanded", "false");
  await expect(galleryRow()).not.toBeDisplayed();

  await outer().click();
  await expect(outer()).toHaveAttribute("aria-expanded", "false");
  await expect(outer()).toHaveAttribute("aria-label", containsCurrent);
  await expect(inner()).not.toBeDisplayed();
  await expect(editor()).toHaveText(expect.stringContaining(galleryProse));
  await press(outer(), Key.Space);
  await expect(inner()).toHaveAttribute("aria-expanded", "false");
  await inner().click();
  await expect(galleryRow()).toHaveAttribute("aria-current", "true");
  await expect(inner()).not.toHaveAttribute("aria-label", containsCurrent);
  captureTestArtifact("sidebar-expanded-tree.png");

  await client.$(row(annex)).click();
  await expect(editor()).toHaveText(expect.stringContaining("A raised gangway overlooks the bay."));
  await expect(inner()).toHaveAttribute("aria-expanded", "true");
  await inner().click();
  await expect(inner()).toHaveAttribute("aria-expanded", "false");
  await expect(inner()).not.toHaveAttribute("aria-label", containsCurrent);
  await expect(client.$(row(annex))).toHaveAttribute("aria-current", "true");
}

export function registerRoomParentSuite() {
  it("remembers collapsed branches while the hidden note stays open in the editor", async () => {
    await withCampaign(checkRailDisclosure, [
      [annex, nestedLocationFixture().annexBody],
      [gallery, gallerySource("parent: ../Places/West%20Annex.md\n")],
    ]);
  });

  it("reconciles a mounted parent save conflict from disk and releases other notes", async () => {
    await withCampaign(checkMountedParentConflict, [[relay, linkedRelay]]);
  });

  for (const action of ["detach", "Undo"]) {
    it(`waits for a mounted Location parent save after ${action} before replaying another note`, async () => {
      await withCampaign(
        (client, root) => checkMountedPendingParentHistory(client, root, action === "Undo"),
        [[relay, linkedRelay]],
      );
    });
  }

  it("waits for a closed Location parent save before replaying another note", async () => {
    await withCampaign(checkPendingParentHistory);
  });

  it("blocks cyclic parent Undo and Redo and allows retry after the parent moves", async () => {
    const linkedAnnex = note(
      "type: location\n",
      "West Annex",
      "A raised gangway overlooks the bay. [Outer Relay](../Locations/Outer%20Relay.md)",
    );

    await withCampaign(checkParentHistory, [[annex, linkedAnnex]]);
  });

  it("nests Locations, rejects cycles, and preserves their children through rename and deletion", async () => {
    const hierarchy = nestedLocationFixture();

    await withCampaign(async (client, root, reopenOffline) => {
      await nestLocations(client, root, hierarchy);
      await rejectCycle(client, root, hierarchy);
      await renameMiddleLocation(client, root, hierarchy);
      await deleteAndRestoreMiddleLocation(client, root, hierarchy);

      const reopened = await reopenOffline();
      await expectParent(reopened, hierarchy.namedAnnex, relay);
      await expectParent(reopened, hierarchy.concourse);
      await expectParent(reopened, gallery, hierarchy.concourse);
    }, hierarchy.extraNotes);
  });

  it("nests Factions under a single parent and rejects cyclic and cross-type drops", async () => {
    const alliance = "Factions/Outer Planets Alliance.md";
    const union = "Factions/Transport Union.md";
    const tycho = "Factions/Tycho Cell.md";
    const crew = "Factions/Dock Crew.md";
    const factionYaml = "type: faction\n";
    const allianceSource = note(factionYaml, "Outer Planets Alliance", "An alliance of cells.");

    const tychoSource = (parent = "") =>
      note(`${factionYaml}${parent}`, "Tycho Cell", "A cell operating from Tycho Station.");

    await withCampaign(
      async (client, root, reopenOffline) => {
        await client.$(row(tycho)).click();
        await expect(client.$(choose)).toHaveText("Set parent faction…");
        await client.$(choose).click();
        await client.$(row(alliance)).click();
        await expectParent(client, tycho, alliance);
        await expectParent(client, crew, tycho);
        await expect(client.$(parentLink)).toHaveText("Outer Planets Alliance");
        const tychoFile = join(root, tycho);
        await client.waitUntil(
          () =>
            readFileSync(tychoFile, "utf8") ===
            tychoSource("parent: Outer%20Planets%20Alliance.md\n"),
        );
        captureTestArtifact("nested-factions.png");

        await client.$(row(alliance)).click();
        await client.$(choose).click();
        await expect(client.$(row(union))).toBeDisplayed();

        for (const invalid of [alliance, tycho, crew, relay]) {
          await expect(client.$(row(invalid))).not.toExist();
        }

        await client.keys(Key.Escape);

        await dragNote(client, alliance, crew);
        await dragNote(client, alliance, relay);
        await expectParent(client, alliance);
        expect(readFileSync(join(root, alliance), "utf8")).toBe(allianceSource);

        await dragNote(client, tycho, union, union);
        await expectParent(client, tycho, union);
        await client.waitUntil(
          () => readFileSync(tychoFile, "utf8") === tychoSource("parent: Transport%20Union.md\n"),
        );

        const reopened = await reopenOffline();
        await expectParent(reopened, tycho, union);
        await expectParent(reopened, crew, tycho);
      },
      [
        [alliance, allianceSource],
        [union, note(factionYaml, "Transport Union", "A union of shippers.")],
        [tycho, tychoSource()],
        [crew, note(`${factionYaml}parent: Tycho%20Cell.md\n`, "Dock Crew", "A crew at the dock.")],
      ],
    );
  });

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

      await toggleReading(client);
      await expect(client.$(parentLink)).toHaveText("Outer Relay");
      await client.$(parentLink).click();
      await expect(client.$(row(relay))).toHaveAttribute("aria-current", "true");
      await client.$(row(gallery)).click();
      await toggleReading(client);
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

      await dragNote(client, booth, lock, relay);
      await expectParent(client, booth, relay);
      await client.waitUntil(
        () =>
          readFileSync(join(root, booth), "utf8") ===
          boothSource.replace("parent: ../Sessions/The%20Signal.md\n", relayParent),
      );
      await expect(client.$(row(gallery))).toHaveAttribute("aria-current", "true");
      await dragNote(client, booth, annex, annex);
      await expectParent(client, booth, annex);
      await client.waitUntil(
        () =>
          readFileSync(join(root, booth), "utf8") ===
          boothSource.replace("parent: ../Sessions/The%20Signal.md\n", annexParent),
      );
      await expect(client.$(row(gallery))).toHaveAttribute("aria-current", "true");

      await client.$(row(session)).click();
      await toggleReading(client);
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

  it("stops changing a Room’s parent when the saved file is inconsistent", async () => {
    await withCampaign(async (client, root) => {
      const file = join(root, gallery);
      await client.$(row(gallery)).click();
      await client.$(choose).waitForDisplayed();
      await toggleReading(client);
      writeFileSync(file, gallerySource(annexParent));
      await client.$(choose).click();
      await client.$(row(relay)).click();
      await expect(client.$('//*[@role="alert" and contains(., "Gallery.md")]')).toHaveText(
        expect.stringContaining("changed on disk"),
      );
      expect(readFileSync(file, "utf8")).toBe(gallerySource(annexParent));
    });
  });
}
