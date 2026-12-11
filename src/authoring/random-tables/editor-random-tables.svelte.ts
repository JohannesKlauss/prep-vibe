import { isolateHistory } from "@codemirror/commands";
import { StateField, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { Result } from "@praha/byethrow";
import { mount, unmount } from "svelte";
import { Option } from "byenull";
import { readPfmProjection } from "../../writing/editor/editor-pfm-state";
import type { RandomTableDirective, SourceRange } from "../pfm/pfm-tree";
import RandomTableEditor from "./RandomTableEditor.svelte";
import { setRandomTableLayout, type RandomTable } from "./random-table";
import { randomTableSource } from "./random-table-markdown";

type CanEdit = (view: EditorView) => boolean;

type MountedTable = {
  component: ReturnType<typeof RandomTableEditor>;
  size: ResizeObserver;
  update: (next: RandomTableWidget) => void;
};

const mounted = new WeakMap<HTMLElement, MountedTable>();

class RandomTableWidget extends WidgetType {
  constructor(
    private readonly range: SourceRange,
    private readonly source: string,
    private readonly value: RandomTableDirective,
    private readonly canEdit: CanEdit,
  ) {
    super();
  }

  eq(other: RandomTableWidget) {
    return this.range.fromUtf16 === other.range.fromUtf16 && this.source === other.source;
  }

  private replace(view: EditorView, target: SourceRange, insert: string) {
    const { state } = view;
    const { fromUtf16: from, toUtf16: to } = target;

    if (
      !this.canEdit(view) ||
      state.sliceDoc(this.range.fromUtf16, this.range.toUtf16) !== this.source
    ) {
      return false;
    }

    if (state.sliceDoc(from, to) === insert) return true;

    const changes = state.changes({ from, to, insert });
    const expected = changes.apply(state.doc);

    view.dispatch({
      changes,
      annotations: isolateHistory.of("full"),
      userEvent: "input.random-table",
    });

    return view.state.doc.eq(expected);
  }

  private save(view: EditorView, table: RandomTable) {
    const saved = this.replace(view, this.range, randomTableSource(table));

    if (saved) view.focus();

    return saved;
  }

  private setLayout(view: EditorView, columns: number) {
    if (this.value.state !== "complete" || this.value.table.columns === columns) return;

    const next = setRandomTableLayout(this.value.table, columns);

    if (Result.isSuccess(next)) this.replace(view, this.value.layout, String(next.value.columns));
  }

  private removeStarter(view: EditorView) {
    if (this.value.state === "starter" && this.replace(view, this.range, "")) view.focus();
  }

  toDOM(view: EditorView) {
    const host = view.dom.ownerDocument.createElement("div");
    let current = $state.raw<RandomTableWidget>(this);

    host.style.whiteSpace = "normal";

    const component = mount(RandomTableEditor, {
      target: host,
      props: {
        get table() {
          return current.value.state === "complete" ? current.value.table : undefined;
        },
        save: (table: RandomTable) => current.save(view, table),
        setLayout: (columns: number) => current.setLayout(view, columns),
        removeStarter: () => current.removeStarter(view),
      },
    });

    const size = new ResizeObserver(() => view.requestMeasure());
    size.observe(host);

    mounted.set(host, { component, size, update: (next) => (current = next) });

    return host;
  }

  private sourceWithoutLayout() {
    if (this.value.state === "starter") return this.source;

    const { fromUtf16, toUtf16 } = this.value.layout;
    const offset = this.range.fromUtf16;

    return this.source.slice(0, fromUtf16 - offset) + this.source.slice(toUtf16 - offset);
  }

  updateDOM(host: HTMLElement, _view: EditorView, previous: this) {
    const existing = mounted.get(host);

    if (!existing || this.value.state !== previous.value.state) return false;

    if (this.sourceWithoutLayout() !== previous.sourceWithoutLayout()) return false;

    existing.update(this);

    return true;
  }

  destroy(host: HTMLElement) {
    const instance = mounted.get(host);

    if (instance) {
      instance.size.disconnect();
      void unmount(instance.component);
    }
  }
}

export function editorRandomTables(canEdit: CanEdit) {
  function decorations(state: EditorState) {
    return Decoration.set(
      readPfmProjection(state).directives.flatMap(({ value, range, closing }) => {
        if (value.kind !== "random-table" || Option.isNone(closing)) return [];

        const from = range.fromUtf16;
        const to = closing.value.toUtf16;
        const source = state.sliceDoc(from, to);

        const widget = new RandomTableWidget(
          { fromUtf16: from, toUtf16: to },
          source,
          value,
          canEdit,
        );

        return [Decoration.replace({ widget, block: true }).range(from, to)];
      }),
      true,
    );
  }

  const field = StateField.define({
    create: decorations,
    update: (value, transaction) =>
      transaction.docChanged ? decorations(transaction.state) : value,
    provide: (field) => EditorView.decorations.from(field),
  });

  return [field, EditorView.atomicRanges.of((view) => view.state.field(field))];
}
