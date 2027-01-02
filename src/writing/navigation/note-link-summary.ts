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

  function sectionText(heading: string, paragraphs: readonly NoteParagraph[]) {
    const section = namedSection(projection, textAt, heading);

    if (!section) return undefined;

    return paragraphs.find(({ from }) => from >= section.fromUtf16 && from < section.toUtf16)?.text;
  }

  function readAloudText(name: string) {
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

  return { prose, sectionText, readAloudText };
}

function summaryText(
  noteType: NoteType,
  { prose, sectionText, readAloudText }: ReturnType<typeof noteProse>,
): Pick<LinkedNoteSummary, "fields" | "excerpt"> {
  if (noteType === "room") {
    const name = firstImpression.toLowerCase();
    const impression = readAloudText(name) ?? sectionText(name, prose);

    if (impression) {
      return {
        fields: [{ label: firstImpression, text: shortenText(impression, 220) }],
        excerpt: "",
      };
    }
  }

  const selected = noteType === "npc" ? npcSummary(prose) : { prose, fields: [] };
  const excerpt = sectionText("at a glance", selected.prose) ?? selected.prose[0]?.text ?? "";

  return { fields: selected.fields, excerpt: shortenText(excerpt, 220) };
}

export function summarizeLinkedNote(source: EmbedSource, title: string): LinkedNoteSummary {
  const noteType = notePropertiesFromSnapshot({ markdownLf: source.markdown }).type;

  return { kind: "note", title, noteType, ...summaryText(noteType, noteProse(source)) };
}
