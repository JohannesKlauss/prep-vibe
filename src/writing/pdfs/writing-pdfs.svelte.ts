import { Result } from "@praha/byethrow";
import type { Campaign, WorkspaceHandle } from "../../workspace/campaign-workspace";
import {
  parsePdfRename,
  type CampaignPdfStore,
  type PdfChange,
  type PdfEntry,
  type PdfFilename,
  type PdfMutationError,
  type PdfTarget,
} from "../../workspace/campaign-pdf-store";
import { claimPdfDrop, planPdfDrop, routePdfDragOver } from "./pdf-drop";

export type PdfAction = { kind: "rename" | "delete"; target: PdfTarget };

type Host = {
  campaign: () => Campaign | undefined;
  store: () => CampaignPdfStore;
  changing: () => boolean;
  apply: (change: PdfChange) => void;
  refresh: (workspace: WorkspaceHandle, entries: readonly PdfEntry[]) => void;
  open: (name: PdfFilename) => Promise<void>;
  captureOpen: () => () => boolean;
};

type Notice = { kind: "error" | "success"; message: string; workspace?: WorkspaceHandle };

type ImportBatch = { imported: PdfFilename[]; errors: string[] };

const campaignChanging = "The campaign is changing. Try again after it opens.";

export function writingPdfs(host: Host) {
  let action = $state.raw<PdfAction>();
  let pending = $state<WorkspaceHandle>();
  let notice = $state.raw<Notice>();
  let needsRefresh: WorkspaceHandle | undefined;

  function current(workspace: WorkspaceHandle) {
    return host.campaign()?.workspace === workspace;
  }

  function canWrite(workspace: WorkspaceHandle) {
    return current(workspace) && !host.changing();
  }

  function report(kind: Notice["kind"], message: string, workspace = host.campaign()?.workspace) {
    if (workspace && !current(workspace)) return;

    notice = { kind, message, workspace };
  }

  async function reconcile(workspace: WorkspaceHandle) {
    const listed = await host.store().listPdfs(workspace);

    if (!current(workspace)) return;

    if (Result.isFailure(listed)) return listed.error.message;

    host.refresh(workspace, listed.value);

    if (needsRefresh === workspace) needsRefresh = undefined;
  }

  async function runMutation(
    workspace: WorkspaceHandle,
    perform: () => Promise<string | undefined>,
  ) {
    if (!canWrite(workspace)) return campaignChanging;

    if (pending === workspace)
      return "Wait for the current PDF operation to finish, then try again.";

    pending = workspace;
    notice = undefined;

    try {
      const blocked = needsRefresh === workspace ? await reconcile(workspace) : undefined;

      if (blocked) return blocked;

      if (!canWrite(workspace)) return campaignChanging;

      return await perform();
    } finally {
      if (pending === workspace) pending = undefined;
    }
  }

  async function applyReceipt<Receipt extends PdfChange>(
    workspace: WorkspaceHandle,
    result: Result.Result<Receipt, PdfMutationError>,
  ) {
    if (!current(workspace)) return;

    if (Result.isSuccess(result)) {
      host.apply(result.value);
    } else if (result.error.kind === "unconfirmed") {
      needsRefresh = workspace;
      await reconcile(workspace);
    }

    return result;
  }

  async function importOne(workspace: WorkspaceHandle, file: File) {
    const plan = await planPdfDrop(file, () => canWrite(workspace));

    if (Result.isFailure(plan)) return plan;

    if (!canWrite(workspace)) return Result.fail(undefined);

    const result = await host.store().importPdf({ workspace, ...plan.value });
    const applied = await applyReceipt(workspace, result);

    return applied
      ? Result.pipe(
          applied,
          Result.mapError((error) => error.message),
        )
      : Result.fail(undefined);
  }

  async function importBatch(
    workspace: WorkspaceHandle,
    files: readonly File[],
  ): Promise<ImportBatch> {
    const imported: PdfFilename[] = [];
    const errors: string[] = [];

    for (const file of files) {
      if (!canWrite(workspace) || needsRefresh === workspace) break;

      const result = await importOne(workspace, file);

      if (Result.isSuccess(result)) imported.push(result.value.name);
      else if (result.error) errors.push(`“${file.name}”. ${result.error}`);
    }

    return { imported, errors };
  }

  function reportBatch(workspace: WorkspaceHandle, { imported, errors }: ImportBatch) {
    if (errors.length) {
      report("error", errors.join(" "), workspace);
    } else if (imported.length === 1) {
      report("success", `“${imported[0]}” added to the campaign.`, workspace);
    } else if (imported.length > 1) {
      report("success", `${imported.length} PDFs added to the campaign.`, workspace);
    }
  }

  async function importFiles(files: readonly File[]) {
    const workspace = host.campaign()?.workspace;

    if (!workspace) {
      report("error", "Open a campaign folder before importing PDFs.");

      return;
    }

    const stillOwnsOpen = host.captureOpen();

    const blocked = await runMutation(workspace, async () => {
      const batch = await importBatch(workspace, files);
      const last = batch.imported.at(-1);
      reportBatch(workspace, batch);

      if (last && stillOwnsOpen()) await host.open(last);

      return undefined;
    });

    if (blocked) report("error", blocked, workspace);
  }

  function onDrop(event: DragEvent) {
    const files = claimPdfDrop(event);

    if (files) void importFiles(files);
  }

  function begin(kind: PdfAction["kind"], name: PdfFilename) {
    const workspace = host.campaign()?.workspace;

    if (workspace && canWrite(workspace) && pending !== workspace) {
      action = { kind, target: { workspace, name } };
    }
  }

  async function changePdf(active: PdfAction, title: string) {
    const { workspace, name } = active.target;
    const store = host.store();

    if (active.kind === "delete") return store.deletePdf(active.target);

    const destination = parsePdfRename(title, name);

    return Result.isSuccess(destination)
      ? store.renamePdf({ workspace, move: { from: name, to: destination.value } })
      : destination;
  }

  async function submit(active: PdfAction, title = "") {
    const { workspace } = active.target;

    return runMutation(workspace, async () => {
      const result: Result.Result<PdfChange, PdfMutationError> = await changePdf(active, title);
      const applied = await applyReceipt(workspace, result);

      if (!applied) return;

      if (Result.isSuccess(applied)) {
        action = undefined;

        return;
      }

      if (applied.error.kind === "unconfirmed") {
        report("error", applied.error.message, workspace);
        action = undefined;

        return;
      }

      return applied.error.message;
    });
  }

  return {
    get action() {
      return action && current(action.target.workspace) ? action : undefined;
    },
    get busy() {
      return pending !== undefined && current(pending);
    },
    get notice() {
      return notice?.workspace === host.campaign()?.workspace ? notice : undefined;
    },
    begin,
    dismiss() {
      if (pending !== action?.target.workspace) action = undefined;
    },
    clearNotice() {
      notice = undefined;
    },
    importFiles,
    onDragOver: routePdfDragOver,
    onDrop,
    submit,
  };
}
