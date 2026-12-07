import { tick } from "svelte";
import type { NotePath } from "./campaign-workspace";
import type { mountNoteEditor } from "./note-editor";

type ReadingEditor = Pick<
  ReturnType<typeof mountNoteEditor>,
  "toggleTask" | "runHistory" | "isCreating" | "isComposing"
> & {
  readDocument(): ReturnType<ReturnType<typeof mountNoteEditor>["readDocument"]> | undefined;
};

type ReadingSession = {
  snapshot: { path: NotePath };
  view: { reading: ReturnType<ReadingEditor["readDocument"]> };
};

type ReadingHost<Session extends ReadingSession> = {
  documentPane(): HTMLElement;
  session(): Session | undefined;
  editor(session: Session): ReadingEditor | undefined;
  canEdit(session: Session): boolean;
  canSwitch(): boolean;
  formatPending(): boolean;
  readonly isMac: boolean;
  report(message: string): void;
  focusNote(): Promise<void>;
};

function isHistoryShortcut(event: KeyboardEvent, isMac: boolean) {
  const modifier = isMac ? event.metaKey : event.ctrlKey;

  return modifier && !event.altKey && event.key.toLowerCase() === "z";
}

function switchMessage(session: ReadingSession, editor: ReadingEditor) {
  if (editor.isCreating()) return "Wait for the new note to finish.";

  if (!session.view.reading && editor.isComposing()) {
    return "Finish composing text before opening the preview.";
  }

  return "";
}

export function writingReading<Session extends ReadingSession>(host: ReadingHost<Session>) {
  function activePreview() {
    return host
      .documentPane()
      .querySelector<HTMLElement>(".editor-session:not(.parked) .note-preview");
  }

  function focus() {
    activePreview()?.focus({ preventScroll: true });
  }

  async function toggle() {
    const session = host.session();

    if (!session || !host.canSwitch()) return;

    const editor = host.editor(session);

    const message = editor && switchMessage(session, editor);

    if (message) {
      host.report(message);

      return;
    }

    if (session.view.reading) {
      session.view.reading = undefined;
      await host.focusNote();

      return;
    }

    session.view.reading = editor?.readDocument();
    await refocus(session, activePreview);
  }

  function editablePreview(session?: Session) {
    if (!session?.view.reading || !host.canEdit(session)) return undefined;

    const editor = host.editor(session);

    return editor && { session, editor };
  }

  function focusedPreview() {
    const preview = activePreview();

    return preview?.contains(document.activeElement) ? preview : undefined;
  }

  async function refocus(session: Session, target: () => HTMLElement | null) {
    await tick();

    if (session === host.session()) target()?.focus({ preventScroll: true });
  }

  async function updateTask(opened: Session, from: number) {
    const active = editablePreview(opened);

    if (!active?.editor.toggleTask(from)) return;

    const preview = focusedPreview();
    opened.view.reading = active.editor.readDocument();

    if (preview) {
      await refocus(opened, () =>
        preview.querySelector<HTMLInputElement>(`input[data-marker="${from}"]`),
      );
    }
  }

  function runHistory(redoing: boolean) {
    const active = editablePreview(host.session());
    const preview = focusedPreview();

    if (!active) return false;

    const { editor, session } = active;

    if (!editor.runHistory(redoing)) return false;

    session.view.reading = editor.readDocument();

    if (preview) void refocus(session, () => preview);

    return true;
  }

  function handleHistory(event: KeyboardEvent) {
    if (
      event.shiftKey &&
      isHistoryShortcut(event, host.isMac) &&
      focusedPreview() &&
      runHistory(true)
    ) {
      event.preventDefault();
    }
  }

  function position() {
    const preview = activePreview();

    return preview && { top: preview.scrollTop, left: preview.scrollLeft };
  }

  async function restore(path: NotePath, position: { top: number; left: number }) {
    await tick();

    const session = host.session();

    if (session?.snapshot.path !== path || host.formatPending()) return;

    session.view.reading = host.editor(session)?.readDocument();
    await tick();
    activePreview()?.scrollTo(position.left, position.top);
    await host.focusNote();
  }

  return { focus, toggle, updateTask, handleHistory, runHistory, position, restore };
}
