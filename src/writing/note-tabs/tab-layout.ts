import { Result } from "@praha/byethrow";
import * as v from "valibot";
import {
  notePath,
  type CampaignKey,
  type NoteEntry,
  type NoteMove,
} from "../../workspace/campaign-workspace";

import type { TabLayout } from "./tab-transitions";

const savedLayout = v.object({
  tabs: v.array(v.object({ path: notePath })),
  active: v.optional(notePath),
  pendingMove: v.optional(v.object({ from: notePath, to: notePath })),
});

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

  return target
    ? {
        tabs: tabs.map(({ path }) => ({ path: path === move.from ? target.path : path })),
        active: active === move.from ? target.path : active,
      }
    : { tabs, active };
}

export function writeTabLayout(campaign: CampaignKey, layout: TabLayout, pendingMove?: NoteMove) {
  try {
    localStorage.setItem(storageKey(campaign), JSON.stringify({ ...layout, pendingMove }));

    return true;
  } catch {
    return false;
  }
}
