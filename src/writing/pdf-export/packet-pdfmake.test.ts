import { Result } from "@praha/byethrow";
import {
  getDocument,
  type PDFDocumentProxy,
  type PDFPageProxy,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import { expect, it } from "vitest";
import * as v from "valibot";
import { projectPfm } from "../../authoring/pfm/pfm";
import {
  defaultCreateDirectories,
  notePath,
  workspaceHandle,
  type Campaign,
  type NotePath,
} from "../../workspace/campaign-workspace";
import { renderPacket } from "./packet-pdfmake";
import { createPacketPlan, editPacket, type PacketPlan } from "./packet-plan";
import type { PacketReads } from "./packet-types";

const root = v.parse(notePath, "Location.md");
const room = v.parse(notePath, "Room.md");
const excluded = v.parse(notePath, "Excluded.md");

const campaign: Campaign = {
  workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
  notes: [
    { path: root, title: "Glass Station", properties: { type: "location" } },
    { path: room, title: "Inner Relay", properties: { type: "room", parent: "Location.md" } },
    { path: excluded, title: "Off Packet", properties: { type: "general" } },
  ],
  pdfs: [],
  createDirectories: defaultCreateDirectories,
};

function sources(markdown: ReadonlyMap<NotePath, string>, catalog = campaign): PacketReads {
  return {
    workspace: catalog.workspace,
    async readNote(path) {
      const source = markdown.get(path);
      const entry = catalog.notes.find((note) => note.path === path);

      if (source === undefined || !entry) {
        return Result.fail({ kind: "note-unreadable", path, message: "Missing test note" });
      }

      const title = entry.title;

      return Result.succeed({
        title,
        document: projectPfm(source, { campaign: catalog, path, title }),
      });
    },
    async readImage() {
      return Result.fail({ kind: "read-failed", message: "Missing test image" });
    },
  };
}

async function readAnchors(
  pdf: PDFDocumentProxy,
  page: PDFPageProxy,
  anchors: Map<string, number>,
) {
  for (const { dest } of await page.getAnnotations()) {
    if (!v.is(v.string(), dest) || anchors.has(dest)) continue;

    const target = await pdf.getDestination(dest);

    if (target) anchors.set(dest, 1 + (await pdf.getPageIndex(target[0])));
  }
}

async function print(plan: PacketPlan, reads: PacketReads) {
  const result = await renderPacket(plan, reads, new AbortController().signal);

  if (Result.isFailure(result)) throw new Error(JSON.stringify(result.error));

  const artifact = result.value;
  const bytes = new Uint8Array(await artifact.pdf.arrayBuffer());
  const loading = getDocument({ data: bytes, useWasm: false });

  try {
    const pdf = await loading.promise;
    const sheets = [];
    const textBounds: { text: string; left: number; right: number; height: number }[] = [];
    const anchors = new Map<string, number>();

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      expect(page.view[2]).toBeCloseTo(595.28);
      expect(page.view[3]).toBeCloseTo(841.89);
      const { items } = await page.getTextContent();
      const pageText = items.filter((item) => "str" in item);
      sheets.push(pageText.map(({ str }) => str).join(""));

      for (const { str, transform, width, height } of pageText) {
        const left = Number(transform[4]);
        textBounds.push({ text: str, left, right: left + width, height });
      }

      await readAnchors(pdf, page, anchors);
    }

    return { sheets, textBounds, anchors, suggestedFilename: artifact.suggestedFilename };
  } finally {
    await loading.destroy();
  }
}

it("prints a character reference that needs a CJK font in the first export", async () => {
  const plan = createPacketPlan(campaign, "GM packet", [root]);
  const { sheets } = await print(plan, sources(new Map([[root, "&#20013; and &#x6587;"]])));

  expect(sheets[0]).toContain("中 and 文");
});

it("prints the whole repeated caption when a title contains line separators", async () => {
  const title = "A\u2028".repeat(20) + "Tail of packet title";
  const plan = createPacketPlan(campaign, title, [root, excluded]);

  const reads = sources(
    new Map([
      [root, "Relay."],
      [excluded, "Beacon."],
    ]),
  );

  const { sheets } = await print(plan, reads);

  expect(sheets).toHaveLength(2);
  expect(sheets.every((sheet) => sheet.includes("Tail of packet title"))).toBe(true);
});

it("keeps the complete title in the body when the repeated caption is abbreviated", async () => {
  const title = "W".repeat(116) + " Packet end";
  const plan = createPacketPlan(campaign, title, [root, excluded]);

  const reads = sources(
    new Map([
      [root, "Relay."],
      [excluded, "Beacon."],
    ]),
  );

  const { sheets } = await print(plan, reads);

  expect(sheets).toHaveLength(2);
  expect(sheets[0].replace(/\s/gu, "")).toContain(title.replace(/\s/gu, ""));
  expect(sheets.every((sheet) => sheet.includes("…"))).toBe(true);
  expect(sheets[1]).not.toContain("Packet end");
});

