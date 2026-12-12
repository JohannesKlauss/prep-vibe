import { EditorView } from "@codemirror/view";
import type { Text } from "@codemirror/state";
import { Result } from "@praha/byethrow";
import { formatImageDestination } from "../../campaign/images/image-destination";
import { escapePfmText } from "../../authoring/pfm/pfm-serialization";
import type { NoteImageStore, NotePath, WorkspaceHandle } from "../../workspace/campaign-workspace";
import { dispatchEditorChange } from "./editor-commands";
import { noteContext, readPfmDocument, touchesHiddenText } from "./editor-pfm-state";

type ImageDropOptions = {
  store: () => NoteImageStore;
  canDrop: (view: EditorView) => boolean;
  report: (message: string) => void;
};

type DropPoint = {
  doc: Text;
  workspace: WorkspaceHandle;
  note: NotePath;
  from: number;
};

const maxImageBytes = 10 * 1024 * 1024;

function captureDropPoint(view: EditorView, event: DragEvent): DropPoint | undefined {
  const context = view.state.facet(noteContext);

  if (!context) return;

  const { state } = view;
  const position = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
  const { visibleStart } = readPfmDocument(state).protection;

  return {
    doc: state.doc,
    workspace: context.campaign.workspace,
    note: context.path,
    from: Math.max(position, visibleStart),
  };
}

function matchesDropPoint(view: EditorView, point: DropPoint) {
  const context = view.state.facet(noteContext);

  return (
    view.dom.isConnected &&
    !view.dom.closest("[inert]") &&
    view.state.doc === point.doc &&
    context?.path === point.note &&
    context.campaign.workspace === point.workspace
  );
}

function insertImage(view: EditorView, from: number, text: string, report: (text: string) => void) {
  const state = view.state;
  const changes = state.changes({ from, insert: text });
  const end = from + text.length;
  const preview = readPfmDocument(state.update({ changes, filter: false }).state);
  const bindings = preview.readBindings();

  const hasImage =
    Result.isSuccess(bindings) &&
    bindings.value.some(
      ({ kind, range }) => kind === "image" && range.fromUtf16 === from && range.toUtf16 === end,
    );

  if (!hasImage || touchesHiddenText(state, changes)) {
    report("Drop the image in the note’s prose.");

    return;
  }

  view.focus();
  dispatchEditorChange(view, { changes, selection: { anchor: end, head: end } }, "input.drop");
}

export function editorImageDrop({ store, canDrop, report }: ImageDropOptions) {
  async function importImage(view: EditorView, file: File, point: DropPoint) {
    const { workspace, note, from } = point;
    const isCurrent = () => matchesDropPoint(view, point) && canDrop(view);

    try {
      const bytes = await file.arrayBuffer();

      if (!isCurrent()) return;

      const imported = await store().importNoteImage({ workspace, note, bytes });

      if (!isCurrent()) return;

      if (Result.isFailure(imported)) {
        report(imported.error.message);

        return;
      }

      const alt = escapePfmText(file.name.replace(/[\r\n]/g, " "));
      insertImage(view, from, `![${alt}](${formatImageDestination(imported.value)})`, report);
    } catch {
      if (isCurrent()) report("Prep Vibe couldn’t import that image.");
    }
  }

  return EditorView.domEventHandlers({
    dragover(event, view) {
      const transfer = event.dataTransfer;

      if (!transfer?.types.includes("Files")) return false;

      transfer.dropEffect = canDrop(view) ? "copy" : "none";

      return true;
    },
    drop(event, view) {
      const files = event.dataTransfer?.files;

      if (!files?.length) return false;

      if (!canDrop(view)) return true;

      if (files.length > 1) {
        report("Drop one image at a time.");

        return true;
      }

      const file = files[0];

      if (file.size > maxImageBytes) {
        report("Choose an image no larger than 10 MiB.");

        return true;
      }

      const point = captureDropPoint(view, event);

      if (point) void importImage(view, file, point);

      return true;
    },
  });
}
