import { Result } from "@praha/byethrow";
import type {
  Campaign,
  NoteEntry,
  NotePath,
  NoteTitle,
  TypedNotePlan,
} from "../../workspace/campaign-workspace";
import { hasNoteTitle, planNoteIn, parseNoteTitle, type ActiveQuery } from "./note-creation";
import { starterSummary } from "./note-starter";
import { noteType, noteTypeLabel, type NoteType } from "../notes/note-properties";

export function invalidTitlePrompt(title: string): string {
  return title.trim()
    ? "Use a visible note title without slashes or control characters."
    : "Type a note title";
}

export type NoteTypeOption = {
  type: NoteType;
  label: string;
  summary: string;
} & (
  | { plan: TypedNotePlan; collision?: never }
  | { plan?: never; collision: string }
  | { plan?: never; collision?: never }
);

export type TypePickerPresentation =
  | { kind: "message"; label: string }
  | {
      kind: "match";
      label: string;
      query: ActiveQuery;
      notes: readonly NoteEntry[];
      selected: number;
      canCreate: boolean;
    }
  | {
      kind: "choices";
      query: ActiveQuery;
      title: string;
      selected: NoteTypeOption;
      options: readonly NoteTypeOption[];
    };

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
  title: NoteTitle | undefined,
  sourcePath?: NotePath,
): NoteTypeOption[] {
  const planNote = planNoteIn(campaign, sourcePath);

  return noteType.options.map((type) => {
    const label = noteTypeLabel(type) ?? "General note";
    const summary = starterSummary(type);

    if (!title) return { type, label, summary };

    const planned = planNote(title, type);

    if (Result.isSuccess(planned)) return { type, label, summary, plan: planned.value };

    const collision = planned.error.message;

    return { type, label, summary: collision, collision };
  });
}

function noteMatchFields(note: NoteEntry) {
  const filename = note.path.split("/").at(-1)?.replace(/\.md$/i, "") ?? "";

  return [note.title, filename].map((value) => value.normalize().toLowerCase());
}

function matchingNotes(key: string, notes: readonly NoteEntry[]) {
  return notes
    .filter((note) => noteMatchFields(note).some((value) => value.includes(key)))
    .sort(
      (a, b) => Number(noteMatchFields(b).includes(key)) - Number(noteMatchFields(a).includes(key)),
    );
}

export function pickerAnnouncement(current: TypePickerPresentation | undefined): string {
  if (current?.kind === "choices") return `${current.selected.label}. ${current.selected.summary}`;

  if (current?.kind === "match") {
    return current.selected === current.notes.length
      ? `${current.label}. Press Enter to choose a note type.`
      : `${current.label}. ${current.notes[current.selected].path}. Press Enter to link.`;
  }

  return current?.label ?? "";
}

export function presentNoteTypes(
  campaign: Campaign,
  path: NotePath,
  query: ActiveQuery,
  selection: { type: NoteType; match: number },
): TypePickerPresentation {
  const { title } = query;
  const key = title.trim().normalize().toLowerCase();

  const proposedTitle = parseNoteTitle(title);

  const matches = key && selection.match !== -1 ? matchingNotes(key, campaign.notes) : [];

  if (matches.length) {
    const canCreate =
      Result.isSuccess(proposedTitle) && !hasNoteTitle(campaign.notes, proposedTitle.value);

    const selected = Math.min(selection.match, matches.length - (canCreate ? 0 : 1));

    return {
      kind: "match",
      label:
        selected === matches.length
          ? `Create ${title.trim()}`
          : `Link to ${matches[selected].title}`,
      query,
      notes: matches,
      selected,
      canCreate,
    };
  }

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
