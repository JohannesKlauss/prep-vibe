import { Result } from "@praha/byethrow";
import type {
  Campaign,
  CampaignWorkspace,
  Conflict,
  DraftOpen,
  NotePath,
  Snapshot,
} from "../../workspace/campaign-workspace";
import { NoteDraft, type DraftStatus } from "../../drafts/draft";
import { stageSourceChanges } from "../../drafts/source-edits";
import type { EditorChange } from "../../writing/editor/editor-commands";
import type { NoteProperties } from "../notes/note-properties";
import { planRoomParentChange, type ParentError, type RoomParentChange } from "./room-parent";

type MountedRoom = {
  draft: NoteDraft;
  change: (
    campaign: Campaign,
    change: RoomParentChange,
  ) => Result.Result<EditorChange, ParentError>;
};

type Host = {
  campaign(): Campaign | undefined;
  workspace(): CampaignWorkspace;
  mountedRoom(path: NotePath): MountedRoom | undefined;
  reconcile(path: NotePath, properties: NoteProperties): void;
  openRecovered(conflict: Conflict): void;
  report(message: string): void;
};

type Pending = { path: NotePath; draft: NoteDraft; status: DraftStatus };

const parentError: Record<ParentError, string> = {
  "not-room": "Only Rooms can have a parent Location.",
  "not-location": "That note is no longer an available Location.",
  "metadata-unavailable": "Prep Vibe couldn’t edit this Room’s YAML metadata.",
  "stale-source": "This Room has changed. Reopen it before changing its parent.",
};

function editableRoom(opened: DraftOpen) {
  return opened.kind === "ready"
    ? Result.succeed(opened.snapshot)
    : Result.fail({ kind: "conflict" as const, conflict: opened.conflict });
}

function stageRoomParentEdit(snapshot: Snapshot, campaign: Campaign, request: RoomParentChange) {
  return Result.pipe(
    planRoomParentChange(snapshot.markdownLf, campaign, request),
    Result.mapError((reason) => ({ kind: "parent-change" as const, message: parentError[reason] })),
    Result.map(({ changes, properties }) => ({
      revision: snapshot.revision,
      step: stageSourceChanges(snapshot, changes).step,
      properties,
    })),
  );
}

export function roomParentEdits(host: Host) {
  let loading = $state(false);
  let pending = $state.raw<Pending>();
  let recoveredPath = $state<NotePath>();

  function trackStatus(path: NotePath, status: DraftStatus) {
    if (pending?.path !== path) return;

    const settled = status.kind === "saved" && status.settled;
    pending = settled ? undefined : { ...pending, status };
  }

  function showRecovery(conflict: Conflict) {
    recoveredPath = conflict.path;
    host.openRecovered(conflict);
  }

  async function editClosedRoom(campaign: Campaign, request: RoomParentChange) {
    const workspace = host.workspace();
    const { room: path } = request;

    const edit = await Result.pipe(
      workspace.openDraft(campaign.workspace, path),
      Result.andThen(editableRoom),
      Result.andThen((snapshot) => stageRoomParentEdit(snapshot, campaign, request)),
    );

    if (Result.isFailure(edit)) {
      if (edit.error.kind === "conflict") showRecovery(edit.error.conflict);
      else host.report("message" in edit.error ? edit.error.message : "This Room is unavailable.");

      return;
    }

    const { revision, step, properties } = edit.value;

    if (!step) return;

    const draft = new NoteDraft(workspace, campaign.workspace, path, revision, (status) =>
      trackStatus(path, status),
    );

    pending = { path, draft, status: { kind: "ready" } };
    draft.append(step);
    host.reconcile(path, properties);
  }

  async function change(request: RoomParentChange) {
    const campaign = host.campaign();

    const busy = pending || loading;

    if (!campaign || busy) return;

    loading = true;
    const mounted = host.mountedRoom(request.room);

    try {
      if (mounted) {
        const accepted = mounted.change(campaign, request);

        if (Result.isFailure(accepted)) {
          host.report(parentError[accepted.error]);
        } else if (!accepted.value.changes.empty) {
          pending = { path: request.room, draft: mounted.draft, status: { kind: "ready" } };
        }
      } else {
        await editClosedRoom(campaign, request);
      }

      await pending?.draft.flush();
    } finally {
      loading = false;
    }
  }

  function finishResolution(path: NotePath) {
    if (pending?.path === path) pending = undefined;

    if (recoveredPath === path) recoveredPath = undefined;
  }

  return {
    change,
    trackStatus,
    finishResolution,
    reset() {
      pending = undefined;
      recoveredPath = undefined;
    },
    get loading() {
      return loading;
    },
    get pending() {
      return pending;
    },
    draftFor(path: NotePath) {
      return pending?.path === path ? pending.draft : undefined;
    },
    handles(path: NotePath) {
      return pending?.path === path || recoveredPath === path;
    },
    get recoveredPath() {
      return recoveredPath;
    },
  };
}
