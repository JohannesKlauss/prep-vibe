import { Result } from "@praha/byethrow";
import { ChangeSet, Text } from "@codemirror/state";
import { applyEndings } from "../../drafts/source-edits";
import type { Snapshot } from "../../workspace/campaign-workspace";
import type {
  DeleteNoteRequest,
  DeleteReceipt,
  DeleteRestoreError,
  NoteRewrite,
} from "./note-deletion-contract";

type CommitPlan = Pick<DeleteNoteRequest, "target" | "rewrites">;

function confirmsRewrite(saved: Snapshot | undefined, rewrite: NoteRewrite, actual: Snapshot) {
  if (!saved) return false;

  if (actual.path !== saved.path || actual.revision === saved.revision) return false;

  const { changes } = rewrite;
  const document = Text.of(saved.markdownLf.split("\n"));

  const expected = ChangeSet.of(
    changes.map(({ fromUtf16, toUtf16, insertLf }) => ({
      from: fromUtf16,
      to: toUtf16,
      insert: insertLf,
    })),
    document.length,
  ).apply(document);

  const endings = applyEndings(saved.lineEndings, document, { changes });

  return (
    actual.markdownLf === expected.toString() &&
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
