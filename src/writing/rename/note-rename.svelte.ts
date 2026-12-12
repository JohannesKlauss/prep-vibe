import { Result } from "@praha/byethrow";
import { noteTitleFromPath, type NotePath } from "../../workspace/campaign-workspace";

type RenameSurface = "inline" | "dialog";

type TitleDraft = {
  path: NotePath;
  surface: RenameSurface;
  original: string;
  title: string;
};

type RenameState =
  | { kind: "editing"; draft: TitleDraft; error?: string }
  | { kind: "submitting"; draft: TitleDraft };

type RenameHost = {
  canStartNoteRename(): boolean;
  renameNote(path: NotePath, title: string): Result.ResultAsync<void, { message: string }>;
  readonly renameUnconfirmed: boolean;
};

export function createNoteRename(host: RenameHost) {
  let state = $state.raw<RenameState>();

  function locked() {
    return state?.kind === "submitting" || host.renameUnconfirmed;
  }

  function canLeave() {
    if (!state) return true;

    if (state.kind === "submitting" || host.renameUnconfirmed) return false;

    if (state.draft.title !== state.draft.original) {
      state = { ...state, error: state.error ?? "Press Enter to rename or Esc to revert." };

      return false;
    }

    state = undefined;

    return true;
  }

  async function confirm() {
    if (state?.kind !== "editing") return false;

    const { draft } = state;
    state = { kind: "submitting", draft };
    const result = await host.renameNote(draft.path, draft.title);

    if (Result.isFailure(result)) {
      state = { kind: "editing", draft, error: result.error.message };

      return false;
    }

    state = undefined;

    return true;
  }

  return {
    get blocksNavigation() {
      if (!state) return false;

      if (state.draft.surface === "dialog") return true;

      return state.draft.title !== state.draft.original || locked();
    },
    get draft() {
      return state?.draft;
    },
    get error() {
      return state?.kind === "editing" ? state.error : undefined;
    },
    get submitting() {
      return state?.kind === "submitting";
    },
    get locked() {
      return locked();
    },
    begin(path: NotePath, surface: RenameSurface) {
      if (state?.draft.path === path && state.draft.surface === surface) return false;

      if (!host.canStartNoteRename() || !canLeave()) return false;

      const title = noteTitleFromPath(path);
      state = { kind: "editing", draft: { path, title, original: title, surface } };

      return true;
    },
    input(title: string) {
      if (state?.kind !== "editing" || host.renameUnconfirmed) return;

      state = { kind: "editing", draft: { ...state.draft, title } };
    },
    cancel() {
      if (state?.kind !== "editing" || host.renameUnconfirmed) return false;
      state = undefined;

      return true;
    },
    finishInline() {
      if (state?.kind !== "editing") return;

      const { draft } = state;

      if (draft.surface !== "inline" || host.renameUnconfirmed) return;

      if (draft.title === draft.original) {
        state = undefined;
      } else {
        void confirm();
      }
    },
    confirm,
    canLeave,
  };
}

export type NoteRename = ReturnType<typeof createNoteRename>;
