import type { StateField } from "@codemirror/state";
import { showTooltip, type Tooltip } from "@codemirror/view";

export function caretPicker<Value>(
  field: StateField<Value>,
  position: (value: Value) => number | undefined,
  create: Tooltip["create"],
) {
  return showTooltip.compute([field], (state) => {
    const pos = position(state.field(field));

    return pos === undefined ? null : { pos, create };
  });
}
