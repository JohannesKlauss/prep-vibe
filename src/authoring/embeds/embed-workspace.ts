import { EditorState } from "@codemirror/state";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import { SvelteMap } from "svelte/reactivity";
import type {
  CampaignWorkspace,
  DraftOpen,
  EditStep,
  NotePath,
  Revision,
  Snapshot,
  WorkspaceError,
} from "../../workspace/campaign-workspace";
import { NoteDraft } from "../../drafts/draft";
import { currentSourcePassage, planBlockAnchor, type AnchorError } from "../blocks/editor-blocks";
import { editorLineEndings, endingState } from "../../writing/editor/editor-line-endings";
import { noteContext, pfmDocument } from "../../writing/editor/editor-pfm-state";
import { embedSource, type EmbedSource, type ReadEmbedSource } from "./embed-content";
import { newBlockAnchor, type BlockAnchor, type BlockTarget } from "../blocks/pfm-blocks";
import type { NoteContext } from "../pfm/pfm";
import type { SourceTarget } from "../note-links/source-target";
import type { SourceFocusOutcome } from "../../writing/navigation/source-focus";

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
  openSource: (target: SourceTarget) => Promise<SourceFocusOutcome>;
  findSource: (context: NoteContext) => OpenEmbedSource | undefined;
};

async function anchorOpenSource(
  opened: OpenEmbedSource,
  source: EmbedSource,
  target: BlockTarget,
): AnchorResult {
  return Result.pipe(
    opened.draft.flushResult(),
    Result.andThen(() => opened.editor.anchorEmbedTarget(source, target)),
    Result.andThrough(() => opened.draft.flushResult()),
  );
}

function currentAnchorSnapshot(
  opened: DraftOpen,
  source: EmbedSource,
): Result.Result<Snapshot, EmbedAnchorError> {
  const { snapshot } = opened;

  return snapshot.revision === source.revision && snapshot.markdownLf === source.markdown
    ? Result.succeed(snapshot)
    : Result.fail("stale-source");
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

    function anchorCurrentSource(snapshot: Snapshot) {
      // The note may have opened while its draft was being read.
      const live = options.findSource(context);

      return live
        ? anchorOpenSource(live, source, target)
        : Result.pipe(
            anchorSavedSource(workspace, snapshot, source, target),
            Result.inspect(() => invalidate(path)),
          );
    }

    return Result.pipe(
      workspace.openDraft(campaign.workspace, path),
      Result.andThen((opened) => currentAnchorSnapshot(opened, source)),
      Result.andThen(anchorCurrentSource),
    );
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
    openSource: options.openSource,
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

  const planned = Result.pipe(
    currentSourcePassage(state, source, target),
    Result.andThen((current) => planBlockAnchor(state, current, newBlockAnchor())),
  );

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
