import { Result } from "@praha/byethrow";
import type {
  Campaign,
  CampaignWorkspace,
  NotePath,
  Snapshot,
  WorkspaceHandle,
} from "../../workspace/campaign-workspace";
import { NoteDraft, type DraftStatus } from "../../drafts/draft";
import { stageSourceChanges } from "../../drafts/source-edits";
import type { EditorChange } from "../../writing/editor/editor-commands";
import type { NoteProperties } from "../notes/note-properties";
import { buildNoteHierarchy } from "./note-hierarchy";
import {
  planNoteParentChange,
  wouldRestoreParentCycle,
  type ParentError,
  type NoteParentChange,
  type PendingParent,
} from "./note-parent";

type MountedNote = {
  draft: NoteDraft;
  change: (
    campaign: Campaign,
    change: NoteParentChange,
  ) => Result.Result<EditorChange, ParentError>;
};

type Host = {
  campaign(): Campaign | undefined;
  workspace(): CampaignWorkspace;
  mountedNote(path: NotePath): MountedNote | undefined;
  reconcile(path: NotePath, properties: NoteProperties): void;
  report(message: string): void;
};

type Pending = {
  draft: NoteDraft;
  status: DraftStatus;
} & ({ kind: "mounted"; path: NotePath } | ({ kind: "closed" } & PendingParent));

type ClosedNote = { workspace: CampaignWorkspace; handle: WorkspaceHandle; path: NotePath };

const parentError: Record<ParentError, string> = {
  "not-parentable": "Only Rooms and Locations can have a parent Location.",
  "not-location": "That note is no longer an available Location.",
  "would-cycle": "Choose a Location outside this note’s descendants.",
  "metadata-unavailable": "Prep Vibe couldn’t edit this note’s YAML metadata.",
  "stale-source": "This note has changed. Reopen it before changing its parent.",
};

function stageNoteParentEdit(
  snapshot: Snapshot,
  request: NoteParentChange,
  handle: WorkspaceHandle,
  current: Campaign | undefined,
) {
  if (current?.workspace !== handle) return Result.fail(parentChangeError("stale-source"));

  return Result.pipe(
    planNoteParentChange(snapshot, buildNoteHierarchy(current.notes), request),
    Result.mapError(parentChangeError),
    Result.map(({ changes, properties }) => ({
      revision: snapshot.revision,
      step: stageSourceChanges(snapshot, changes).step,
      properties,
    })),
  );
}

function parentChangeError(reason: ParentError) {
  return { kind: "parent-change" as const, message: parentError[reason] };
}

export function noteParentEdits(host: Host) {
  let loading = $state(false);
  let pending = $state.raw<Pending>();

  function trackStatus(path: NotePath, status: DraftStatus) {
    if (pending?.path !== path) return;

    if (status.kind === "failed" && status.error.kind === "conflict") {
      host.report(status.error.message);
      pending = undefined;

      return;
    }

    const settled = status.kind === "saved" && status.settled;

    pending = settled ? undefined : { ...pending, status };
  }

  function reconcileSavedParent({ handle, path }: ClosedNote, properties: NoteProperties) {
    if (host.campaign()?.workspace === handle) host.reconcile(path, properties);
  }

  function queueClosedEdit(
    note: ClosedNote,
    edit: Result.InferSuccess<ReturnType<typeof stageNoteParentEdit>>,
  ) {
    const { workspace, handle, path } = note;
    const { revision, step, properties } = edit;

    if (!step) return;

    const draft = new NoteDraft(workspace, handle, path, revision, (status) => {
      if (status.kind === "saved" && status.settled) reconcileSavedParent(note, properties);

      trackStatus(path, status);
    });

    pending = {
      kind: "closed",
      path,
      workspace: handle,
      properties,
      draft,
      status: { kind: "ready" },
    };
    draft.append(step);
  }

  async function editClosedNote(handle: WorkspaceHandle, request: NoteParentChange) {
    const workspace = host.workspace();
    const { child: path } = request;

    const edit = await Result.pipe(
      workspace.openDraft(handle, path),
      Result.andThen(({ snapshot }) =>
        stageNoteParentEdit(snapshot, request, handle, host.campaign()),
      ),
    );

    if (Result.isFailure(edit)) {
      host.report("message" in edit.error ? edit.error.message : "This note is unavailable.");

      return;
    }

    queueClosedEdit({ workspace, handle, path }, edit.value);
  }

  async function change(request: NoteParentChange) {
    const campaign = host.campaign();

    const busy = pending || loading;

    if (!campaign || busy) return;

    loading = true;
    const mounted = host.mountedNote(request.child);

    try {
      if (mounted) {
        const accepted = mounted.change(campaign, request);

        if (Result.isFailure(accepted)) {
          host.report(parentError[accepted.error]);
        } else if (!accepted.value.changes.empty) {
          pending = {
            kind: "mounted",
            path: request.child,
            draft: mounted.draft,
            status: { kind: "ready" },
          };
        }
      } else {
        await editClosedNote(campaign.workspace, request);
      }

      await pending?.draft.flush();
    } finally {
      loading = false;
    }
  }

  function historyCreatesParentCycle(path: NotePath, properties: NoteProperties) {
    const closed = pending?.kind === "closed" ? pending : undefined;

    return wouldRestoreParentCycle(host.campaign(), path, properties, closed);
  }

  return {
    change,
    trackStatus,
    wouldRestoreParentCycle: historyCreatesParentCycle,
    reset() {
      pending = undefined;
    },
    get loading() {
      return loading;
    },
    get pending() {
      return pending;
    },
  };
}
