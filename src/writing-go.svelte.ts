import { Result } from "@praha/byethrow";
import { SvelteMap } from "svelte/reactivity";
import type { CampaignWorkspace, Snapshot, WorkspaceHandle } from "./campaign-workspace";
import type { EditingSession } from "./editing-session.svelte";
import type { NavigationError } from "./go-command";
import { GoNavigation, keyboardGoCommand, type GoEditor } from "./go-navigation";
import type { EditorGoState, mountNoteEditor } from "./note-editor";

type EditorOperations = ReturnType<typeof mountNoteEditor>;

type WritingEditor = GoEditor &
  Pick<EditorOperations, "isComposing" | "isCreating" | "runMenuAction"> & {
    goState(): EditorGoState | undefined;
    readDocument(): ReturnType<EditorOperations["readDocument"]> | undefined;
  };

type WritingGoHost = {
  activeSession(): EditingSession | undefined;
  campaignHandle(): WorkspaceHandle | undefined;
  campaignWorkspace(): CampaignWorkspace;
  recoveryWarning(): string;
  isAvailable(): boolean;
  usesNativeCommands(): boolean;
  flushBeforeLeaving(): Promise<boolean>;
  showLinkedSnapshot(snapshot: Snapshot): Promise<void>;
  restoreParkedSession(session: EditingSession, warning: string): void;
  invalidateSelection(): void;
  showError(error: NavigationError | undefined): void;
  settleReturn(typingStayed: boolean): void;
};

export function writingGo(host: WritingGoHost) {
  const editors = new SvelteMap<EditingSession, WritingEditor>();
  const isMac = /Mac/.test(navigator.platform);
  let editorState = $state.raw<EditorGoState>();

  function editorFor(session: EditingSession) {
    return editors.get(session);
  }

  function attachEditor(session: EditingSession, editor: WritingEditor | undefined) {
    if (editor) editors.set(session, editor);
    else editors.delete(session);
  }

  const editor = $derived.by(() => {
    const session = host.activeSession();

    return session && editorFor(session);
  });

  const navigation = new GoNavigation<EditingSession>({
    current,
    findEditor: editorFor,
    flushBeforeLeaving: () => host.flushBeforeLeaving(),
    showLinkedSnapshot: (snapshot) => host.showLinkedSnapshot(snapshot),
    showSession: (session, warning) => host.restoreParkedSession(session, warning),
    onStart: () => host.invalidateSelection(),
    onViewChange(next) {
      view = next;

      if (!next.running) editorState = editor?.goState();
    },
    onOutcome(outcome) {
      host.showError(Result.isFailure(outcome) ? outcome.error : undefined);
    },
    onReturnSettled: (typingStayed) => host.settleReturn(typingStayed),
  });

  let view = $state.raw(navigation.view());
  const showShortcuts = $derived(!view.running && host.isAvailable() && editorState?.available);

  const sessions = $derived(
    [...new Set([host.activeSession(), ...view.parkedSessions])].filter(
      (opened): opened is EditingSession => opened !== undefined,
    ),
  );

  function current() {
    const handle = host.campaignHandle();
    const session = host.activeSession();

    if (!host.isAvailable() || !handle) return;

    if (!session || !editor) return;

    const state = editor.goState();

    if (!state?.available) return;

    return {
      session,
      editor,
      handle,
      workspace: host.campaignWorkspace(),
      recoveryWarning: host.recoveryWarning(),
      target: state.target,
    };
  }

  function handleKey(event: KeyboardEvent) {
    if (host.usesNativeCommands() || !editor?.goState()) return;

    const command = keyboardGoCommand(event, isMac);

    if (!command) return;

    if (!event.repeat) void navigation.run(command);

    event.preventDefault();
    event.stopPropagation();
  }

  return {
    navigation,
    get editor() {
      return editor;
    },
    get running() {
      return view.running;
    },
    get retainedText() {
      return view.retainedText;
    },
    get sessions() {
      return sessions;
    },
    get showFollow() {
      return showShortcuts && editorState?.target;
    },
    get showReturn() {
      return showShortcuts && view.canReturn;
    },
    modifier: isMac ? "⌘" : "Ctrl+",
    editorFor,
    attachEditor,
    updateEditorState(session: EditingSession, state: EditorGoState | undefined) {
      if (session === host.activeSession()) editorState = state;
    },
    handleKey,
  };
}
