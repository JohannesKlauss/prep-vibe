import { Result } from "@praha/byethrow";
import { isolateHistory } from "@codemirror/commands";
import type { Campaign } from "../../workspace/campaign-workspace";
import { noteContext } from "../../writing/editor/editor-pfm-state";
import { buildNoteHierarchy } from "./note-hierarchy";
import { planNoteParentChange, type NoteParentChange } from "./note-parent";
import { Decoration, WidgetType, type EditorView } from "@codemirror/view";

export type MountNoteParent = (target: HTMLElement) => () => void;

const cleanup = new WeakMap<HTMLElement, () => void>();

class NoteParentWidget extends WidgetType {
  constructor(private readonly mount: MountNoteParent) {
    super();
  }

  eq(other: NoteParentWidget) {
    return this.mount === other.mount;
  }

  toDOM(view: EditorView) {
    const host = view.dom.ownerDocument.createElement("div");
    host.className = "room-parent-widget";
    cleanup.set(host, this.mount(host));

    return host;
  }

  destroy(host: HTMLElement) {
    cleanup.get(host)?.();
    cleanup.delete(host);
  }
}

export function noteParentWidget(mount: MountNoteParent, position: number, afterTitle: boolean) {
  return Decoration.widget({
    widget: new NoteParentWidget(mount),
    block: true,
    side: afterTitle ? 1 : -1,
  }).range(position);
}

export function applyNoteParentChange(
  view: EditorView,
  campaign: Campaign,
  change: NoteParentChange,
) {
  const context = view.state.facet(noteContext);

  if (context?.campaign.workspace !== campaign.workspace)
    return Result.fail({ kind: "stale-source" } as const);

  const source = { path: context.path, markdownLf: view.state.sliceDoc() };
  const decision = planNoteParentChange(source, buildNoteHierarchy(campaign.notes), change);

  if (Result.isFailure(decision)) return decision;
  const changes = view.state.changes(decision.value.changes);

  if (changes.empty) return Result.succeed({ changes });

  const expected = changes.apply(view.state.doc);
  view.dispatch({
    changes,
    annotations: isolateHistory.of("full"),
    userEvent: "input.room-parent",
    filter: false,
  });

  return view.state.doc.eq(expected)
    ? Result.succeed({ changes })
    : Result.fail({ kind: "stale-source" } as const);
}