it("suggests a visible filename for packet titles beginning with dots and spaces", async () => {
  const plan = createPacketPlan(campaign, ". . Packet", [root]);
  const artifact = await print(plan, sources(new Map([[root, "The crew checks the relay."]])));

  expect(artifact.suggestedFilename).toBe("Packet.pdf");
});

it("prints all columns of a wide Markdown table", async () => {
  const labels = Array.from(
    { length: 40 },
    (_, index) => `Field${String(index + 1).padStart(2, "0")}`,
  );

  const values = labels.map((label) => label.replace("Field", "Value"));
  const row = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;

  const markdown = [row(labels), row(labels.map(() => "---")), row(values)].join("\n");
  const plan = createPacketPlan(campaign, "GM packet", [root]);
  const { sheets } = await print(plan, sources(new Map([[root, markdown]])));
  const printed = sheets.join("");

  expect([...new Set(printed.match(/Field\d{2}/gu))]).toEqual(labels);
  expect([...new Set(printed.match(/Value\d{2}/gu))]).toEqual(values);
});

it("lets a page-tall Markdown table header flow while retaining the body", async () => {
  const caption = `CaptionStart ${"The relay operator checks each recorded signal. ".repeat(120)} CaptionEnd`;
  const markdown = `| ${caption} | Outcome |\n| --- | --- |\n| Status | READYFORRELAY |\n`;
  const plan = createPacketPlan(campaign, "GM packet", [root]);
  const { sheets } = await print(plan, sources(new Map([[root, markdown]])));
  const printed = sheets.join("");

  expect(sheets.length).toBeGreaterThan(1);
  expect(printed).toContain("CaptionStart");
  expect(printed).toContain("CaptionEnd");
  expect(printed).toContain("READYFORRELAY");
});

it("refuses a packet that drops characters unsupported by the PDF fonts", async () => {
  const plan = createPacketPlan(campaign, "GM packet", [root]);
  const reads = sources(new Map([[root, "The label says മലയാളം."]]));
  const result = await renderPacket(plan, reads, new AbortController().signal);

  expect(result).toBeFailure((error) => {
    expect(error).toEqual({
      kind: "layout-failed",
      message: "The PDF fonts couldn’t print some characters in this packet.",
    });
  });
});

it("prints the final title page in wrapped links and updates it when a room is detached", async () => {
  const plan = createPacketPlan(campaign, "GM packet", [root, room]);

  const intro =
    "Follow the long gallery past the oxygen tank and the old station's transmitting booth. ".repeat(
      3,
    );

  const reads = sources(
    new Map([
      [root, `${intro}See the [relay room](Room.md) and [Off Packet](Excluded.md).`],
      [room, "A narrow door opens."],
    ]),
  );

  const attached = await print(plan, reads);

  const edited = editPacket(plan, { kind: "detach", path: room });

  if (Result.isFailure(edited)) throw new Error(JSON.stringify(edited.error));

  const detached = await print(edited.value, reads);

  expect(attached.sheets).toHaveLength(1);
  expect(attached.sheets[0]).toContain("relay room (p. 1)");
  expect(detached.sheets).toHaveLength(2);
  expect(detached.sheets[0]).toContain("relay room (p. 2)");
  expect(detached.sheets[0]).toMatch(/Off\s*Packet\./u);
  expect(detached.sheets[1]).toContain("Inner Relay");
  const attachedTitle = attached.textBounds.find(({ text }) => text === "Inner Relay");
  const detachedTitle = detached.textBounds.find(({ text }) => text === "Inner Relay");
  const rootTitle = detached.textBounds.find(({ text }) => text === "Glass Station");
  expect(detachedTitle?.height).toBeGreaterThan(attachedTitle?.height ?? Number.POSITIVE_INFINITY);
  expect(detachedTitle?.height).toEqual(rootTitle?.height);
  expect([...attached.anchors.values()]).toEqual([1]);
  expect([...detached.anchors.values()]).toEqual([2]);
});

it("reflows a printed page reference when its destination grows from one digit to two", async () => {
  const locations = Array.from({ length: 8 }, (_, index) => {
    const title = `Relay-${index + 1}`;
    const path = v.parse(notePath, `${title}.md`);

    return { path, title, properties: { type: "location" } } as const;
  });

  const catalog: Campaign = {
    ...campaign,
    notes: [
      { path: root, title: "Glass Station", properties: { type: "location" } },
      ...locations,
      { path: room, title: "Inner Relay", properties: { type: "room", parent: "Relay-8.md" } },
    ],
  };

  const paths = catalog.notes.map(({ path }) => path);
  const plan = createPacketPlan(catalog, "GM packet", paths);
  const lead = "Check that the corridor is clear before leaving the relay. ".repeat(3);
  const markdown = new Map(paths.map((path) => [path, "The crew checks the relay."]));
  markdown.set(root, `${lead}Open the [relay room](Room.md).`);
  const reads = sources(markdown, catalog);

  const attached = await print(plan, reads);
  const edited = editPacket(plan, { kind: "detach", path: room });

  if (Result.isFailure(edited)) throw new Error(JSON.stringify(edited.error));

  const detached = await print(edited.value, reads);

  expect(attached.sheets[0]).toMatch(/relay\s*room\s*\(p\. 9\)/u);
  expect([...attached.anchors.values()]).toEqual([9]);
  expect(detached.sheets[0]).toMatch(/relay\s*room\s*\(p\. 10\)/u);
  expect([...detached.anchors.values()]).toEqual([10]);
  expect(detached.sheets[9]).toContain("Inner Relay");
});

