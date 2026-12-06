import { Result } from "@praha/byethrow";
import type {
  Campaign,
  NoteEntry,
  NotePath,
  NoteTarget,
  Snapshot,
  TypedCreatePlan,
  TypedNotePlan,
} from "./campaign-workspace";
import {
  generalNoteMarkdown,
  invalidTitlePrompt,
  occupiedNotePaths,
  planNoteLink,
  targetForTitle,
  titleFromQuery,
  type ActiveQuery,
  type PlanError,
} from "./general-note";
import { noteType, noteTypeLabel, type NoteType } from "./note-properties";

type StarterSection = { heading: string; fields?: readonly string[] };

export type NoteTypeOption = {
  type: NoteType;
  label: string;
  summary: string;
  collision?: string;
  plan?: TypedNotePlan;
};

export type TypePickerPresentation =
  | { kind: "message"; label: string }
  | {
      kind: "match";
      label: string;
      query: ActiveQuery;
      notes: readonly NoteEntry[];
      selected: number;
    }
  | {
      kind: "choices";
      query: ActiveQuery;
      title: string;
      selected: NoteTypeOption;
      options: readonly NoteTypeOption[];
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

function starterSummary(markdown: string): string {
  const headings = Array.from(markdown.matchAll(/^## (.+)$/gm), ([, heading]) => heading);

  return headings.join(", ") || "Title, blank paragraph";
}

export function stepNoteType(type: NoteType, direction: -1 | 1): NoteType {
  const { options } = noteType;
  const index = options.indexOf(type);

  return options[(index + direction + options.length) % options.length];
}

export function noteTypeOptionId(listId: string, type: NoteType): string {
  return `${listId}-${type}`;
}

export function noteTypeOptions(
  campaign: Campaign,
  title: NoteTarget["title"] | undefined,
  sourcePath?: NotePath,
): NoteTypeOption[] {
  const paths = occupiedNotePaths(campaign.notes, sourcePath);

  return noteType.options.map((type) => {
    const label = noteTypeLabel(type) ?? "General note";
    const target = title && targetForTitle(title, campaign.createDirectories[type]);

    if (target && paths.has(target.normalize())) {
      const collision = `“${target}” already exists`;

      return { type, label, summary: collision, collision };
    }

    const plan = title && target ? withStarter({ target, title }, type) : undefined;
    const summary = starterSummary(plan?.initialMarkdownLf ?? starterBody(type));

    return { type, label, summary, plan };
  });
}

function matchingNoteTitle(title: string, notes: readonly NoteEntry[]): NoteEntry | undefined {
  const key = title.normalize().toLowerCase();

  return notes.find((note) => note.title.normalize().toLowerCase() === key);
}

export function presentNoteTypes(
  campaign: Campaign,
  path: NotePath,
  query: ActiveQuery,
  selection: { type: NoteType; match: number },
): TypePickerPresentation {
  const { title } = query;
  const key = title.trim().normalize().toLowerCase();

  const matches = key
    ? campaign.notes.filter((note) => {
        const filename = note.path.split("/").at(-1)?.replace(/\.md$/i, "") ?? "";

        return [note.title, filename].some((value) => value.normalize().toLowerCase() === key);
      })
    : [];

  if (matches.length) {
    const selected = Math.min(selection.match, matches.length - 1);

    return {
      kind: "match",
      label: `Link to ${matches[selected].title}`,
      query,
      notes: matches,
      selected,
    };
  }

  const proposedTitle = titleFromQuery(title);

  if (Result.isFailure(proposedTitle)) {
    return { kind: "message", label: invalidTitlePrompt(title) };
  }

  const name = proposedTitle.value;
  const options = noteTypeOptions(campaign, name, path);

  return {
    kind: "choices",
    query,
    title: name,
    selected: options[noteType.options.indexOf(selection.type)],
    options,
  };
}

function starterBody(type: NoteType): string {
  return starters[type]
    .map(({ heading, fields = [] }) =>
      [`## ${heading}`, ...fields.map((field) => `**${field}:**`)].join("\n\n"),
    )
    .join("\n\n");
}

function renderStarter(type: NoteType, title: NoteTarget["title"]): string {
  const markdown = generalNoteMarkdown(title);

  return type === "general"
    ? markdown
    : `---\ntype: ${type}\n---\n${markdown}${starterBody(type)}\n\n`;
}

function withStarter<T extends NoteTarget>(plan: T, type: NoteType): T & TypedNotePlan {
  return { ...plan, noteType: type, initialMarkdownLf: renderStarter(type, plan.title) };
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

  return Result.succeed(withStarter(plan.value, type));
}
