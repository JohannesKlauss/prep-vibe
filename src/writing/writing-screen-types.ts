import type { EmbedSource } from "../authoring/embeds/embed-content";
import type { NoteContext } from "../authoring/pfm/pfm";
import type { RankedExcerpt } from "../campaign/search/note-search";
import type { EditorGoState } from "./editor/note-editor";
import { NoteDraft, type DraftStatus } from "../drafts/draft";
import { type OpenMode, type TabLayout } from "./note-tabs/tab-transitions";
import type { AppUpdate } from "../updates/tauri-update";
import {
  type CampaignWorkspace,
  type DraftChanges,
  type Snapshot,
} from "../workspace/campaign-workspace";

import { type WritingMenuSubscriptions } from "./writing-menu";
import type { mountNoteEditor } from "./editor/note-editor";
import type { SourceTarget } from "../authoring/note-links/source-target";

export type NoteIntent = {
  mode: OpenMode;
  preserveGoReturn?: boolean;
  excerpt?: RankedExcerpt;
  source?: { target: SourceTarget; requestId: number };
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
  settlementFailed?: boolean;
  sourceNotice?: string;
};

export type EditingSession = {
  snapshot: Snapshot;
  draft: NoteDraft;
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
  | "focusSourceTarget"
  | "runMenuAction"
  | "runHistory"
  | "nextWritingUndo"
  | "isolateWritingGroup"
  | "applyCommittedRewrite"
  | "toggleTask"
  | "isComposing"
  | "isCreating"
  | "anchorEmbedTarget"
  | "changeNoteParent"
> & {
  findInNote(): ReturnType<typeof mountNoteEditor>["find"] | undefined;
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
