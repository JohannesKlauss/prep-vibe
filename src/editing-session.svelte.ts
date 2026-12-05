import { flushSync, tick } from "svelte";
import { Result } from "@praha/byethrow";
import type { CampaignWorkspace, NotePath, Snapshot, WorkspaceHandle } from "./campaign-workspace";
import type { AcceptedResolution } from "./draft-recovery";
import { NoteDraft, type DraftStatus } from "./draft";
import { detectNoteFormat, prepareNote, type NoteFormat } from "./note-import";

export type EditingSession = {
  snapshot: Snapshot;
  draft: NoteDraft;
  importNotices: readonly string[];
};

type EditingSessionHost = {
  readonly workspace: CampaignWorkspace;
  readonly handle?: WorkspaceHandle;
  onSaveStatus: (status: DraftStatus) => void;
  clearPreview(): void;
  focusNoteOrFormat(): void;
  onMountSession(): void;
  onRestoreSession(warning: string): void;
  removeNote(path: NotePath): void;
};

export function editingSession(host: EditingSessionHost) {
  let session = $state.raw<EditingSession>();
  let formatChoice = $state<Snapshot>();
  let importError = $state("");

  function clearFormatChoice() {
    formatChoice = undefined;
    importError = "";
  }

  function prepareSession(
    handle: WorkspaceHandle,
    opened: Snapshot,
    format: NoteFormat,
  ): Result.Result<EditingSession, { message: string }> {
    const prepared = prepareNote(opened, format);

    if (Result.isFailure(prepared)) return Result.fail({ message: prepared.error });

    const { snapshot, preparation, notices } = prepared.value;

    const draft = new NoteDraft(
      host.workspace,
      handle,
      opened.path,
      opened.revision,
      (status) => host.onSaveStatus(status),
      preparation,
    );

    return Result.succeed({ snapshot, draft, importNotices: notices });
  }

  function mount(opened: Snapshot, format: NoteFormat) {
    const handle = host.handle;

    if (!handle) return false;

    const next = prepareSession(handle, opened, format);

    if (Result.isFailure(next)) {
      importError = next.error.message;

      return false;
    }

    session = next.value;
    host.onMountSession();
    clearFormatChoice();

    return true;
  }

  function open(opened: Snapshot, replaceSession = false) {
    if (detectNoteFormat(opened.markdownLf) === "marked-pfm") {
      mount(opened, "pfm");

      return;
    }

    if (replaceSession) clearActiveSession();

    formatChoice = opened;
    importError = "";
  }

  async function openLinked(opened: Snapshot) {
    session = undefined;
    open(opened);
    await tick();
    host.focusNoteOrFormat();
  }

  function chooseFormat(format: NoteFormat) {
    return formatChoice ? mount(formatChoice, format) : false;
  }

  function clearActiveSession() {
    session = undefined;
    host.clearPreview();
  }

  function restoreParkedSession(next: EditingSession, warning: string) {
    flushSync(() => {
      session = next;
      host.onRestoreSession(warning);
    });
  }

  function applyConflictResolution(resolution: AcceptedResolution) {
    switch (resolution.kind) {
      case "deleted":
        host.removeNote(resolution.path);

        if (session?.snapshot.path === resolution.path) clearActiveSession();
        break;
      case "kept-live":
        host.clearPreview();
        break;
      case "open":
        open(resolution.snapshot, true);
        break;
    }
  }

  return {
    get session() {
      return session;
    },
    get formatChoice() {
      return formatChoice;
    },
    get importError() {
      return importError;
    },
    clearFormatChoice,
    applyConflictResolution,
    restoreParkedSession,
    unmountEditor() {
      session = undefined;
    },
    hideFormatChoice() {
      formatChoice = undefined;
    },
    open,
    openLinked,
    chooseFormat,
  };
}
