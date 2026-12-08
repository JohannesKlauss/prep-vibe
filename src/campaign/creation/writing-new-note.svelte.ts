import { Result } from "@praha/byethrow";
import { tick } from "svelte";
import type {
  Campaign,
  CampaignWorkspace,
  NewNoteRequest,
  Snapshot,
  WorkspaceError,
} from "../../workspace/campaign-workspace";
import type { mountNoteEditor } from "../../writing/editor/note-editor";

type Editor = Pick<
  ReturnType<typeof mountNoteEditor>,
  "focus" | "hasFocus" | "isCreating" | "isComposing"
>;

type NewNoteHost = {
  campaign(): Campaign | undefined;
  workspace(): CampaignWorkspace;
  editor(): Editor | undefined;
  documentPane(): HTMLElement;
  canOpen(): boolean;
  onOpen(): void;
  onDismiss(): void;
  canSave(): Promise<boolean>;
  onCreate(snapshot: Snapshot, request: NewNoteRequest): void;
  report(message: string): void;
  errorMessage(error: WorkspaceError): string;
};

function restoreFocusTo(host: NewNoteHost) {
  const editor = host.editor();

  if (editor?.hasFocus()) return editor.focus;

  const focused = document.activeElement;

  const trigger =
    focused instanceof HTMLElement && focused !== document.body ? focused : host.documentPane();

  return () => trigger.focus({ preventScroll: true });
}

function cannotStart(editor?: Editor) {
  if (editor?.isCreating()) return "Wait for the new note to finish.";

  if (editor?.isComposing()) return "Finish composing text before creating a note.";

  return "";
}

export function writingNewNote(host: NewNoteHost) {
  let open = $state(false);
  let creating = $state(false);
  let restoreFocus: (() => void) | undefined;

  function show() {
    if (!host.canOpen()) return;

    const message = cannotStart(host.editor());

    if (message) {
      host.report(message);

      return;
    }

    host.onOpen();
    restoreFocus = restoreFocusTo(host);
    open = true;
  }

  function dismiss() {
    open = false;
    restoreFocus?.();
    restoreFocus = undefined;
    host.onDismiss();
  }

  async function persist(request: NewNoteRequest) {
    if (!(await host.canSave())) {
      return "The current note couldn’t be saved. Cancel to review it before creating another note.";
    }

    const result = await host.workspace().createNote(request);

    if (Result.isFailure(result)) return host.errorMessage(result.error);

    host.onCreate(result.value, request);
    open = false;
    restoreFocus = undefined;
    await tick();
    host.editor()?.focus("end");

    return "";
  }

  async function create(request: NewNoteRequest) {
    if (host.campaign()?.workspace !== request.workspace || creating) {
      return "Prep Vibe couldn’t create the note. Try again.";
    }

    creating = true;

    try {
      return await persist(request);
    } finally {
      creating = false;
    }
  }

  return {
    show,
    dismiss,
    create,
    get open() {
      return open;
    },
    get creating() {
      return creating;
    },
  };
}
