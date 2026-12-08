import { Result } from "@praha/byethrow";
import { isolateHistory } from "@codemirror/commands";
import type { Campaign } from "../../workspace/campaign-workspace";
import { noteContext } from "../../writing/editor/editor-pfm-state";
import { planRoomParentChange, type RoomParentChange } from "./room-parent";
import { Decoration, WidgetType, type EditorView } from "@codemirror/view";

export type MountRoomParent = (target: HTMLElement) => () => void;

const cleanup = new WeakMap<HTMLElement, () => void>();

class RoomParentWidget extends WidgetType {
  constructor(private readonly mount: MountRoomParent) {
    super();
  }

  eq(other: RoomParentWidget) {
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

export function roomParentWidget(mount: MountRoomParent, position: number, afterTitle: boolean) {
  return Decoration.widget({
    widget: new RoomParentWidget(mount),
    block: true,
    side: afterTitle ? 1 : -1,
  }).range(position);
}

export function applyRoomParentChange(
  view: EditorView,
  campaign: Campaign,
  change: RoomParentChange,
) {
  const context = view.state.facet(noteContext);

  if (context && context.path !== change.room) return Result.fail("stale-source" as const);

  if (context && context.campaign.workspace !== campaign.workspace)
    return Result.fail("stale-source" as const);

  const decision = planRoomParentChange(view.state.sliceDoc(), campaign, change);

  if (Result.isFailure(decision)) return decision;
  const changes = view.state.changes(decision.value.changes);

  if (changes.empty) return Result.succeed({ changes });

  // The planner limits this transaction to the Room's hidden parent property.
  const expected = changes.apply(view.state.doc);
  view.dispatch({
    changes,
    annotations: isolateHistory.of("full"),
    userEvent: "input.room-parent",
    filter: false,
  });

  return view.state.doc.eq(expected)
    ? Result.succeed({ changes })
    : Result.fail("stale-source" as const);
}
