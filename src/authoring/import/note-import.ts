import { Result } from "@praha/byethrow";
import type { Snapshot } from "../../workspace/campaign-workspace";
import { stageSourceChanges } from "../../drafts/source-edits";
import { NoteImportError, planNoteImport, type NoteFormat } from "./note-import-plan";

export { detectNoteFormat } from "../pfm/note-protection";

export { noteFormats, type NoteFormat } from "./note-import-plan";

export function prepareNote(snapshot: Snapshot, format: NoteFormat) {
  return Result.pipe(
    planNoteImport(snapshot.markdownLf, format),
    Result.andThen((plan) => {
      if (plan.kind === "already-marked") {
        return Result.succeed({ snapshot, preparation: undefined, notices: [] });
      }

      return Result.try({
        try: () => {
          const { markdownLf, lineEndings, step } = stageSourceChanges(snapshot, plan.changes);

          return {
            snapshot: { ...snapshot, markdownLf, lineEndings },
            preparation: step,
            notices: plan.notices,
          };
        },
        catch: (cause) => new NoteImportError({ reason: "staging-failed", cause }),
      });
    }),
  );
}
