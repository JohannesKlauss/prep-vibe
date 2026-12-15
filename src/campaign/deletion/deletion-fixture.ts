import * as v from "valibot";
import {
  defaultCreateDirectories,
  notePath,
  revision,
  workspaceHandle,
  type Campaign,
  type Snapshot,
} from "../../workspace/campaign-workspace";
import { notePropertiesFromSnapshot } from "../notes/note-properties";

export function deletionFixture(files: Record<string, string>) {
  const sources: Snapshot[] = Object.entries(files).map(([path, markdownLf]) => ({
    path: v.parse(notePath, path),
    revision: v.parse(revision, "a".repeat(64)),
    markdownLf,
    lineEndings: markdownLf
      .split("\n")
      .slice(1)
      .map(() => "lf"),
  }));

  const campaign: Campaign = {
    workspace: v.parse(workspaceHandle, "dc4b7870-49d5-40c6-ad36-f38bd7569855"),
    notes: sources.map((source) => ({
      path: source.path,
      title: "Same title",
      properties: notePropertiesFromSnapshot(source),
    })),
    pdfs: [],
    createDirectories: defaultCreateDirectories,
  };

  return { campaign, sources, target: sources[0].path };
}
