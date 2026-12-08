import {
  Facet,
  StateField,
  type ChangeSet,
  type EditorState,
  type Transaction,
} from "@codemirror/state";
import { projectPfm, type NoteContext, type PfmDocument } from "../../authoring/pfm/pfm";
import {
  intersects,
  range,
  visibleInlineEnd,
  visibleInlineStart,
  type InlineSpan,
  type PfmProjection,
  type SourceRange,
} from "../../authoring/pfm/pfm-tree";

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

function leavesEmptyLink(projection: PfmProjection, span: InlineSpan, deletion: SourceRange) {
  if (span.kind !== "link") {
    return false;
  }

  const { content, range } = span;
  const { fromUtf16: from, toUtf16: to } = deletion;
  const leavesMarkup = range.fromUtf16 < from || to < range.toUtf16;

  if (!leavesMarkup || !intersects(content, deletion)) {
    return false;
  }

  return (
    from <= visibleInlineStart(projection, content) && visibleInlineEnd(projection, content) <= to
  );
}

export function completeLinkDeletions(tr: Transaction) {
  if (!tr.isUserEvent("delete")) {
    return tr;
  }

  const { startState } = tr;
  const projection = readPfmProjection(startState);
  const linkDeletions: { from: number; to: number }[] = [];

  tr.changes.iterChanges((from, to, _newFrom, _newTo, insert) => {
    if (insert.length) {
      return;
    }

    const deletion = range(from, to);

    for (const span of projection.inline) {
      if (leavesEmptyLink(projection, span, deletion)) {
        linkDeletions.push({ from: span.range.fromUtf16, to: span.range.toUtf16 });
      }
    }
  });

  return linkDeletions.length
    ? startState.update(tr, { changes: linkDeletions, filter: false })
    : tr;
}

export function touchesHiddenText(state: EditorState, changes: ChangeSet) {
  const { protection } = readPfmDocument(state);
  let blocked = false;

  changes.iterChanges((from, to, _newFrom, _newTo, insert) => {
    blocked ||= protection.blocksEdit({ fromUtf16: from, toUtf16: to }, insert.line(1).length > 0);
  });

  return blocked;
}
