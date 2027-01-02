import { isolateHistory } from "@codemirror/commands";
import {
  ChangeSet,
  EditorSelection,
  Transaction,
  type ChangeSpec,
  type Compartment,
  type EditorState,
} from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Result } from "@praha/byethrow";
import type {
  TypedCreatePlan,
  EditStep,
  RangeEdit,
  NoteEntry,
} from "../../workspace/campaign-workspace";
import { isHistoryTransaction, replaceSelectedText } from "./editor-commands";
import { endingState, suppliedEndings } from "./editor-line-endings";
import { blockedEdit } from "./editor-projection";
import { noteContext, projectEditorChanges, touchesHiddenText } from "./editor-pfm-state";
import { planLinkedNote, type ActiveQuery } from "../../campaign/creation/note-creation";
import type { NoteType } from "../../campaign/notes/note-properties";
import {
  clearPicker,
  pickerMessage,
  suspendPicker,
} from "../../campaign/creation/note-type-picker.svelte";
import type { NoteContext } from "../../authoring/pfm/pfm";
import { authorNoteLink } from "../../authoring/note-links/author-note-link";
import type { ParentHistoryBlock } from "../../campaign/note-parents/note-parent";

type Composition = {
  start: EditorState;
  changes: ChangeSet;
  committed: boolean;
};

export type CreatedLink = { plan: TypedCreatePlan; context: NoteContext };

type Creation = {
  start: EditorState;
  later: Transaction[];
  result?: { link: CreatedLink | undefined };
};

export type BlockedEditReason = ParentHistoryBlock;

type TransactionCallbacks = {
  onEdit: (step: EditStep, status: "pending" | "saved") => void;
  onCreate: (plan: TypedCreatePlan) => Promise<CreatedLink | undefined>;
  onBlockedEdit: (reason?: BlockedEditReason) => void;
  parentHistoryBlock: (transaction: Transaction) => ParentHistoryBlock | undefined;
  canEdit: () => boolean;
  canAnchor: () => boolean;
  onInputStateChange: (view: EditorView) => void;
};

function committedComposition(staged: Composition, current: EditorState) {
  if (!staged.committed || staged.changes.empty) return;

  const { main, ranges } = staged.start.selection;

  if (ranges.length > 1 && ranges.every((range) => !range.empty)) {
    const from = staged.changes.mapPos(main.from, -1);
    const to = staged.changes.mapPos(main.to, 1);

    return replaceSelectedText(staged.start, current.sliceDoc(from, to));
  }

  const changes: ChangeSpec[] = [];

  staged.changes.iterChanges((from, to, _newFrom, _newTo, insert) => {
    if (staged.start.sliceDoc(from, to) !== insert.toString()) {
      changes.push({ from, to, insert });
    }
  });

  if (changes.length && !current.doc.eq(staged.start.doc)) {
    return { changes, selection: current.selection };
  }
}

function replaceEditorState(view: EditorView, state: EditorState) {
  const { scrollLeft, scrollTop } = view.scrollDOM;
  view.setState(state);
  view.scrollDOM.scrollLeft = scrollLeft;
  view.scrollDOM.scrollTop = scrollTop;
}

function rendersCreatedLink(state: EditorState, edit: RangeEdit) {
  const { fromUtf16: from, toUtf16: to, insertLf: insert } = edit;
  const changes = state.changes({ from, to, insert });

  if (touchesHiddenText(state, changes)) {
    return false;
  }

  return projectEditorChanges(state, changes).inline.some(
    (span) =>
      span.kind === "link" &&
      span.range.fromUtf16 === from &&
      span.range.toUtf16 === from + insert.length,
  );
}

function editStep(tr: Transaction) {
  return tr.docChanged ? tr.state.field(endingState).step : undefined;
}

function rebaseAfterLink(link: Transaction, later: readonly Transaction[]) {
  let next = link.state;
  let patch = link.changes;
  let firstLaterEdit = true;

  // CodeMirror maps both sides of each change so later input lands after the link.
  const rebased = later.map((tr) => {
    const changes = tr.changes.map(patch);
    patch = patch.map(tr.changes, true);

    const endings = editStep(tr)?.changes.flatMap((change) => change.lineEndings);
    const isolateFirst = firstLaterEdit && !changes.empty;
    const isolation = tr.annotation(isolateHistory) ?? (isolateFirst ? "before" : undefined);

    const updated = next.update({
      changes,
      selection: tr.newSelection.map(patch, 1),
      annotations: [
        ...(endings ? [suppliedEndings.of(endings)] : []),
        ...(isolation ? [isolateHistory.of(isolation)] : []),
      ],
      userEvent: tr.annotation(Transaction.userEvent),
      filter: false,
    });

    next = updated.state;
    firstLaterEdit &&= changes.empty;

    return updated;
  });

  return { next, rebased };
}

