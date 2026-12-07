import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import type { Campaign, CampaignWorkspace, Snapshot } from "./campaign-workspace";
import {
  newDeleteOperationId,
  type DeleteOperationId,
  type DeleteReceipt,
  type DeleteRestoreError,
  type DeletionId,
} from "./note-deletion-contract";
import { chooseUndo, type DeletionHistoryEntry } from "./writing-undo";

type Entry = DeletionHistoryEntry & { operationId: DeleteOperationId };

type Confirmation = {
  path: DeleteReceipt["target"];
} & ({ kind: "confirm" | "restoring" } | { kind: "error"; error: DeleteRestoreError });

type RestorationHost = {
  campaign(): Campaign | undefined;
  workspace(): CampaignWorkspace;
  writingOrder(): Option.Option<number>;
  undoWriting(): void;
  onRestore(target: Snapshot): void;
  onDismiss(): void;
};

export function writingRestoration(host: RestorationHost) {
  const history: Entry[] = [];
  let order = 0;
  let confirmation = $state.raw<Confirmation>();
  let origin: HTMLElement | undefined;

  function nextActionOrder() {
    order += 1;

    return order;
  }

  function record(receipt: DeleteReceipt) {
    history.push({ receipt, order: nextActionOrder(), operationId: newDeleteOperationId() });
  }

  function showRestore(deletionId: DeletionId) {
    const entry = history.at(-1);

    if (entry?.receipt.deletionId !== deletionId) return;

    origin = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    confirmation = { path: entry.receipt.target, kind: "confirm" };
  }

  function requestUndo() {
    if (confirmation) return;

    const latest = history.at(-1);

    const action = chooseUndo(
      host.writingOrder(),
      Option.some(latest && { id: latest.receipt.deletionId, order: latest.order }),
    );

    if (Option.isNone(action)) return;

    if (action.value.kind === "writing") host.undoWriting();
    else showRestore(action.value.deletionId);
  }

  async function confirm() {
    const entry = history.at(-1);
    const campaign = host.campaign();

    if (confirmation?.kind !== "confirm" || !entry || !campaign) return;

    const { target: path, deletionId } = entry.receipt;
    confirmation = { path, kind: "restoring" };

    const result = await host.workspace().restoreNote({
      workspace: campaign.workspace,
      operationId: entry.operationId,
      deletionId,
      rewrites: [],
    });

    if (Result.isFailure(result)) {
      confirmation = { path, kind: "error", error: result.error };
    } else if (result.value.target.path !== path) {
      confirmation = {
        path,
        kind: "error",
        error: {
          kind: "recovery-incomplete",
          paths: [path],
          message:
            "Prep Vibe couldn’t confirm the restoration. Check this note in Finder or Trash.",
        },
      };
    } else {
      history.pop();
      confirmation = undefined;
      host.onRestore(result.value.target);
      host.onDismiss();
    }
  }

  function dismiss() {
    if (!confirmation || confirmation.kind === "restoring") return;
    confirmation = undefined;
    host.onDismiss();
  }

  function restoreFocus() {
    if (origin?.isConnected) origin.focus({ preventScroll: true });
    origin = undefined;
  }

  return {
    get confirmation() {
      return confirmation;
    },
    get active() {
      return !!confirmation;
    },
    reset() {
      history.length = 0;
      order = 0;
    },
    nextActionOrder,
    record,
    requestUndo,
    confirm,
    dismiss,
    restoreFocus,
  };
}
