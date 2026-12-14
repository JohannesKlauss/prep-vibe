import { Option } from "byenull";
import { tick } from "svelte";
import type { NotePath } from "../../workspace/campaign-workspace";
import type { NoteDraft, DraftStatus } from "../../drafts/draft";
import { noteTypeLabel, parentTypeFor } from "../notes/note-properties";
import { noteParentEdits } from "./note-parent-edits.svelte";

type Host = Parameters<typeof noteParentEdits>[0] & {
  activePath(): NotePath | undefined;
  documentPane(): HTMLElement;
  canChange(): boolean;
  startInteraction(): void;
};

export function writingNoteParent(host: Host) {
  const edits = noteParentEdits(host);
  let choosingFor = $state<NotePath>();

  function focusTrigger(path: NotePath) {
    if (path !== host.activePath()) return;

    host
      .documentPane()
      .querySelector<HTMLElement>(
        ".editor-session:not(.parked) .note-content:not([inert]) [data-room-parent-choose], " +
          ".editor-session:not(.parked) .note-preview [data-room-parent-choose]",
      )
      ?.focus({ preventScroll: true });
  }

  function close(focus = true) {
    const path = choosingFor;
    choosingFor = undefined;

    if (path && focus) void tick().then(() => focusTrigger(path));
  }

  function canChange() {
    return host.canChange() && !edits.pending;
  }

  function open(path: NotePath) {
    if (path !== host.activePath() || !canChange()) return;

    host.startInteraction();
    choosingFor = path;
  }

  async function change(path: NotePath, parent?: NotePath) {
    if (!canChange()) return;

    host.startInteraction();
    await edits.change({ child: path, parent: Option.some(parent) });
  }

  function select(parent: NotePath) {
    const path = choosingFor;

    if (!path) return;

    close();
    void change(path, parent);
  }

  async function detach(path: NotePath) {
    const changed = change(path);
    await tick();
    focusTrigger(path);
    await changed;
  }

  function canOpenNote(path: NotePath, mounted: boolean) {
    if (mounted || !edits.blocksOpening(path)) return true;

    const note = host.campaign()?.notes.find((note) => note.path === path);
    const parentType = parentTypeFor(note?.properties.type);
    const parent = parentType ? `parent ${noteTypeLabel(parentType)}` : "parent";

    host.report(`Retry saving the ${parent} before opening it.`);

    return false;
  }

  function actionableDraft(active?: { draft: NoteDraft; status: DraftStatus }) {
    return active?.status.kind === "failed" ? active : edits.pending;
  }

  return {
    edits,
    open,
    close,
    change,
    select,
    detach,
    canChange,
    actionableDraft,
    canOpenNote,
    get choosingFor() {
      return choosingFor;
    },
    get busy() {
      return !!choosingFor || edits.loading;
    },
  };
}
