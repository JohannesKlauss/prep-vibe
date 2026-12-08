import { ChangeSet, Transaction, type EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { diffChars } from "diff";
import type { CommittedRewrite } from "../../campaign/deletion/note-deletion-contract";
import { endingState, restoreEndings } from "./editor-line-endings";

type SourceChange = { from: number; to: number; insert: string };

function changesToMatch(state: EditorState, markdownLf: string): SourceChange[] {
  const chunks = diffChars(state.sliceDoc(), markdownLf, { maxEditLength: 10_000 });

  if (!chunks) return [{ from: 0, to: state.doc.length, insert: markdownLf }];

  const changes: SourceChange[] = [];
  let at = 0;
  let pending: SourceChange | undefined;

  for (const { added, removed, value } of chunks) {
    if (!added && !removed) {
      at += value.length;
      pending = undefined;
      continue;
    }

    if (!pending) {
      pending = { from: at, to: at, insert: "" };
      changes.push(pending);
    }

    if (added) pending.insert += value;
    else {
      at += value.length;
      pending.to = at;
    }
  }

  return changes;
}

function applyRewrite(state: EditorState, rewrite: CommittedRewrite) {
  const ranges = rewrite.changes.map(({ fromUtf16, toUtf16, insertLf }) => ({
    from: fromUtf16,
    to: toUtf16,
    insert: insertLf,
  }));

  const { markdownLf } = rewrite.snapshot;

  if (ranges.every(({ to }) => to <= state.doc.length)) {
    const changes = ChangeSet.of(ranges, state.doc.length);

    if (changes.apply(state.doc).toString() === markdownLf) return changes;
  }

  return ChangeSet.of(changesToMatch(state, markdownLf), state.doc.length);
}

export function updateCommittedSource(view: EditorView, rewrite: CommittedRewrite) {
  const changes = applyRewrite(view.state, rewrite);

  const update = view.state.update({
    changes,
    effects: restoreEndings.of(rewrite.snapshot.lineEndings),
    annotations: Transaction.addToHistory.of(false),
    filter: false,
  });

  view.update([update]);

  return changes.empty ? undefined : update.state.field(endingState).step;
}
