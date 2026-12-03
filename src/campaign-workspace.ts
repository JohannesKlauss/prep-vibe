import { Result } from "@praha/byethrow";
import type { Option } from "byenull";
import * as v from "valibot";

export const notePath = v.pipe(
  v.string(),
  v.check((path) => {
    const parts = path.split("/");
    const filename = parts.at(-1) ?? "";

    return (
      !path.includes("\\") &&
      !/\p{Cc}/u.test(path) &&
      parts.every((part) => part !== "" && part !== "." && part !== "..") &&
      filename.length > 3 &&
      filename.toLowerCase().endsWith(".md")
    );
  }),
  v.brand("NotePath"),
);

export const workspaceHandle = v.pipe(v.string(), v.uuid(), v.brand("WorkspaceHandle"));
export const revision = v.pipe(v.string(), v.regex(/^[\da-f]{64}$/), v.brand("Revision"));
export const lineEnding = v.picklist(["lf", "crlf", "cr"]);

export type NotePath = v.InferOutput<typeof notePath>;

export type WorkspaceHandle = v.InferOutput<typeof workspaceHandle>;

export type Revision = v.InferOutput<typeof revision>;

export type LineEnding = v.InferOutput<typeof lineEnding>;

export type NoteEntry = { path: NotePath; title: string };

export type Campaign = { workspace: WorkspaceHandle; notes: readonly NoteEntry[] };

export type Snapshot = {
  path: NotePath;
  revision: Revision;
  markdownLf: string;
  lineEndings: readonly LineEnding[];
};

export type RangeEdit = {
  fromUtf16: number;
  toUtf16: number;
  insertLf: string;
  lineEndings: readonly LineEnding[];
};

export type EditStep = { changes: readonly RangeEdit[] };

export type DraftChanges = {
  workspace: WorkspaceHandle;
  path: NotePath;
  base: Revision;
  steps: readonly EditStep[];
};

export type SaveReceipt = { revision: Revision };

export type WorkspaceError = {
  kind:
    | "folder-unavailable"
    | "note-unavailable"
    | "invalid-request"
    | "recovery-needed"
    | "revision-mismatch"
    | "write-failed";
  message: string;
};

export type NoteGroup = { label: string; notes: readonly NoteEntry[] };

export type OpenOutcome = Result.Result<Option.Option<Campaign>, WorkspaceError>;

export interface CampaignWorkspace {
  openLast(): Promise<OpenOutcome>;
  chooseAndOpen(): Promise<OpenOutcome>;
  saveDraft(input: DraftChanges): Promise<Result.Result<SaveReceipt, WorkspaceError>>;
  readNote(
    workspace: WorkspaceHandle,
    path: NotePath,
  ): Promise<Result.Result<Snapshot, WorkspaceError>>;
}

export function restoreLastCampaign(workspace: CampaignWorkspace): Promise<OpenOutcome> {
  return workspace.openLast();
}

export function chooseCampaign(workspace: CampaignWorkspace): Promise<OpenOutcome> {
  return workspace.chooseAndOpen();
}

export function selectNote(
  workspace: CampaignWorkspace,
  campaign: Campaign,
  path: NotePath,
): Promise<Result.Result<Snapshot, WorkspaceError>> {
  if (!campaign.notes.some((note) => note.path === path)) {
    return Promise.resolve(
      Result.fail({
        kind: "note-unavailable",
        message: "That note is no longer in this campaign.",
      }),
    );
  }

  return workspace.readNote(campaign.workspace, path);
}

const collator = new Intl.Collator("en", { numeric: true });

export function groupNotes(notes: readonly NoteEntry[]): readonly NoteGroup[] {
  const folders = new Map<string, NoteEntry[]>();

  for (const note of notes) {
    const folder = note.path.slice(0, Math.max(0, note.path.lastIndexOf("/")));
    const group = folders.get(folder);

    if (group) {
      group.push(note);
    } else {
      folders.set(folder, [note]);
    }
  }

  return [...folders.entries()]
    .sort(([left], [right]) => collator.compare(left, right))
    .map(([folder, entries]) => ({
      label: folder || "Campaign",
      notes: entries.sort(
        (left, right) =>
          collator.compare(left.title, right.title) || collator.compare(left.path, right.path),
      ),
    }));
}
