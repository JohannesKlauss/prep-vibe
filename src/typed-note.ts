import { Result } from "@praha/byethrow";
import type { Campaign, CreateDirectories, Snapshot, TypedCreatePlan } from "./campaign-workspace";
import {
  generalNoteMarkdown,
  planGeneralNote,
  type ActiveQuery,
  type PlanError,
} from "./general-note";
import type { NoteType } from "./note-properties";

type StarterSection = { heading: string; fields?: readonly string[] };

export type TypeOption = { type: NoteType; label: string; summary: string; available: boolean };

export type TypePickerPresentation =
  | { kind: "message"; label: string }
  | { kind: "choices"; title: string; selected: NoteType; options: readonly TypeOption[] };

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

function renderStarter(type: NoteType, title: TypedCreatePlan["title"]): string {
  const markdown = generalNoteMarkdown(title);

  if (type === "general") {
    return markdown;
  }

  const body = starters[type]
    .map(({ heading, fields = [] }) =>
      [`## ${heading}`, ...fields.map((field) => `**${field}:**`)].join("\n\n"),
    )
    .join("\n\n");

  return `---\ntype: ${type}\n---\n${markdown}${body}\n\n`;
}

export function planTypedNote(
  source: Pick<Snapshot, "path" | "markdownLf">,
  query: ActiveQuery,
  type: NoteType,
  catalog: Campaign,
  directories: CreateDirectories,
): Result.Result<TypedCreatePlan, PlanError> {
  const plan = planGeneralNote(source, query, catalog.notes, directories[type]);

  if (Result.isFailure(plan)) {
    return plan;
  }

  return Result.succeed({
    ...plan.value,
    noteType: type,
    initialMarkdownLf: renderStarter(type, plan.value.title),
  });
}