function updateTransactions(target: EditorView, transactions: readonly Transaction[]) {
  const last = transactions.at(-1);

  if (!last?.docChanged || isHistoryTransaction(last)) {
    target.update(transactions);

    return;
  }

  if (last.startState.selection.map(last.changes, 1).eq(last.newSelection)) {
    target.update(transactions);

    return;
  }

  // History otherwise infers the Redo selection by mapping the pre-edit range.
  target.update([...transactions, last.state.update({ selection: last.newSelection })]);
}

function commitComposition(view: EditorView, staged: Composition) {
  if (view.state.doc.eq(staged.start.doc) && staged.changes.empty) return;

  const edit = committedComposition(staged, view.state);

  const committed =
    edit &&
    staged.start.update({
      ...edit,
      annotations: isolateHistory.of("full"),
      userEvent: "input.type.compose.start",
    });

  replaceEditorState(view, staged.start);

  if (committed) updateTransactions(view, [committed]);

  return committed;
}

function recordCompositionTransaction(composition: Composition, tr: Transaction) {
  if (tr.docChanged) {
    composition.changes = composition.changes.compose(tr.changes);
  }
}

function recordCreationTransaction(creation: Creation, tr: Transaction) {
  if (tr.docChanged || tr.selection) {
    creation.later.push(tr);
  }
}

