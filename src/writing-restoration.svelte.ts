import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import type { Campaign, CampaignWorkspace, NotePath, Snapshot } from "./campaign-workspace";
import {
  newDeleteOperationId,
  type DeleteOperationId,
  type DeleteReceipt,
  type DeleteRestoreError,
  type DeletionId,
  type RestoreNoteRequest,
} from "./note-deletion-contract";
import type { DraftTarget } from "./draft";
import {
  readMutationSources,
  refreshMutationSources,
  settleMutationDrafts,
} from "./note-mutation-sources";
import { planNoteRestoration, restoreBlocked } from "./note-restoration";
import { chooseUndo, type DeletionHistoryEntry } from "./writing-undo";

type Entry = DeletionHistoryEntry & {
  operationId: DeleteOperationId;
  title: string;
  unconfirmed?: RestoreNoteRequest;
};

type Confirmation = {
  path: DeleteReceipt["target"];
} & ({ kind: "confirm" | "restoring" } | { kind: "error"; error: DeleteRestoreError });

type RestorationHost = {
  campaign(): Campaign | undefined;
  workspace(): CampaignWorkspace;
  writingOrder(): Option.Option<number>;
  undoWriting(): void;
  draftsToSettle(): Iterable<DraftTarget>;
  canSettle: (path: NotePath) => boolean;
  onSource(snapshot: Snapshot): void;
  onRestore(target: Snapshot, sources: readonly Snapshot[], title: string): void;
  onDismiss(): void;
};

async function sendRestore(
  workspace: CampaignWorkspace,
  entry: Entry,
  request: RestoreNoteRequest,
) {
  const result = await workspace.restoreNote(request);

  if (Result.isSuccess(result) && result.value.target.path !== entry.receipt.target) {
    entry.unconfirmed = request;

    return Result.fail<DeleteRestoreError>({
      kind: "recovery-incomplete",
      paths: [entry.receipt.target],
      message: "Prep Vibe couldn’t confirm the restoration. Try Restore again to check the result.",
    });
  }

  if (Result.isSuccess(result)) {
    entry.unconfirmed = undefined;
  } else {
    rememberRestoreRequest(entry, request, result.error);
  }

  return result;
}

function rememberRestoreRequest(
  entry: Entry,
  request: RestoreNoteRequest,
  error: DeleteRestoreError,
) {
  switch (error.kind) {
    case "recovery-incomplete":
      entry.unconfirmed = request;
      break;
    case "restore-blocked":
      entry.unconfirmed = undefined;
      break;
  }
}

async function commitRestoration(host: RestorationHost, campaign: Campaign, entry: Entry) {
  const paths = new Set(entry.receipt.rewrites.map(({ snapshot }) => snapshot.path));
  const drafts = [...host.draftsToSettle()].filter(({ path }) => paths.has(path));
  const blocked = await settleMutationDrafts(drafts, host.canSettle);

  if (blocked) return Result.fail(restoreBlocked([blocked.path]));

  const workspace = host.workspace();

  if (entry.unconfirmed) {
    const resumed = await sendRestore(workspace, entry, entry.unconfirmed);

    if (Result.isSuccess(resumed) || resumed.error.kind !== "restore-blocked") return resumed;
  }

  const sources = await readMutationSources(workspace, campaign.workspace, [...paths]);
  const plan = planNoteRestoration(entry.receipt, sources);

  if (Result.isFailure(plan)) return plan;

  return sendRestore(workspace, entry, {
    workspace: campaign.workspace,
    operationId: entry.operationId,
    deletionId: entry.receipt.deletionId,
    rewrites: plan.value,
  });
}

export function writingRestoration(host: RestorationHost) {
  const history: Entry[] = [];
  let order = 0;
  let confirmation = $state.raw<Confirmation>();
  let origin: HTMLElement | undefined;

  function nextActionOrder() {
    order += 1;

    return order;
  }

  function record(receipt: DeleteReceipt, title: string) {
    history.push({ receipt, title, order: nextActionOrder(), operationId: newDeleteOperationId() });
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
    if (confirmation?.kind !== "confirm") return;

    const entry = history.at(-1);
    const campaign = host.campaign();

    if (!entry || !campaign) return;

    const { target: path } = entry.receipt;
    confirmation = { path, kind: "restoring" };

    const result = await commitRestoration(host, campaign, entry);

    if (Result.isFailure(result)) {
      if (result.error.kind === "recovery-incomplete") {
        await refreshMutationSources(
          host.workspace(),
          campaign.workspace,
          entry.receipt.rewrites.map(({ snapshot }) => snapshot.path),
          (source) => host.onSource(source),
        );
      }

      confirmation = { path, kind: "error", error: result.error };
    } else {
      history.pop();
      confirmation = undefined;
      host.onRestore(result.value.target, result.value.sources, entry.title);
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
