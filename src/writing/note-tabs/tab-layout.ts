import { Result } from "@praha/byethrow";
import * as v from "valibot";
import { notePath, type CampaignKey } from "../../workspace/campaign-workspace";

import { noteFormats } from "../../authoring/import/note-import";

import type { TabLayout } from "./tab-transitions";

const savedLayout = v.object({
  tabs: v.array(v.object({ path: notePath, format: v.optional(v.picklist(noteFormats)) })),
  active: v.optional(notePath),
});

function storageKey(campaign: CampaignKey) {
  return `prep-vibe:open-tabs:${campaign}`;
}

export function readTabLayout(campaign: CampaignKey): TabLayout | undefined {
  return Result.pipe(
    Result.try({
      try: () => localStorage.getItem(storageKey(campaign)),
      catch: () => "storage-unavailable" as const,
    }),
    Result.andThen(Result.parse(v.pipe(v.string(), v.parseJson(), savedLayout))),
    Result.unwrap(undefined),
  );
}

export function writeTabLayout(campaign: CampaignKey, layout: TabLayout) {
  try {
    localStorage.setItem(storageKey(campaign), JSON.stringify(layout));
  } catch {
    // Keep tab navigation available when the webview cannot save preferences.
  }
}
