import { Result } from "@praha/byethrow";
import * as v from "valibot";
import {
  notePath,
  type CampaignKey,
  type NoteEntry,
  type NoteMove,
  type NotePath,
} from "../../workspace/campaign-workspace";
import { documentRef, type DocumentRef, type TabLayout } from "./tab-transitions";

const pendingMove = v.optional(v.object({ from: notePath, to: notePath }));

function noteDocument(path: NotePath): DocumentRef {
  return { kind: "note", path };
}

const legacyLayout = v.pipe(
  v.object({
    version: v.optional(v.undefined()),
    tabs: v.array(v.object({ path: notePath })),
    active: v.optional(notePath),
    pendingMove,
  }),
  v.transform(({ tabs, active, pendingMove }) => ({
    tabs: tabs.map(({ path }) => noteDocument(path)),
    active: active ? noteDocument(active) : undefined,
    pendingMove,
  })),
);

const savedLayout = v.union([
  v.pipe(
    v.object({
      version: v.literal(2),
      documents: v.array(documentRef),
      activeDocument: v.optional(documentRef),
      pendingMove,
    }),
    v.transform(({ documents, activeDocument, pendingMove }) => ({
      tabs: documents,
      active: activeDocument,
      pendingMove,
    })),
  ),
  legacyLayout,
]);

function storageKey(campaign: CampaignKey) {
  return `prep-vibe:open-tabs:${campaign}`;
}

export function readTabLayout(
  campaign: CampaignKey,
  notes: readonly NoteEntry[],
): TabLayout | undefined {
  const saved = Result.pipe(
    Result.try({
      try: () => localStorage.getItem(storageKey(campaign)),
      catch: () => "storage-unavailable" as const,
    }),
    Result.andThen(Result.parse(v.pipe(v.string(), v.parseJson(), savedLayout))),
    Result.unwrap(undefined),
  );

  if (!saved) return;

  const { pendingMove: move, tabs, active } = saved;

  if (!move || notes.some(({ path }) => path === move.from)) return { tabs, active };

  const target = notes.find(({ path }) => path.normalize() === move.to.normalize());

  if (!target) return { tabs, active };

  const recover = (document: DocumentRef): DocumentRef =>
    document.kind === "note" && document.path === move.from
      ? { kind: "note", path: target.path }
      : document;

  return { tabs: tabs.map(recover), active: active && recover(active) };
}

export function writeTabLayout(campaign: CampaignKey, layout: TabLayout, pendingMove?: NoteMove) {
  const tabs = layout.tabs.flatMap((document) =>
    document.kind === "note" ? [{ path: document.path }] : [],
  );

  const active = layout.active?.kind === "note" ? layout.active.path : undefined;

  try {
    localStorage.setItem(
      storageKey(campaign),
      JSON.stringify({
        version: 2,
        documents: layout.tabs,
        activeDocument: layout.active,
        tabs,
        active,
        pendingMove,
      }),
    );

    return true;
  } catch {
    return false;
  }
}
