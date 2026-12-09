import { Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { CommittedRewrite } from "../../campaign/deletion/note-deletion-contract";
import { endingState } from "./editor-line-endings";

export function updateCommittedSource(view: EditorView, { snapshot, changes }: CommittedRewrite) {
  const state = view.state;

  if (state.sliceDoc() === snapshot.markdownLf) return;

  const update = state.update({
    changes: changes.map(({ fromUtf16: from, toUtf16: to, insertLf: insert }) => ({
      from,
      to,
      insert,
    })),
    annotations: Transaction.addToHistory.of(false),
    filter: false,
  });

  view.update([update]);

  return update.state.field(endingState).step;
}
