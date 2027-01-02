import type { EmbedSource } from "../../authoring/embeds/embed-content";
import { shortenText } from "../../authoring/embeds/embed-excerpt";
import type { PfmProjection } from "../../authoring/pfm/pfm";
import { notePropertiesFromSnapshot, type NoteType } from "../../campaign/notes/note-properties";

const npcLabels = ["Role", "Wants"] as const;
const firstImpression = "First impression";

type SummaryField = { label: (typeof npcLabels)[number] | typeof firstImpression; text: string };

export type LinkedNoteSummary = {
  kind: "note";
  title: string;
  noteType: NoteType;
  fields: readonly SummaryField[];
  excerpt: string;
};

type NoteParagraph = { from: number; text: string };

function npcField(text: string) {
  return /^(role|wants):\s*(.*)$/i.exec(text);
}

function npcSummary(paragraphs: readonly NoteParagraph[]) {
  const fields = new Map<string, string>();
  const prose: NoteParagraph[] = [];

  for (const paragraph of paragraphs) {
    const match = npcField(paragraph.text);

    if (!match) {
      prose.push(paragraph);
      continue;
    }

    const key = match[1].toLowerCase();
    const value = match[2];

    if (value && !fields.has(key)) fields.set(key, value);
  }

  return {
    prose,
    fields: npcLabels.flatMap((label): SummaryField[] => {
      const text = fields.get(label.toLowerCase());

      return text ? [{ label, text: shortenText(text, 220) }] : [];
    }),
  };
}

function namedSection(
  projection: PfmProjection,
  textAt: ReadonlyMap<number, string>,
  name: string,
) {
  const heading = projection.blocks.find(
    (block) =>
      block.kind === "heading" && textAt.get(block.range.fromUtf16)?.toLowerCase() === name,
  );

  if (heading?.kind !== "heading") return undefined;

  return projection.passages.targets.find(
    ({ kind, focusFromUtf16 }) =>
      kind === "section" && focusFromUtf16 === heading.content.fromUtf16,
  )?.range;
}

function noteProse(source: EmbedSource) {
  const { projection } = source.document;
  const passages = source.document.readPassages();

  const textAt = new Map(passages.map(({ range, text }) => [range.fromUtf16, text]));

  const prose = projection.passages.targets.flatMap(({ kind, focusFromUtf16 }): NoteParagraph[] => {
    const text = kind === "paragraph" && textAt.get(focusFromUtf16);

    return text ? [{ from: focusFromUtf16, text }] : [];
  });

  return { projection, passages, textAt, prose };
}

type NoteProse = ReturnType<typeof noteProse>;

function sectionText(
  { projection, textAt }: NoteProse,
  heading: string,
  paragraphs: readonly NoteParagraph[],
) {
  const section = namedSection(projection, textAt, heading);

  if (!section) return undefined;

  return paragraphs.find(({ from }) => from >= section.fromUtf16 && from < section.toUtf16)?.text;
}

function readAloudText({ projection, passages, textAt }: NoteProse, name: string) {
  const block = projection.directives.find(
    ({ value, range }) =>
      value.kind === "read-aloud" && textAt.get(range.fromUtf16)?.toLowerCase() === name,
  );

  if (block?.value.kind !== "read-aloud") return undefined;

  const { body } = block.value;

  return passages.find(
    ({ range }) => range.fromUtf16 >= body.fromUtf16 && range.toUtf16 <= body.toUtf16,
  )?.text;
}

type SummaryText = Pick<LinkedNoteSummary, "fields" | "excerpt">;

function roomSummary(note: NoteProse): SummaryText | undefined {
  const name = firstImpression.toLowerCase();
  const impression = readAloudText(note, name) ?? sectionText(note, name, note.prose);

  if (!impression) return undefined;

  return {
    fields: [{ label: firstImpression, text: shortenText(impression, 220) }],
    excerpt: "",
  };
}

function summaryText(noteType: NoteType, note: NoteProse): SummaryText {
  const room = noteType === "room" && roomSummary(note);

  if (room) return room;

  const selected = noteType === "npc" ? npcSummary(note.prose) : { prose: note.prose, fields: [] };
  const excerpt = sectionText(note, "at a glance", selected.prose) ?? selected.prose[0]?.text ?? "";

  return { fields: selected.fields, excerpt: shortenText(excerpt, 220) };
}

export function summarizeLinkedNote(source: EmbedSource, title: string): LinkedNoteSummary {
  const noteType = notePropertiesFromSnapshot({ markdownLf: source.markdown }).type;

  return { kind: "note", title, noteType, ...summaryText(noteType, noteProse(source)) };
}
