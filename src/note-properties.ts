import { Option } from "byenull";
import * as v from "valibot";
import { isMap, isScalar, parseDocument } from "yaml";
import type { Snapshot } from "./campaign-workspace";
import { readFrontmatter } from "./note-document";

export const noteType = v.picklist([
  "general",
  "session",
  "npc",
  "room",
  "location",
  "item",
  "faction",
]);

const yamlStringTag = v.optional(v.literal("tag:yaml.org,2002:str"));

export type NoteType = v.InferOutput<typeof noteType>;

export type NoteProperties = { type: NoteType };

const noteTypeLabels: Record<NoteType, string> = {
  general: "General",
  session: "Session",
  npc: "NPC",
  room: "Room",
  location: "Location",
  item: "Item",
  faction: "Faction",
};

function readYamlType(source: string): NoteType {
  const { contents, errors } = parseDocument(source);

  if (errors.length || !isMap(contents)) {
    return "general";
  }

  const value = contents.get("type", true);

  if (!isScalar(value) || !v.is(yamlStringTag, value.tag)) {
    return "general";
  }

  return v.is(noteType, value.value) ? value.value : "general";
}

export function parseNoteProperties(yamlFrontmatterLf: Option.Option<string>): NoteProperties {
  return {
    type: Option.isSome(yamlFrontmatterLf) ? readYamlType(yamlFrontmatterLf.value) : "general",
  };
}

export function notePropertiesFromSnapshot(snapshot: Pick<Snapshot, "markdownLf">): NoteProperties {
  const metadata = readFrontmatter(snapshot.markdownLf);

  return parseNoteProperties(
    Option.some(metadata?.format === "yaml" ? metadata.header : undefined),
  );
}

export function noteTypeLabel(type: NoteType): string | undefined {
  return type === "general" ? undefined : noteTypeLabels[type];
}