export function editorTransactions(
  initialContext: NoteContext,
  contextSlot: Compartment,
  callbacks: TransactionCallbacks,
) {
  let composition: Composition | undefined;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let creation: Creation | undefined;

  function recordEdit(tr: Transaction) {
    const step = editStep(tr);

    if (step) {
      callbacks.onEdit(step, "pending");
    }
  }

  function applyCreatedLink(view: EditorView, pending: Creation, link: CreatedLink) {
    const { start, later } = pending;
    const { linkEdit } = link.plan;
    const { fromUtf16: from, toUtf16: to, insertLf: insert } = linkEdit;

    const transaction = start.update({
      changes: { from, to, insert },
      selection: { anchor: from + insert.length },
      effects: [clearPicker.of(null), contextSlot.reconfigure(noteContext.of(link.context))],
      annotations: isolateHistory.of("full"),
      userEvent: "input.link",
      filter: false,
    });

    const { next, rebased } = rebaseAfterLink(transaction, later);

    replaceEditorState(view, next);
    view.dispatch({ effects: EditorView.scrollIntoView(next.selection.main) });
    callbacks.onEdit({ changes: [linkEdit] }, "saved");
    rebased.forEach(recordEdit);
  }

  function finishCreation(view: EditorView) {
    if (!creation?.result || composition) {
      return;
    }

    const pending = creation;
    const { link } = creation.result;
    creation = undefined;

    if (link) {
      applyCreatedLink(view, pending, link);

      return;
    }

    view.dispatch({
      effects:
        view.root.activeElement === view.contentDOM
          ? suspendPicker.of(false)
          : clearPicker.of(null),
    });
    pending.later.forEach(recordEdit);
  }

  function canFormat(target: EditorView) {
    return !composition && !target.composing && callbacks.canEdit();
  }

  function startCreation(view: EditorView, query: ActiveQuery, type: NoteType) {
    if (creation || composition) {
      return;
    }

    if (!callbacks.canEdit()) {
      return;
    }

    const start = view.state;
    const { campaign, path } = start.facet(noteContext) ?? initialContext;

    if (!start.selection.main.eq(EditorSelection.cursor(query.toUtf16))) {
      return;
    }

    const plan = planLinkedNote({ path, markdownLf: start.sliceDoc() }, query, type, campaign);

    if (Result.isFailure(plan)) {
      return;
    }

    if (!rendersCreatedLink(start, plan.value.linkEdit)) {
      view.dispatch({
        effects: pickerMessage.of("Choose a place in the note’s prose for this link."),
      });

      return;
    }

    const pending: Creation = { start, later: [] };
    creation = pending;
    view.dispatch({ effects: suspendPicker.of(true) });
    void callbacks.onCreate(plan.value).then((link) => {
      if (creation === pending) {
        pending.result = { link };
        finishCreation(view);
      }
    });
  }

  function linkExisting(view: EditorView, query: ActiveQuery, note: NoteEntry) {
    if (creation || !canFormat(view)) return;

    const state = view.state;
    const context = state.facet(noteContext) ?? initialContext;

    if (!state.selection.main.eq(EditorSelection.cursor(query.toUtf16))) return;

    if (state.sliceDoc(query.fromUtf16, query.toUtf16) !== `@${query.title}`) return;

    const { linkEdit } = authorNoteLink(context.path, note, query);

    if (!rendersCreatedLink(state, linkEdit)) {
      view.dispatch({
        effects: pickerMessage.of("Choose a place in the note’s prose for this link."),
      });

      return;
    }

    view.dispatch({
      changes: { from: linkEdit.fromUtf16, to: linkEdit.toUtf16, insert: linkEdit.insertLf },
      selection: { anchor: linkEdit.fromUtf16 + linkEdit.insertLf.length },
      effects: clearPicker.of(null),
      annotations: isolateHistory.of("full"),
      userEvent: "input.link",
    });
  }

  function trackTransaction(tr: Transaction) {
    if (tr.effects.some((effect) => effect.is(blockedEdit))) {
      callbacks.onBlockedEdit();
    }

    if (composition) {
      recordCompositionTransaction(composition, tr);
    } else if (creation) {
      recordCreationTransaction(creation, tr);
    } else {
      recordEdit(tr);
    }
  }

  function canApplyTransaction(tr: Transaction) {
    if (!tr.docChanged) {
      return true;
    }

    const managedEdit = tr.isUserEvent("input.embed-anchor") || tr.isUserEvent("input.room-parent");

    return managedEdit ? callbacks.canAnchor() : callbacks.canEdit();
  }

  function blockedParentHistory(transactions: readonly Transaction[]) {
    for (const transaction of transactions.filter(isHistoryTransaction)) {
      const reason = callbacks.parentHistoryBlock(transaction);

      if (reason) return reason;
    }
  }

  function dispatch(transactions: readonly Transaction[], target: EditorView) {
    // The pending request owns the next history entry. Undo and Redo resume
    // when the link or retained query is back in the live history.
    if (creation && transactions.some(isHistoryTransaction)) {
      return;
    }

    if (!transactions.every(canApplyTransaction)) {
      return;
    }

    const blocked = blockedParentHistory(transactions);

    if (blocked) {
      callbacks.onBlockedEdit(blocked);

      return;
    }

    if (composition) {
      target.update(transactions);
    } else {
      updateTransactions(target, transactions);
    }

    transactions.forEach(trackTransaction);
  }

  function settle(view: EditorView) {
    settleTimer = undefined;
    const staged = composition;
    composition = undefined;
    callbacks.onInputStateChange(view);

    if (!staged) {
      return;
    }

    const committed = commitComposition(view, staged);

    // Record input the editor accepted before settlement, even if saving is now blocked.
    if (committed) trackTransaction(committed);

    finishCreation(view);
  }

  function scheduleSettle(view: EditorView) {
    clearTimeout(settleTimer);
    // WebKit can deliver the final DOM mutation after compositionend.
    settleTimer = setTimeout(() => settle(view));
  }

  function watchComposition(view: EditorView) {
    const listeners = new AbortController();
    const { signal } = listeners;
    view.contentDOM.addEventListener(
      "compositionstart",
      () => {
        if (settleTimer !== undefined) {
          clearTimeout(settleTimer);
          settleTimer = undefined;
          settle(view);
        }

        composition = {
          start: view.state,
          changes: ChangeSet.empty(view.state.doc.length),
          committed: false,
        };
        callbacks.onInputStateChange(view);
      },
      { capture: true, signal },
    );
    view.contentDOM.addEventListener(
      "compositionend",
      (event) => {
        if (composition) {
          composition.committed = event.data !== "";
          scheduleSettle(view);
        }
      },
      { capture: true, signal },
    );
    view.contentDOM.addEventListener(
      "beforeinput",
      (event) => {
        const committedText = !event.isComposing && event.inputType === "insertText";

        if (composition && committedText) {
          composition.committed = true;
          scheduleSettle(view);
        }
      },
      { capture: true, signal },
    );
    view.contentDOM.addEventListener(
      "blur",
      () => {
        if (composition) {
          scheduleSettle(view);
        }
      },
      { signal },
    );

    return () => {
      listeners.abort();
      creation = undefined;
      clearTimeout(settleTimer);
    };
  }

  return {
    dispatch,
    startCreation,
    linkExisting,
    watchComposition,
    canFormat,
    acceptsNavigation: (view: EditorView) => !composition && !view.composing && !creation,
    isComposing: () => composition !== undefined,
    isCreating: () => creation !== undefined,
  };
}
