import { tick, untrack } from "svelte";
import { Option } from "byenull";
import type {
  Campaign,
  CampaignWorkspace,
  NotePath,
  Snapshot,
  TypedNoteEntry,
} from "./campaign-workspace";
import { campaignTextSearch } from "./campaign-text-search";
import type { SearchSource, SearchSourceVersion } from "./note-search";
import { commandOnly } from "./writing-shortcuts";

type SearchSession = { snapshot: Snapshot; preparedForImport: boolean };

type SearchHost<Session extends SearchSession> = {
  campaign(): Campaign | undefined;
  canOpen(): boolean;
  onOpen(): void;
  canRestoreFocus(): boolean;
  documentPane(): HTMLElement;
  mounted(): ReadonlyMap<NotePath, Session>;
  readDraft(session: Session): string | undefined;
  readNote: CampaignWorkspace["readNote"];
};

export function searchToggleKey(event: KeyboardEvent, isMac: boolean) {
  return (
    event.key.toLowerCase() === "p" &&
    (commandOnly(event) ||
      (!isMac && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey))
  );
}

export function writingSearch<Session extends SearchSession>(host: SearchHost<Session>) {
  let open = $state(false);
  let generation = $state(0);
  let origin: HTMLElement | undefined;
  let observed: ReadonlyMap<NotePath, Session> = new Map();
  const versions = new WeakMap<Session, Extract<SearchSourceVersion, { kind: "draft" }>>();

  function version(session: Session) {
    const current = versions.get(session);

    if (current) return current;

    const first = { kind: "draft" as const, sessionId: crypto.randomUUID(), generation: 0 };
    versions.set(session, first);

    return first;
  }

  function source(
    note: TypedNoteEntry,
    session: Session,
    preferSaved = false,
  ): SearchSource | undefined {
    const markdownLf = host.readDraft(session);

    if (markdownLf === undefined) return;

    const draft = version(session);

    const saved =
      preferSaved &&
      draft.generation === 0 &&
      !session.preparedForImport &&
      markdownLf === session.snapshot.markdownLf;

    return {
      note,
      markdownLf,
      version: saved ? { kind: "saved", revision: session.snapshot.revision } : draft,
    };
  }

  const text = campaignTextSearch({
    readOpenDraft(path) {
      const session = host.mounted().get(path);
      const note = session && host.campaign()?.notes.find((note) => note.path === path);

      return Option.some(session && note && source(note, session));
    },
    readNote: host.readNote,
  });

  function invalidate(path: NotePath) {
    text.invalidate(path);
    generation += 1;
  }

  $effect.pre(() => {
    const next = host.mounted();

    untrack(() => {
      for (const [path, session] of observed) {
        if (next.get(path) !== session) invalidate(path);
      }

      for (const path of next.keys()) {
        if (!observed.has(path)) invalidate(path);
      }

      observed = next;
    });
  });

  function recordEdit(session: Session) {
    const current = version(session);
    versions.set(session, { ...current, generation: current.generation + 1 });
    invalidate(session.snapshot.path);
  }

  async function dismiss(restore = true) {
    if (!open) return;

    const previous = origin;
    const campaign = host.campaign()?.workspace;
    origin = undefined;
    open = false;

    if (!restore) return;

    await tick();

    if (open || campaign !== host.campaign()?.workspace || !host.canRestoreFocus()) return;

    const target = previous?.isConnected ? previous : host.documentPane();
    target.focus({ preventScroll: true });
  }

  function toggle() {
    if (open) {
      void dismiss();

      return;
    }

    const campaign = host.campaign();

    if (!campaign || !host.canOpen()) return;

    origin = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    text.refresh(campaign.workspace);
    host.onOpen();
    open = true;
  }

  return {
    get open() {
      return open;
    },
    get generation() {
      return generation;
    },
    text,
    source,
    recordEdit,
    dismiss,
    toggle,
  };
}
