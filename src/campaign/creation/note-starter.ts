import type { NoteStarter } from "../../workspace/campaign-workspace";
import type { NoteType } from "../notes/note-properties";
import { pfmMarker } from "../../authoring/pfm/note-protection";

type StarterSection = { label: string; source: string };

function heading(label: string, fields: readonly string[] = []): StarterSection {
  const source = [`## ${label}`, ...fields.map((field) => `**${field}:**`)].join("\n\n");

  return { label, source };
}

function readAloud(label: string): StarterSection {
  return { label, source: `:::ReadAloud[${label}]\n\n:::` };
}

const firstImpression = readAloud("First impression");

const starters: Readonly<Record<NoteType, readonly StarterSection[]>> = {
  general: [],
  session: [heading("Recap"), heading("Scenes"), heading("Open threads")],
  npc: [heading("At a glance", ["Role", "Wants"]), heading("Notes")],
  pc: [
    heading("At a Glance"),
    heading("Background"),
    { label: "Actions", source: "## Actions\n\n- [ ] What did they do?" },
  ],
  room: [firstImpression, heading("Features"), heading("Complications")],
  location: [firstImpression, heading("Places"), heading("Connections")],
  item: [heading("Description"), heading("Use")],
  faction: [heading("Agenda"), heading("Resources"), heading("Relationships")],
};

export function starterSummary(type: NoteType): string {
  return starters[type].map(({ label }) => label).join(", ") || "Blank paragraph";
}

function starterBody(type: NoteType): string {
  return starters[type].map(({ source }) => source).join("\n\n");
}

export function noteStarter(type: NoteType): NoteStarter {
  const markdown = `${pfmMarker}\n\n`;

  const initialMarkdownLf =
    type === "general" ? markdown : `---\ntype: ${type}\n---\n${markdown}${starterBody(type)}\n\n`;

  return { noteType: type, initialMarkdownLf };
}
