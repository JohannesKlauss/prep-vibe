import { Result } from "@praha/byethrow";
import type { Option } from "byenull";
import * as v from "valibot";
import type {
  DeleteNoteRequest,
  DeleteReceipt,
  DeleteRestoreError,
  RestoreNoteRequest,
  RestoreReceipt,
} from "../campaign/deletion/note-deletion-contract";
import type { CampaignPdfStore, PdfEntry } from "./campaign-pdf-store";
import type { NoteImageStore } from "./note-image-store";
import type { NoteProperties, NoteType } from "../campaign/notes/note-properties";

export {
  imageAssetName,
  type ImageAssetName,
  type ImageImportError,
  type ImageReadError,
  type NoteImageRef,
  type NoteImageStore,
} from "./note-image-store";

export const notePath = v.pipe(
  v.string(),
  v.check((path) => {
    const parts = path.split("/");
    const filename = parts.at(-1) ?? "";

    return (
      !path.includes("\\") &&
      !/[\p{Cc}\uD800-\uDFFF]/u.test(path) &&
      parts.every((part) => part !== "" && part !== "." && part !== "..") &&
      filename.length > 3 &&
      filename.toLowerCase().endsWith(".md")
    );
  }),
  v.brand("NotePath"),
);

export const workspaceHandle = v.pipe(v.string(), v.uuid(), v.brand("WorkspaceHandle"));
const sha256 = v.pipe(v.string(), v.regex(/^[\da-f]{64}$/));
export const campaignKey = v.pipe(sha256, v.brand("CampaignKey"));
export const revision = v.pipe(sha256, v.brand("Revision"));
export const operationId = v.pipe(v.string(), v.uuid());

export type CreateDirectories = Readonly<Record<NoteType, string>>;

export const defaultCreateDirectories = {
  general: "Notes",
  session: "Sessions",
  npc: "NPCs",
  pc: "PCs",
  room: "Rooms",
  location: "Locations",
  item: "Items",
  faction: "Factions",
} as const satisfies CreateDirectories;

export const noteTitle = v.pipe(
  v.string(),
  v.check(
    (title) =>
      title === title.trim() &&
      title.length > 0 &&
      !title.startsWith(".") &&
      !/[\\/\p{Cc}\uD800-\uDFFF]/u.test(title),
  ),
  v.brand("NoteTitle"),
);

export const markdownDestination = v.pipe(
  v.string(),
  v.regex(/^(?!\/)(?!.*\/\/)(?:\.\.\/)*(?:[\w.~/-]|%[\da-fA-F]{2})+\.[mM][dD]$/),
  v.brand("MarkdownDestination"),
);

export const lineEnding = v.picklist(["lf", "crlf", "cr"]);

export type MarkdownDestination = v.InferOutput<typeof markdownDestination>;

export type NotePath = v.InferOutput<typeof notePath>;

export type WorkspaceHandle = v.InferOutput<typeof workspaceHandle>;

export type CampaignKey = v.InferOutput<typeof campaignKey>;

export type Revision = v.InferOutput<typeof revision>;

export type LineEnding = v.InferOutput<typeof lineEnding>;

export type NoteEntry = { path: NotePath; title: string };

export type TypedNoteEntry = NoteEntry & { properties: NoteProperties };

export type Campaign = {
  workspace: WorkspaceHandle;
  key?: CampaignKey;
  notes: readonly TypedNoteEntry[];
  pdfs: readonly PdfEntry[];
  createDirectories: CreateDirectories;
  deletionRecovery?: readonly NotePath[];
  deletionRecoveryWarning?: string;
};

export type Snapshot = {
  path: NotePath;
  revision: Revision;
  markdownLf: string;
  lineEndings: readonly LineEnding[];
  /** The native file marker stored separately from the authored Markdown. */
  hasBom?: boolean;
};

export type DraftOpen = { kind: "ready"; snapshot: Snapshot };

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

export type SaveReceipt = { revision: Revision; recoveryWarning?: string };

export type NoteTitle = v.InferOutput<typeof noteTitle>;

export type NoteTarget = {
  target: NotePath;
  title: NoteTitle;
};

export type CreatePlan = NoteTarget & {
  destination: MarkdownDestination;
  linkEdit: RangeEdit;
};

export type NoteStarter = { noteType: NoteType; initialMarkdownLf: string };

export type TypedNotePlan = NoteTarget & NoteStarter;

export type TypedCreatePlan = CreatePlan & TypedNotePlan;

