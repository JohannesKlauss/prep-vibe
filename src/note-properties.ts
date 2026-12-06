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

export type NoteProperties = { type: NoteType; parent?: string };

const noteTypeLabels: Record<NoteType, string> = {
  general: "General",
  session: "Session",
  npc: "NPC",
  room: "Room",
  location: "Location",
  item: "Item",
  faction: "Faction",
};

export function readYamlProperties(source: string) {
  const { contents, errors } = parseDocument(source, { keepSourceTokens: true });

  return !errors.length && isMap(contents) ? contents : undefined;
}

function readProperties(source: string): NoteProperties {
  const properties = readYamlProperties(source);
  const type = properties?.get("type", true);

  if (!isScalar(type) || !v.is(yamlStringTag, type.tag) || !v.is(noteType, type.value)) {
    return { type: "general" };
  }

  const parent = type.value === "room" && properties?.get("parent", true);

  if (!parent) return { type: type.value };

  const destination =
    isScalar(parent) && v.is(yamlStringTag, parent.tag) && v.is(v.string(), parent.value)
      ? parent.value
      : "";

  return { type: type.value, parent: destination };
}

export function parseNoteProperties(yamlFrontmatterLf: Option.Option<string>): NoteProperties {
  return Option.isSome(yamlFrontmatterLf)
    ? readProperties(yamlFrontmatterLf.value)
    : { type: "general" };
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
