import { Facet, StateField, type ChangeSet, type EditorState } from "@codemirror/state";
import { projectPfm, type NoteContext, type PfmDocument } from "./pfm";

export const pfmDocument = StateField.define<PfmDocument>({
  create(state) {
    return projectPfm(state.sliceDoc(), requiredContext(state));
  },
  update(value, tr) {
    return tr.docChanged || tr.startState.facet(noteContext) !== tr.state.facet(noteContext)
      ? projectPfm(tr.newDoc.toString(), requiredContext(tr.state))
      : value;
  },
});

export const noteContext = Facet.define<NoteContext, NoteContext | undefined>({
  combine: (values) => values[0],
});

function requiredContext(state: EditorState) {
  const context = state.facet(noteContext);

  if (!context) {
    throw new Error("Missing campaign note context");
  }

  return context;
}

export function readPfmDocument(state: EditorState) {
  return state.field(pfmDocument);
}

export function readPfmProjection(state: EditorState) {
  return readPfmDocument(state).projection;
}

export function projectEditorChanges(state: EditorState, changes: ChangeSet) {
  return projectPfm(changes.apply(state.doc).toString(), requiredContext(state)).projection;
}

export function touchesHiddenText(state: EditorState, changes: ChangeSet) {
  const { protection } = readPfmDocument(state);
  let blocked = false;

  changes.iterChanges((from, to, _newFrom, _newTo, insert) => {
    blocked ||= protection.blocksEdit({ fromUtf16: from, toUtf16: to }, insert.line(1).length > 0);
  });

  return blocked;
}
