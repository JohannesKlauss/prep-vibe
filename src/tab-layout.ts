import * as v from "valibot";
import { notePath, type CampaignKey, type NotePath } from "./campaign-workspace";

import { noteFormats, type NoteFormat } from "./note-import";

export type SavedTab = { path: NotePath; format?: NoteFormat };

export type TabLayout = { tabs: readonly SavedTab[]; active?: NotePath };

const savedLayout = v.object({
  tabs: v.array(v.object({ path: notePath, format: v.optional(v.picklist(noteFormats)) })),
  active: v.optional(notePath),
});

function storageKey(campaign: CampaignKey) {
  return `prep-vibe:open-tabs:${campaign}`;
}

export function readTabLayout(campaign: CampaignKey): TabLayout | undefined {
  try {
    const saved = localStorage.getItem(storageKey(campaign));

    if (saved) {
      const parsed = v.safeParse(savedLayout, JSON.parse(saved));

      if (parsed.success) {
        return parsed.output;
      }
    }
  } catch {
    // The chooser is usable even if local tab preferences are unavailable.
  }
}

export function writeTabLayout(campaign: CampaignKey, layout: TabLayout) {
  try {
    localStorage.setItem(storageKey(campaign), JSON.stringify(layout));
  } catch {
    // Keep tab navigation available when the webview cannot save preferences.
  }
}
