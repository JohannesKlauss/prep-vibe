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
import type { RankedExcerpt, SearchSource, SearchSourceVersion } from "./note-search";
import { resolveSearchJump } from "./search-note-passages";
import type { SourceRange } from "./pfm";
import { commandOnly, isComposingKey } from "./writing-shortcuts";

type SearchSession = { snapshot: Snapshot; preparedForImport: boolean };

type SearchHost<Session extends SearchSession> = {
  campaign(): Campaign | undefined;
  canOpen(): boolean;
  canRestoreFocus(): boolean;
  destination(): Session | undefined;
  scrollTo(session: Session, range: SourceRange): void;
  documentPane(): HTMLElement;
  mounted(): ReadonlyMap<NotePath, Session>;
  readDraft(session: Session): Pick<SearchSource, "markdownLf" | "document"> | undefined;
  readNote: CampaignWorkspace["readNote"];
};

function searchToggleKey(event: KeyboardEvent, isMac: boolean) {
  return (
    event.key.toLowerCase() === "p" &&
    (commandOnly(event) ||
      (!isMac && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey))
  );
}

export function writingSearch<Session extends SearchSession>(host: SearchHost<Session>) {
  let origin = $state.raw<{ element: HTMLElement | undefined; workspace: Campaign["workspace"] }>();
  let generation = $state(0);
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
    const content = host.readDraft(session);

    if (!content) return;

    const draft = version(session);

    const saved =
      preferSaved &&
      draft.generation === 0 &&
      !session.preparedForImport &&
      content.markdownLf === session.snapshot.markdownLf;

    return {
      note,
      ...content,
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
    const previous = origin;
    origin = undefined;

    if (!previous || !restore) return;

    await tick();

    if (origin || previous.workspace !== host.campaign()?.workspace) return;

    if (!host.canRestoreFocus()) return;

    const target = previous.element?.isConnected ? previous.element : host.documentPane();
    target.focus({ preventScroll: true });
  }

  function toggle() {
    if (origin) {
      void dismiss();

      return;
    }

    const campaign = host.campaign();

    if (!campaign || !host.canOpen()) return;

    const element = document.activeElement;
    text.refresh(campaign.workspace);
    origin = {
      element: element instanceof HTMLElement ? element : undefined,
      workspace: campaign.workspace,
    };
  }

  function toggleFromKey(event: KeyboardEvent, isMac: boolean) {
    if (!host.campaign() || !searchToggleKey(event, isMac)) return false;

    event.preventDefault();
    event.stopImmediatePropagation();

    if (!event.repeat && !isComposingKey(event)) toggle();

    return true;
  }

  function jumpTo(excerpt?: RankedExcerpt) {
    if (!excerpt || origin) return;

    const campaign = host.campaign();
    const session = host.destination();
    const path = excerpt.passage.path;

    if (!campaign || session?.snapshot.path !== path) return;

    const note = campaign.notes.find((entry) => entry.path === path);
    const opened = note && source(note, session, excerpt.passage.version.kind === "saved");

    if (!opened) return;

    const target = resolveSearchJump(excerpt, opened, { campaign, path, title: opened.note.title });

    if (Option.isSome(target)) host.scrollTo(session, target.value);
  }

  return {
    get open() {
      return !!origin;
    },
    get generation() {
      return generation;
    },
    text,
    jumpTo,
    recordEdit,
    dismiss,
    toggle,
    toggleFromKey,
  };
}