export type TypedCreateRequest = {
  operationId: string;
  draft: DraftChanges;
  plan: TypedCreatePlan;
};

export type NewNoteRequest = TypedNotePlan & { workspace: WorkspaceHandle; operationId: string };

export type CreateReceipt = { path: NotePath; revision: Revision };

export type RecoveryError =
  | { kind: "invalid-request" | "recovery-needed" | "write-failed"; message: string }
  | { kind: "conflict"; path: NotePath; message: string };

export type WorkspaceError =
  | RecoveryError
  | { kind: "path-taken"; path: NotePath }
  | { kind: "folder-unavailable" | "note-unavailable"; message: string };

export type NoteMove = { from: NotePath; to: NotePath };

export type ReferenceRewrite = { source: NotePath; base: Revision; edit: EditStep };

export type RenameOperationId = string;

export type RenameRequest = {
  workspace: WorkspaceHandle;
  operationId: RenameOperationId;
  move: NoteMove;
  base: Revision;
  rewrites: readonly ReferenceRewrite[];
};

export type RenameReceipt = {
  operationId: RenameOperationId;
  move: NoteMove;
  revision: Revision;
  rewritten: readonly { source: NotePath; snapshot: Snapshot }[];
};

export type RenameError =
  | { kind: "rejected"; cause: WorkspaceError }
  | { kind: "resume-required"; operationId: RenameOperationId; message: string };

export type SaveOutcome = Result.Result<SaveReceipt, WorkspaceError>;

export type NoteGroup = { label: string; notes: readonly NoteEntry[] };

export type OpenOutcome = Result.Result<Option.Option<Campaign>, WorkspaceError>;

export interface CampaignWorkspace extends NoteImageStore, CampaignPdfStore {
  openLast(): Promise<OpenOutcome>;
  chooseAndOpen(recent?: CampaignKey): Promise<OpenOutcome>;
  saveDraft(input: DraftChanges): Result.ResultAsync<SaveReceipt, WorkspaceError>;
  deletionCatalog(
    workspace: WorkspaceHandle,
    path: NotePath,
  ): Result.ResultAsync<readonly NotePath[], DeleteRestoreError>;
  deleteNote(input: DeleteNoteRequest): Result.ResultAsync<DeleteReceipt, DeleteRestoreError>;
  restoreNote(input: RestoreNoteRequest): Result.ResultAsync<RestoreReceipt, DeleteRestoreError>;
  listReferenceSources(
    workspace: WorkspaceHandle,
  ): Result.ResultAsync<readonly NotePath[], WorkspaceError>;
  renameNote(input: RenameRequest): Result.ResultAsync<RenameReceipt, RenameError>;
  createNote(input: NewNoteRequest): Result.ResultAsync<Snapshot, WorkspaceError>;
  createAndLink(input: TypedCreateRequest): Result.ResultAsync<CreateReceipt, WorkspaceError>;
  recoverDraft(input: DraftChanges): Result.ResultAsync<void, RecoveryError>;
  openDraft(
    workspace: WorkspaceHandle,
    path: NotePath,
  ): Result.ResultAsync<DraftOpen, WorkspaceError>;
  readNote(
    workspace: WorkspaceHandle,
    path: NotePath,
  ): Result.ResultAsync<Snapshot, WorkspaceError>;
}

export function noteTitleFromPath(path: NotePath) {
  return path.slice(path.lastIndexOf("/") + 1, -3);
}

export function restoreLastCampaign(workspace: CampaignWorkspace): Promise<OpenOutcome> {
  return workspace.openLast();
}

export function chooseCampaign(
  workspace: CampaignWorkspace,
  recent?: CampaignKey,
): Promise<OpenOutcome> {
  return workspace.chooseAndOpen(recent);
}

export function selectNote(
  workspace: CampaignWorkspace,
  campaign: Campaign,
  path: NotePath,
): Result.ResultAsync<DraftOpen, WorkspaceError> {
  if (!campaign.notes.some((note) => note.path === path)) {
    return Promise.resolve(
      Result.fail({
        kind: "note-unavailable",
        message: "That note is no longer in this campaign.",
      }),
    );
  }

  return workspace.openDraft(campaign.workspace, path);
}

const collator = new Intl.Collator("en", { numeric: true });

export function compareNotes(left: NoteEntry, right: NoteEntry) {
  return collator.compare(left.title, right.title) || collator.compare(left.path, right.path);
}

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
      notes: entries.sort(compareNotes),
    }));
}
