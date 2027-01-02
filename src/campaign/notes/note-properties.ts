import { Option } from "byenull";
import * as v from "valibot";
import { isMap, isScalar, parseDocument } from "yaml";
import type { Campaign, NotePath, Snapshot } from "../../workspace/campaign-workspace";
import { readFrontmatter } from "./note-document";

export const noteType = v.picklist([
  "general",
  "session",
  "npc",
  "pc",
  "room",
  "location",
  "item",
  "faction",
]);

const yamlStringTag = v.optional(v.literal("tag:yaml.org,2002:str"));

export type NoteType = v.InferOutput<typeof noteType>;

const parentTypes = {
  room: "location",
  location: "location",
  faction: "faction",
} as const satisfies Partial<Record<NoteType, NoteType>>;

export type ParentableNoteType = keyof typeof parentTypes;

export type ParentNoteType = (typeof parentTypes)[ParentableNoteType];

export function canHaveParent(type: NoteType): type is ParentableNoteType {
  return Object.hasOwn(parentTypes, type);
}

export function parentTypeFor(type: NoteType | undefined): ParentNoteType | undefined {
  return type && canHaveParent(type) ? parentTypes[type] : undefined;
}

export type NoteProperties =
  | { type: ParentableNoteType; parent?: string }
  | { type: Exclude<NoteType, ParentableNoteType>; parent?: never };

const noteTypeLabels: Record<NoteType, string> = {
  general: "General",
  session: "Session",
  npc: "NPC",
  pc: "PC",
  room: "Room",
  location: "Location",
  item: "Item",
  faction: "Faction",
};

export function readYamlProperties(source: string) {
  const { contents, errors } = parseDocument(source, { keepSourceTokens: true });

  return !errors.length && isMap(contents) ? contents : undefined;
}

export type YamlNoteProperties = NonNullable<ReturnType<typeof readYamlProperties>>;

function noteYamlString(properties: YamlNoteProperties, key: string) {
  const node = properties.get(key, true);

  return isScalar(node) && v.is(yamlStringTag, node.tag) && v.is(v.string(), node.value)
    ? node.value
    : undefined;
}

export function readProperties(properties?: YamlNoteProperties): NoteProperties {
  if (!properties) return { type: "general" };

  const type = noteYamlString(properties, "type");

  if (!v.is(noteType, type)) return { type: "general" };

  if (!canHaveParent(type) || !properties.has("parent")) return { type };

  return { type, parent: noteYamlString(properties, "parent") ?? "" };
}

export function sameNoteProperties(left: NoteProperties, right: NoteProperties) {
  return left.type === right.type && left.parent === right.parent;
}

export function withNoteProperties(
  campaign: Campaign | undefined,
  path: NotePath,
  properties: NoteProperties,
) {
  const entry = campaign?.notes.find((note) => note.path === path);

  if (!campaign || !entry) return campaign;

  return sameNoteProperties(entry.properties, properties)
    ? campaign
    : {
        ...campaign,
        notes: campaign.notes.map((note) => (note === entry ? { ...note, properties } : note)),
      };
}

export function parseNoteProperties(yamlFrontmatterLf: Option.Option<string>): NoteProperties {
  return Option.isSome(yamlFrontmatterLf)
    ? readProperties(readYamlProperties(yamlFrontmatterLf.value))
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
