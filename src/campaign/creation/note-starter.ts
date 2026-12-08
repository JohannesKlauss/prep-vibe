import type { NoteStarter, NoteTitle } from "../../workspace/campaign-workspace";
import type { NoteType } from "../notes/note-properties";
import { pfmMarker } from "../../authoring/pfm/note-protection";
import { escapePfmText } from "../../authoring/pfm/pfm-serialization";

type StarterSection = { heading: string; fields?: readonly string[] };

const starters: Readonly<Record<NoteType, readonly StarterSection[]>> = {
  general: [],
  session: [{ heading: "Recap" }, { heading: "Scenes" }, { heading: "Open threads" }],
  npc: [{ heading: "At a glance", fields: ["Role", "Wants"] }, { heading: "Notes" }],
  room: [{ heading: "First impression" }, { heading: "Features" }, { heading: "Complications" }],
  location: [{ heading: "First impression" }, { heading: "Places" }, { heading: "Connections" }],
  item: [{ heading: "Description" }, { heading: "Use" }],
  faction: [{ heading: "Agenda" }, { heading: "Resources" }, { heading: "Relationships" }],
};

export function starterSummary(type: NoteType): string {
  return starters[type].map(({ heading }) => heading).join(", ") || "Title, blank paragraph";
}

function starterBody(type: NoteType): string {
  return starters[type]
    .map(({ heading, fields = [] }) =>
      [`## ${heading}`, ...fields.map((field) => `**${field}:**`)].join("\n\n"),
    )
    .join("\n\n");
}

export function noteStarter(type: NoteType, title: NoteTitle): NoteStarter {
  const heading = escapePfmText(title).replaceAll("#", "\\#");
  const markdown = `${pfmMarker}\n\n# ${heading}\n\n`;

  const initialMarkdownLf =
    type === "general" ? markdown : `---\ntype: ${type}\n---\n${markdown}${starterBody(type)}\n\n`;

  return { noteType: type, initialMarkdownLf };
}
