import { ChangeSet, Transaction, type EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { diffSource } from "../../drafts/source-diff";
import type { CommittedRewrite } from "../../campaign/deletion/note-deletion-contract";
import { endingState, restoreEndings } from "./editor-line-endings";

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

  const fallback = diffSource(state.sliceDoc(), markdownLf) ?? [
    { from: 0, to: state.doc.length, insert: markdownLf },
  ];

  return ChangeSet.of(fallback, state.doc.length);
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
