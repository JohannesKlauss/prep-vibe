import { Result } from "@praha/byethrow";
import type { DraftOpen, WorkspaceError } from "../../workspace/campaign-workspace";
import type { OpenMode } from "./tab-transitions";

export type SelectionAvailability = "current" | "blocked" | "superseded";

type SelectionHost<Outcome> = {
  availability(): SelectionAvailability;
  canLeave(): boolean;
  read(): Result.ResultAsync<DraftOpen, WorkspaceError>;
  flush(): Promise<boolean>;
  blocked(): void;
  show(opened?: DraftOpen): Promise<Outcome>;
  report(error: WorkspaceError): Promise<Outcome>;
};

type SelectionPlan = { readDraft: boolean; flushDraft: boolean };

export function planNoteSelection(
  mode: OpenMode,
  tabbed: boolean,
  mounted: boolean,
): SelectionPlan {
  return { readDraft: !mounted, flushDraft: mode === "replace" && !tabbed };
}

async function showAfterFlush<Outcome>(host: SelectionHost<Outcome>, opened?: DraftOpen) {
  const saved = await host.flush();
  const availability = host.availability();

  if (availability === "superseded") return;

  if (saved && availability === "current") return host.show(opened);

  host.blocked();
}

export async function loadNoteSelection<Outcome>(
  plan: SelectionPlan,
  host: SelectionHost<Outcome>,
) {
  const opened = plan.readDraft ? await host.read() : Result.succeed(undefined);

  if (host.availability() !== "current" || !host.canLeave()) return;

  if (Result.isFailure(opened)) return host.report(opened.error);

  return plan.flushDraft ? showAfterFlush(host, opened.value) : host.show(opened.value);
}