it("preserves rich block text, the emoji, and long tokens inside printable margins", async () => {
  const token = "ABCDEabcde0123456789".repeat(7);

  const markdown = [
    "The beacon pulses 🛰️ twice.",
    `:::ReadAloud[**Listen** before *opening*]\n\n${token}\n\n:::`,
    ":::StatSheet[**Signals**]\n\n- *Resolve:* 8\n\n### Actions\n\n- Offer the crew access.\n\n:::",
    `:::RandomTable[Checks]\n\nLayout: 1\n\n1. ${token}\n2. Bridge\n3. Tower\n4. Cavern\n\n:::`,
  ].join("\n\n");

  const plan = createPacketPlan(campaign, "GM packet", [root]);
  const { sheets, textBounds } = await print(plan, sources(new Map([[root, markdown]])));
  const printed = sheets.join("").replace(/\s/gu, "");

  expect(printed).toContain("Thebeaconpulses🛰twice.");
  expect(printed).toContain("Listenbeforeopening");
  expect(printed).not.toContain("**Listen**");
  expect(printed).toContain("Resolve:8");
  expect(printed).toContain("ActionsOfferthecrewaccess.");
  expect(printed.split(token)).toHaveLength(3);

  for (const { text, left, right } of textBounds) {
    if (!text.trim()) continue;

    expect(left, text).toBeGreaterThanOrEqual(44 - 0.05);
    expect(right, text).toBeLessThanOrEqual(595.28 - 44 + 0.05);
  }
});

it("repeats the header for a random table nested within a long read-aloud block", async () => {
  const outcomes = Array.from(
    { length: 100 },
    (_, index) => `${index + 1}. RollMarker${String(index + 1).padStart(3, "0")} under pressure.`,
  );

  const markdown = [
    "::::ReadAloud[Narration]",
    "The person at the controls rolls.",
    ":::RandomTable[Relay outcomes]\n\nLayout: 1\n\n" + outcomes.join("\n") + "\n\n:::",
    "The screen goes dark.",
    "::::",
  ].join("\n\n");

  const plan = createPacketPlan(campaign, "GM packet", [root]);
  const { sheets } = await print(plan, sources(new Map([[root, markdown]])));

  expect(sheets.length).toBeGreaterThan(1);
  expect(sheets.every((sheet) => sheet.includes("GM packet"))).toBe(true);
  const tablePages = sheets.filter((sheet) => sheet.includes("RollMarker"));
  expect(tablePages.length).toBeGreaterThan(1);
  expect(tablePages.every((sheet) => sheet.includes("Relay outcomes"))).toBe(true);
  expect(sheets.join("").match(/RollMarker\d{3}/gu)).toEqual(
    outcomes.map((_, index) => `RollMarker${String(index + 1).padStart(3, "0")}`),
  );
});

it("preserves CJK characters in rich text without an external font request", async () => {
  const plan = createPacketPlan(campaign, "GM packet", [root]);
  const body = ":::ReadAloud[中文]\n\n你好世界 日本語 こんにちは 안녕하세요\n\n:::";
  const { sheets } = await print(plan, sources(new Map([[root, body]])));

  expect(sheets[0]).toContain("中文");
  expect(sheets[0]).toContain("你好世界 日本語 こんにちは 안녕하세요");
});

it("retains a long table title and labels oversized outcome continuations by roll", async () => {
  const title = "The gallery signals ".repeat(201) + "EndOfTitle";
  const longOutcome = "Advance ten paces and listen for a moving sentry. ".repeat(30);

  const outcomes = Array.from(
    { length: 20 },
    (_, index) => `${index + 1}. ${index === 0 ? longOutcome : "Quiet."}`,
  );

  const body = `:::RandomTable[${title}]\n\nLayout: 4\n\n${outcomes.join("\n")}\n\n:::`;
  const plan = createPacketPlan(campaign, "GM packet", [root]);
  const { sheets } = await print(plan, sources(new Map([[root, body]])));

  expect(sheets.join("").replace(/\s/gu, "")).toContain("EndOfTitle");
  const outcomeSheets = sheets.filter((sheet) => sheet.includes("Advance"));
  expect(outcomeSheets.length).toBeGreaterThan(1);
  expect(outcomeSheets.every((sheet) => /1\s*cont\./u.test(sheet))).toBe(true);
});
