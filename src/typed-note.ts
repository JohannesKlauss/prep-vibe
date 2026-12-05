import { Result } from "@praha/byethrow";
import type {
  Campaign,
  NoteEntry,
  NotePath,
  Snapshot,
  TypedCreatePlan,
} from "./campaign-workspace";
import {
  generalNoteMarkdown,
  invalidTitlePrompt,
  planNoteLink,
  targetForTitle,
  titleFromQuery,
  type ActiveQuery,
  type PlanError,
} from "./general-note";
import { noteType, noteTypeLabel, type NoteType } from "./note-properties";

type StarterSection = { heading: string; fields?: readonly string[] };

type TypeOption = { type: NoteType; label: string; summary: string; available: boolean };

export type TypePickerPresentation =
  | { kind: "message" | "match"; label: string }
  | {
      kind: "choices";
      query: ActiveQuery;
      title: string;
      selected: TypeOption;
      options: readonly TypeOption[];
    };

const starters: Readonly<Record<NoteType, readonly StarterSection[]>> = {
  general: [],
  session: [{ heading: "Recap" }, { heading: "Scenes" }, { heading: "Open threads" }],
  npc: [{ heading: "At a glance", fields: ["Role", "Wants"] }, { heading: "Notes" }],
  room: [{ heading: "First impression" }, { heading: "Features" }, { heading: "Complications" }],
  location: [{ heading: "First impression" }, { heading: "Places" }, { heading: "Connections" }],
  item: [{ heading: "Description" }, { heading: "Use" }],
  faction: [{ heading: "Agenda" }, { heading: "Resources" }, { heading: "Relationships" }],
};

function starterSummary(type: NoteType): string {
  return starters[type].map(({ heading }) => heading).join(", ") || "Title, blank paragraph";
}

function matchingNoteTitle(title: string, notes: readonly NoteEntry[]): NoteEntry | undefined {
  const key = title.normalize().toLowerCase();

  return notes.find((note) => note.title.normalize().toLowerCase() === key);
}

export function presentNoteTypes(
  campaign: Campaign,
  path: NotePath,
  query: ActiveQuery,
  type: NoteType,
): TypePickerPresentation {
  const { title } = query;
  const proposedTitle = titleFromQuery(title);

  if (Result.isFailure(proposedTitle)) {
    return { kind: "message", label: invalidTitlePrompt(title) };
  }

  const name = proposedTitle.value;
  const match = matchingNoteTitle(name, campaign.notes);

  if (match) {
    return {
      kind: "match",
      label: `“${match.path}” already exists. Edit the title to create a note.`,
    };
  }

  const paths = new Set(campaign.notes.map((note) => note.path.normalize()));
  paths.add(path.normalize());

  const options = noteType.options.map((type): TypeOption => {
    const target = targetForTitle(name, campaign.createDirectories[type]);
    const available = !paths.has(target.normalize());

    return {
      type,
      label: noteTypeLabel(type) ?? "General note",
      summary: available ? starterSummary(type) : `“${target}” already exists`,
      available,
    };
  });

  return {
    kind: "choices",
    query,
    title: name,
    selected: options[noteType.options.indexOf(type)],
    options,
  };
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
): Result.Result<TypedCreatePlan, PlanError> {
  const plan = planNoteLink(source, query, catalog.notes, catalog.createDirectories[type]);

  if (Result.isFailure(plan)) {
    return plan;
  }

  if (matchingNoteTitle(plan.value.title, catalog.notes)) {
    return Result.fail("path-taken");
  }

  return Result.succeed({
    ...plan.value,
    noteType: type,
    initialMarkdownLf: renderStarter(type, plan.value.title),
  });
}
