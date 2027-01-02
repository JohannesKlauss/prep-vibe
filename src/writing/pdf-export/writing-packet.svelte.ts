import { tick } from "svelte";
import { toast } from "svelte-sonner";
import type { PfmDocument } from "../../authoring/pfm/pfm";
import type { Campaign, NotePath } from "../../workspace/campaign-workspace";
import { revealExportPdf } from "../../workspace/tauri-pdf-export";
import type { NoteRename } from "../rename/note-rename.svelte";
import type { WritingScreenModel } from "../writing-screen.svelte";
import { createPacketReads } from "./packet-sources";
import type { PacketReads } from "./packet-types";

type ExportRequest = {
  active: NotePath;
  campaign: Campaign;
  reads: PacketReads;
  trigger?: HTMLElement;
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

  $effect.pre(() => {
    if (current?.campaign.workspace !== campaign?.workspace) {
      current = undefined;
    }
  });

  function open() {
    const active = screen.snapshot?.path;

    if (current || blocked()) return;

    if (!campaign || !active) return;

    if (!rename.canLeave()) return;

    current = {
      active,
      campaign,
      reads: createPacketReads(screen.workspace(), campaign, mountedDocuments(screen)),
      trigger: screen.overlayFocus.captureFocus(),
    };
  }

  async function dismiss() {
    const trigger = current?.trigger;
    current = undefined;
    await tick();

    if (!current) screen.overlayFocus.restoreFocus(trigger);
  }

  async function saved(request: ExportRequest, path: string) {
    if (request !== current) return;

    await dismiss();
    toast.success("PDF exported.", {
      action: {
        label: "Show in Finder",
        onClick: () => {
          void revealExportPdf(path).catch(() => {
            toast.error("Could not show the PDF in Finder.");
          });
        },
      },
    });
  }

  return {
    get current() {
      return current;
    },
    open,
    dismiss,
    saved,
  };
}
