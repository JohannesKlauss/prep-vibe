import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import * as v from "valibot";
import {
  notePath,
  revision,
  workspaceHandle,
  type Campaign,
  type CampaignWorkspace,
  type OpenOutcome,
} from "../src/campaign-workspace";
import { leadingTitle } from "../src/note-document";
import custodian from "./fixtures/glass-station/NPCs/Relay Custodian.md?raw";
import portability from "./fixtures/glass-station/Notes/Portability Exercise.md?raw";
import gallery from "./fixtures/glass-station/Rooms/The Relay Gallery.md?raw";
import session from "./fixtures/glass-station/Sessions/Signal at Glass Station.md?raw";

const notes = new Map([
  ["NPCs/Relay Custodian.md", custodian],
  ["Notes/Portability Exercise.md", portability],
  ["Rooms/The Relay Gallery.md", gallery],
  ["Sessions/Signal at Glass Station.md", session],
]);

const campaign: Campaign = {
  workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
  notes: Array.from(notes, ([filename, markdownLf]) => ({
    path: v.parse(notePath, filename),
    title: leadingTitle(markdownLf) ?? filename.slice(filename.lastIndexOf("/") + 1, -3),
  })),
};

export function glassStationWorkspace(
  restore: OpenOutcome = Result.succeed(Option.some(campaign)),
): CampaignWorkspace {
  return {
    async openLast() {
      return restore;
    },
    async chooseAndOpen() {
      return Option.isSome(Result.unwrap(restore, Option.none()))
        ? Result.succeed(Option.none())
        : Result.succeed(Option.some(campaign));
    },
    async readNote(workspace, path) {
      const markdownLf = notes.get(path);

      if (workspace !== campaign.workspace || markdownLf === undefined) {
        return Result.fail({ kind: "note-unavailable", message: "That note is unavailable." });
      }

      return Result.succeed({
        path,
        revision: v.parse(revision, "a".repeat(64)),
        markdownLf,
        lineEndings: Array.from(markdownLf.matchAll(/\n/g), () => "lf"),
      });
    },
  };
}

export const glassStationNotes = campaign.notes;
