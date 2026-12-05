import { EditorState } from "@codemirror/state";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import { SvelteMap } from "svelte/reactivity";
import type {
  CampaignWorkspace,
  EditStep,
  NotePath,
  Revision,
  WorkspaceError,
} from "./campaign-workspace";
import { NoteDraft, type DraftStatus } from "./draft";
import { planBlockAnchor, type AnchorError } from "./editor-blocks";
import { editorLineEndings, endingState } from "./editor-line-endings";
import { noteContext, pfmDocument, readPfmProjection } from "./editor-pfm-state";
import { embedSource, type EmbedSource, type ReadEmbedSource } from "./embed-content";
import { type BlockAnchor, type BlockTarget } from "./pfm-blocks";
import type { NoteContext } from "./pfm";

type AnchorResult = Result.ResultAsync<BlockAnchor, AnchorError | WorkspaceError>;

type OpenEmbedSource = {
  read: () => EmbedSource | undefined;
  ensureAnchor: (source: EmbedSource, target: BlockTarget) => AnchorResult;
};

type EmbedWorkspaceOptions = {
  workspace: () => CampaignWorkspace;
  findSource: (context: NoteContext) => OpenEmbedSource | undefined;
};

export function embedWorkspace(options: EmbedWorkspaceOptions) {
  const activation = Symbol();
  const revisions = new SvelteMap<NotePath | typeof activation, number>();
  const pendingAnchors = new Map<NotePath, AnchorResult>();
  let revision = 0;

  function invalidate(path: NotePath) {
    revisions.set(path, ++revision);
  }

  function refresh() {
    revisions.set(activation, ++revision);
  }

  const read: ReadEmbedSource = async (path, host) => {
    revisions.get(activation);
    revisions.get(path);
    const { campaign } = host;
    const note = campaign.notes.find((note) => note.path === path);

    if (!note) {
      return Result.fail("missing-note");
    }

    const context: NoteContext = { campaign, path, title: note.title };
    const live = options.findSource(context)?.read();

    if (live) {
      return Result.succeed(live);
    }

    try {
      const loaded = await options.workspace().readNote(campaign.workspace, path);

      if (Result.isFailure(loaded)) {
        return Result.fail(
          loaded.error.kind === "note-unavailable" ? "missing-note" : "read-failed",
        );
      }

      return Result.succeed(embedSource(loaded.value.markdownLf, context, loaded.value.revision));
    } catch {
      return Result.fail("read-failed");
    }
  };

  async function saveAnchor(source: EmbedSource, target: BlockTarget): AnchorResult {
    const context = source.context;
    const { path, campaign } = context;
    const workspace = options.workspace();
    const opened = options.findSource(context);

    if (opened) {
      return opened.ensureAnchor(source, target);
    }

    const ready = await workspace.openDraft(campaign.workspace, path);

    if (Result.isFailure(ready)) {
      return ready;
    }

    if (ready.value.kind === "needs-review") {
      return Result.fail({ kind: "conflict", conflict: ready.value.conflict });
    }

    const { snapshot } = ready.value;

    if (snapshot.revision !== source.revision || snapshot.markdownLf !== source.markdown) {
      return Result.fail("stale-source");
    }

    const live = options.findSource(context);

    if (live) {
      return live.ensureAnchor(source, target);
    }

    const state = EditorState.create({
      doc: snapshot.markdownLf,
      extensions: [noteContext.of(context), pfmDocument, editorLineEndings(snapshot.lineEndings)],
    });

    const planned = planSourceAnchor(state, source, target);

    if (Result.isFailure(planned)) {
      return planned;
    }

    const { anchor, change } = planned.value;

    if (Option.isSome(change)) {
      const next = state.update(change.value).state;
      const { step } = next.field(endingState);

      if (!step) {
        return Result.fail("stale-source");
      }

      const saved = await saveAnchorDraft(workspace, source.context, snapshot.revision, step);

      if (Result.isFailure(saved)) {
        return saved;
      }

      invalidate(path);
    }

    return Result.succeed(anchor);
  }

  async function ensureEmbedAnchor(source: EmbedSource, target: BlockTarget): AnchorResult {
    const { path } = source.context;

    if (pendingAnchors.has(path)) {
      return Result.fail("stale-source");
    }

    const pending = saveAnchor(source, target);
    pendingAnchors.set(path, pending);

    try {
      return await pending;
    } catch {
      return Result.fail({
        kind: "write-failed",
        message: "Prep Vibe couldn’t save the source anchor.",
      });
    } finally {
      pendingAnchors.delete(path);
    }
  }

  async function settleSource(path: NotePath) {
    try {
      await pendingAnchors.get(path);
    } catch {
      // The picker reports the write failure and opening uses the actual workspace state.
    }
  }

  return {
    workspace: options.workspace,
    read,
    ensureEmbedAnchor,
    invalidate,
    refresh,
    settleSource,
  };
}

async function saveAnchorDraft(
  workspace: CampaignWorkspace,
  context: NoteContext,
  revision: Revision,
  step: EditStep,
): Result.ResultAsync<void, WorkspaceError> {
  let failure: WorkspaceError | undefined;

  function recordStatus(status: DraftStatus) {
    if (status.kind === "failed") {
      failure = status.error;
    }
  }

  const draft = new NoteDraft(
    workspace,
    context.campaign.workspace,
    context.path,
    revision,
    recordStatus,
  );

  draft.append(step);

  if (await draft.flush()) {
    return Result.succeed(undefined);
  }

  await draft.finishRecovery();

  return Result.fail(
    failure ?? { kind: "write-failed", message: "Prep Vibe couldn’t save the source anchor." },
  );
}

export type EmbedWorkspace = ReturnType<typeof embedWorkspace>;

export function planSourceAnchor(state: EditorState, source: EmbedSource, target: BlockTarget) {
  if (
    state.sliceDoc() !== source.markdown ||
    !source.document.projection.passages.targets.includes(target)
  ) {
    return Result.fail("stale-source" as const);
  }

  const current = readPfmProjection(state).passages.targets.find(
    ({ kind, range }) =>
      kind === target.kind &&
      range.fromUtf16 === target.range.fromUtf16 &&
      range.toUtf16 === target.range.toUtf16,
  );

  return current ? planBlockAnchor(state, current) : Result.fail("stale-source" as const);
}

export function anchorFailureMessage(error: AnchorError | WorkspaceError) {
  switch (error) {
    case "stale-source":
      return "The source changed. Choose the passage again to retry.";
    case "no-target":
    case "protected-range":
      return "This passage can’t be linked. Choose another block.";
    default:
      return error !== "ambiguous-anchor" && error.kind === "conflict"
        ? "The source has a save conflict. Open that note to review the changes, then retry."
        : "Couldn’t save the source anchor. Try again.";
  }
}
