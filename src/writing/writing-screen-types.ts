import type { EmbedSource } from "../authoring/embeds/embed-content";
import type { NoteContext } from "../authoring/pfm/pfm";
import type { RankedExcerpt } from "../campaign/search/note-search";
import type { EditorGoState } from "./editor/note-editor";
import { NoteDraft, type DraftStatus } from "../drafts/draft";
import { type NoteFormat } from "../authoring/import/note-import";
import { type OpenMode, type TabLayout } from "./note-tabs/tab-transitions";
import type { AppUpdate } from "../updates/tauri-update";
import {
  type CampaignWorkspace,
  type DraftChanges,
  type Snapshot,
} from "../workspace/campaign-workspace";

import { type WritingMenuSubscriptions } from "./writing-menu";
import type { mountNoteEditor } from "./editor/note-editor";

export type NoteIntent = {
  mode: OpenMode;
  preserveGoReturn?: boolean;
  preferredFormat?: NoteFormat;
  excerpt?: RankedExcerpt;
};

export type NoteOpening = NoteIntent & {
  snapshot: Snapshot;
  warning?: string;
  preserveRailFocus?: boolean;
  focusOnOpen?: boolean;
};

export type SessionPresentation = {
  reading: ReturnType<Editor["readDocument"]>;
  status: DraftStatus;
  recoveryWarning: string;
};

export type EditingSession = {
  snapshot: Snapshot;
  format: NoteFormat;
  draft: NoteDraft;
  preparedForImport: boolean;
  importNotices: readonly string[];
  view: SessionPresentation;
};

export type WritingScreenProps = WritingMenuSubscriptions & {
  workspace: CampaignWorkspace;
  nativeTitleBar?: boolean;
  initialTabLayout?: TabLayout;
  appUpdate?: AppUpdate;
  requestExit?: (discard?: readonly Pick<DraftChanges, "workspace" | "path">[]) => Promise<void>;
};

export type Editor = Pick<
  ReturnType<typeof mountNoteEditor>,
  | "scrollToPassage"
  | "focusReturnPoint"
  | "insertTypedText"
  | "hasFocus"
  | "focus"
  | "runMenuAction"
  | "runHistory"
  | "nextWritingUndo"
  | "isolateWritingGroup"
  | "applyCommittedRewrite"
  | "toggleTask"
  | "isComposing"
  | "isCreating"
  | "anchorEmbedTarget"
  | "changeRoomParent"
> & {
  readDraftSource(): ReturnType<ReturnType<typeof mountNoteEditor>["readDraftSource"]> | undefined;
  readEmbedSource(context: NoteContext): EmbedSource | undefined;
  goState(): EditorGoState | undefined;
  readDocument(): ReturnType<ReturnType<typeof mountNoteEditor>["readDocument"]> | undefined;
  headlineObserver(): ReturnType<typeof mountNoteEditor>["watchHeadlines"] | undefined;
  captureReturnPoint():
    | ReturnType<ReturnType<typeof mountNoteEditor>["captureReturnPoint"]>
    | undefined;
  restoreReturnPoint(
    point: Parameters<ReturnType<typeof mountNoteEditor>["restoreReturnPoint"]>[0],
  ): ReturnType<ReturnType<typeof mountNoteEditor>["restoreReturnPoint"]> | undefined;
};
