import { tick } from "svelte";
import type { PfmDocument } from "../../authoring/pfm/pfm";
import type { Campaign, NotePath } from "../../workspace/campaign-workspace";
import type { NoteRename } from "../rename/note-rename.svelte";
import type { WritingScreenModel } from "../writing-screen.svelte";
import { createPacketReads } from "./packet-sources";
import type { PacketReads } from "./packet-types";

type ExportRequest = {
  active: NotePath;
  campaign: Campaign;
  reads: PacketReads;
  trigger: HTMLButtonElement;
};

function mountedDocuments(screen: WritingScreenModel): ReadonlyMap<NotePath, PfmDocument> {
  const mounted = new Map<NotePath, PfmDocument>();

  for (const [opened, editor] of screen.editors) {
    const source = editor.readDraftSource();

    if (source) mounted.set(opened.snapshot.path, source.document);
  }

  return mounted;
}

export function writingPacket(
  screen: WritingScreenModel,
  rename: NoteRename,
  blocked: () => boolean,
) {
  let current = $state.raw<ExportRequest>();

  const campaign = $derived(screen.isChangingCampaign ? undefined : screen.campaign);

  function launchPath() {
    if (current || blocked()) return;

    return campaign && screen.snapshot?.path;
  }

  const path = $derived(launchPath());

  $effect.pre(() => {
    if (current?.campaign.workspace !== campaign?.workspace) {
      current = undefined;
    }
  });

  function open(active: NotePath, trigger: HTMLButtonElement) {
    if (!campaign || path !== active) return;

    if (!rename.canLeave()) return;

    current = {
      active,
      campaign,
      reads: createPacketReads(screen.workspace(), campaign, mountedDocuments(screen)),
      trigger,
    };
  }

  async function dismiss() {
    const trigger = current?.trigger;
    current = undefined;
    await tick();

    if (!current && trigger?.isConnected) trigger.focus({ preventScroll: true });
  }

  return {
    get current() {
      return current;
    },
    get path() {
      return path;
    },
    open,
    dismiss,
  };
}
