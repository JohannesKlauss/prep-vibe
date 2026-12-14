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
import {
  notePropertiesFromSnapshot,
  noteTypeLabel,
  type NoteProperties,
} from "../notes/note-properties";
import { buildNoteHierarchy } from "./note-hierarchy";
import {
  planNoteParentChange,
  wouldRestoreParentCycle,
  type ParentError,
  type ParentHistoryBlock,
  type NoteParentChange,
} from "./note-parent";

type MountedNote = {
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
  path: NotePath;
  draft: NoteDraft;
  status: DraftStatus;
};

type ClosedNote = { workspace: CampaignWorkspace; handle: WorkspaceHandle; path: NotePath };

function parentErrorMessage(reason: ParentError) {
  switch (reason.kind) {
    case "not-parentable":
      return "Only Rooms, Locations, and Factions can have a parent.";
    case "metadata-unavailable":
      return "Prep Vibe couldn’t edit this note’s YAML metadata.";
    case "stale-source":
      return "This note has changed. Reopen it before changing its parent.";
    case "wrong-parent-type":
      return `That note is no longer an available ${noteTypeLabel(reason.parentType)}.`;
    case "would-cycle":
      return `Choose a ${noteTypeLabel(reason.parentType)} outside this note’s descendants.`;
  }
}

function stageNoteParentEdit(
  snapshot: Snapshot,
  request: NoteParentChange,
  handle: WorkspaceHandle,
  current: Campaign | undefined,
) {
  if (current?.workspace !== handle)
    return Result.fail(parentChangeError({ kind: "stale-source" }));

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
  return { kind: "parent-change" as const, message: parentErrorMessage(reason) };
}

function saveConflict(status: DraftStatus) {
  return status.kind === "failed" && status.error.kind === "conflict" ? status.error : undefined;
}

export function noteParentEdits(host: Host) {
  let loading = $state<NotePath>();
  let pending = $state.raw<Pending>();

  async function reconcileSaveConflict(owner: Pending) {
    const { path } = owner;
    const handle = host.campaign()?.workspace;

    if (!handle) return;

    const saved = await host.workspace().readNote(handle, path);

    if (pending !== owner || host.campaign()?.workspace !== handle) return;

    if (Result.isFailure(saved) || saved.value.path !== path) {
      host.report(
        `Prep Vibe couldn’t read the saved parent for “${path}”. Reopen the campaign before changing parents.`,
      );

      return;
    }

    host.reconcile(path, notePropertiesFromSnapshot(saved.value));
    pending = undefined;
  }

  function trackStatus(draft: NoteDraft, status: DraftStatus) {
    if (pending?.draft !== draft) return;

    const tracked = { ...pending, status };
    const settled = status.kind === "saved" && status.settled;

    pending = settled ? undefined : tracked;

    const conflict = saveConflict(status);

    if (conflict) {
      host.report(conflict.message);
      void reconcileSaveConflict(tracked);
    }
  }

  function trackMounted(target: Pending) {
    pending ??= target;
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

      trackStatus(draft, status);
    });

    pending = {
      path,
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

    loading = request.child;
    const mounted = host.mountedNote(request.child);

    try {
      if (mounted) {
        const accepted = mounted.change(campaign, request);

        if (Result.isFailure(accepted)) {
          host.report(parentErrorMessage(accepted.error));
        }
      } else {
        await editClosedNote(campaign.workspace, request);
      }

      await pending?.draft.flush();
    } finally {
      loading = undefined;
    }
  }

  function parentHistoryBlock(
    path: NotePath,
    properties: NoteProperties,
  ): ParentHistoryBlock | undefined {
    const owner = pending?.path ?? loading;

    if (owner && owner !== path) return "parent-save-pending";

    return wouldRestoreParentCycle(host.campaign(), path, properties) ? "parent-cycle" : undefined;
  }

  return {
    change,
    trackMounted,
    trackStatus,
    parentHistoryBlock,
    blocksOpening(path: NotePath) {
      return pending?.path === path && !saveConflict(pending.status);
    },
    releaseReopenedConflict(path: NotePath) {
      if (pending?.path === path && saveConflict(pending.status)) pending = undefined;
    },
    reset() {
      pending = undefined;
    },
    get loading() {
      return loading !== undefined;
    },
    get pending() {
      return pending;
    },
  };
}
