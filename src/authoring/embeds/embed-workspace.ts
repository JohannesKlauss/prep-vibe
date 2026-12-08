import { EditorState } from "@codemirror/state";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import { SvelteMap } from "svelte/reactivity";
import type {
  CampaignWorkspace,
  EditStep,
  NotePath,
  Revision,
  Snapshot,
  WorkspaceError,
} from "../../workspace/campaign-workspace";
import { NoteDraft } from "../../drafts/draft";
import { planSourceAnchor, type AnchorError } from "../blocks/editor-blocks";
import { editorLineEndings, endingState } from "../../writing/editor/editor-line-endings";
import { noteContext, pfmDocument } from "../../writing/editor/editor-pfm-state";
import { embedSource, type EmbedSource, type ReadEmbedSource } from "./embed-content";
import { type BlockAnchor, type BlockTarget } from "../blocks/pfm-blocks";
import type { NoteContext } from "../pfm/pfm";

export type EmbedAnchorError = AnchorError | WorkspaceError;

type AnchorResult = Result.ResultAsync<BlockAnchor, EmbedAnchorError>;

type SourceEditor = {
  readEmbedSource: (context: NoteContext) => EmbedSource | undefined;
  anchorEmbedTarget: (
    source: EmbedSource,
    target: BlockTarget,
  ) => Result.Result<BlockAnchor, AnchorError>;
};

type OpenEmbedSource = { editor: SourceEditor; draft: NoteDraft };

type EmbedWorkspaceOptions = {
  workspace: () => CampaignWorkspace;
  findSource: (context: NoteContext) => OpenEmbedSource | undefined;
};

async function anchorOpenSource(
  opened: OpenEmbedSource,
  source: EmbedSource,
  target: BlockTarget,
): AnchorResult {
  const clean = await opened.draft.flushResult();

  if (Result.isFailure(clean)) {
    return clean;
  }

  const anchored = opened.editor.anchorEmbedTarget(source, target);

  if (Result.isFailure(anchored)) {
    return anchored;
  }

  const saved = await opened.draft.flushResult();

  return Result.isSuccess(saved) ? anchored : saved;
}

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
    const live = options.findSource(context)?.editor.readEmbedSource(context);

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
      return anchorOpenSource(opened, source, target);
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
      return anchorOpenSource(live, source, target);
    }

    const saved = await anchorSavedSource(workspace, snapshot, source, target);

    if (Result.isSuccess(saved)) {
      invalidate(path);
    }

    return saved;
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

  async function afterAnchor<Value>(path: NotePath, open: () => Promise<Value>) {
    try {
      await pendingAnchors.get(path);
    } catch {
      // The picker reports the write failure and opening uses the actual workspace state.
    }

    return open();
  }

  return {
    workspace: options.workspace,
    read,
    ensureEmbedAnchor,
    invalidate,
    refresh,
    afterAnchor,
  };
}

async function anchorSavedSource(
  workspace: CampaignWorkspace,
  snapshot: Snapshot,
  source: EmbedSource,
  target: BlockTarget,
): AnchorResult {
  const state = EditorState.create({
    doc: snapshot.markdownLf,
    extensions: [
      noteContext.of(source.context),
      pfmDocument,
      editorLineEndings(snapshot.lineEndings),
    ],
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
  }

  return Result.succeed(anchor);
}

async function saveAnchorDraft(
  workspace: CampaignWorkspace,
  context: NoteContext,
  revision: Revision,
  step: EditStep,
): Result.ResultAsync<void, WorkspaceError> {
  const draft = new NoteDraft(
    workspace,
    context.campaign.workspace,
    context.path,
    revision,
    () => {},
  );

  draft.append(step);
  const saved = await draft.flushResult();

  await draft.finishRecovery();

  return saved;
}

export type EmbedWorkspace = ReturnType<typeof embedWorkspace>;
