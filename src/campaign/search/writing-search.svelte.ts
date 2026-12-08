import { tick, untrack } from "svelte";
import { Option } from "byenull";
import type {
  Campaign,
  CampaignWorkspace,
  NotePath,
  Snapshot,
} from "../../workspace/campaign-workspace";
import { campaignTextSearch } from "./campaign-text-search";
import type { RankedExcerpt, SearchSource, SearchSourceVersion } from "./note-search";
import { resolveSearchJump } from "./search-note-passages";
import type { SourceRange } from "../../authoring/pfm/pfm";
import { isComposingKey, searchToggleKey } from "./search-shortcuts";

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

type SearchOrigin = { element: HTMLElement | undefined; workspace: Campaign["workspace"] };

export function writingSearch<Session extends SearchSession>(host: SearchHost<Session>) {
  let origin = $state.raw<SearchOrigin>();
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
    campaign: Campaign,
    session: Session,
    versionKind: SearchSourceVersion["kind"] = "draft",
  ): SearchSource | undefined {
    const note = campaign.notes.find(({ path }) => path === session.snapshot.path);

    if (!note) return;

    const content = host.readDraft(session);

    if (!content) return;

    const draft = version(session);

    const saved =
      versionKind === "saved" &&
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
      const campaign = host.campaign();

      return Option.some(session && campaign && source(campaign, session));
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

  function close() {
    const previous = origin;
    origin = undefined;

    return previous;
  }

  async function dismiss() {
    const previous = close();

    if (!previous) return;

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

    const opened = source(campaign, session, excerpt.passage.version.kind);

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
    close,
    dismiss,
    toggle,
    toggleFromKey,
  };
}
