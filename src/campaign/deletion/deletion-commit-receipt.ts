import { Result } from "@praha/byethrow";
import { Text } from "@codemirror/state";
import { applyEndings } from "../../drafts/source-edits";
import type { Snapshot } from "../../workspace/campaign-workspace";
import type {
  DeleteNoteRequest,
  DeleteReceipt,
  DeleteRestoreError,
  NoteRewrite,
} from "./note-deletion-contract";

type CommitPlan = Pick<DeleteNoteRequest, "target" | "rewrites">;

function rewrittenMarkdown(markdownLf: string, changes: NoteRewrite["changes"]) {
  let text = "";
  let previous = 0;

  for (const { fromUtf16, toUtf16, insertLf } of changes) {
    text += markdownLf.slice(previous, fromUtf16) + insertLf;
    previous = toUtf16;
  }

  return text + markdownLf.slice(previous);
}

function confirmsRewrite(saved: Snapshot | undefined, rewrite: NoteRewrite, actual: Snapshot) {
  if (!saved) return false;

  if (actual.path !== saved.path || actual.revision === saved.revision) return false;

  const { changes } = rewrite;
  const document = Text.of(saved.markdownLf.split("\n"));
  const endings = applyEndings(saved.lineEndings, document, { changes });

  return (
    actual.markdownLf === rewrittenMarkdown(saved.markdownLf, changes) &&
    actual.lineEndings.length === endings.length &&
    endings.every((ending, index) => actual.lineEndings[index] === ending)
  );
}

export function confirmDeletionReceipt(
  plan: CommitPlan,
  saved: readonly Snapshot[],
  receipt: DeleteReceipt,
): Result.Result<void, DeleteRestoreError> {
  const snapshots = new Map(saved.map((snapshot) => [snapshot.path, snapshot]));

  if (
    receipt.target === plan.target &&
    receipt.rewrites.length === plan.rewrites.length &&
    receipt.rewrites.every(({ snapshot }, index) => {
      const rewrite = plan.rewrites[index];

      return confirmsRewrite(snapshots.get(rewrite.base.path), rewrite, snapshot);
    })
  ) {
    return Result.succeed();
  }

  return Result.fail({
    kind: "recovery-incomplete",
    paths: [plan.target, ...plan.rewrites.map(({ base }) => base.path)],
    message: "Prep Vibe couldn’t confirm Delete. Check the affected notes in Finder or Trash.",
  });
}
