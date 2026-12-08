import * as v from "valibot";
import {
  markdownDestination,
  type Campaign,
  type MarkdownDestination,
  type NotePath,
} from "../../workspace/campaign-workspace";

export type NoteLink =
  | { kind: "campaign-note"; path: NotePath; fragment: string }
  | { kind: "inert"; destination: string };

function encodeSegment(segment: string) {
  return encodeURIComponent(segment).replace(
    /[!'()*]/g,
    (character) => "%" + character.charCodeAt(0).toString(16).toUpperCase(),
  );
}

export function relativeNoteDestination(host: NotePath, path: NotePath): MarkdownDestination {
  const from = host.split("/").slice(0, -1);
  const to = path.split("/");
  let common = 0;

  while (common < from.length && from[common] === to[common]) {
    common += 1;
  }

  const relative =
    "../".repeat(from.length - common) + to.slice(common).map(encodeSegment).join("/");

  return v.parse(markdownDestination, relative);
}

function decodePath(path: string) {
  if (/^\s|%(?:2f|5c)|[:?]/i.test(path)) {
    return undefined;
  }

  try {
    const decoded = decodeURIComponent(path);

    return /^\/|[\\\p{Cc}]/u.test(decoded) ? undefined : decoded;
  } catch {
    return undefined;
  }
}

function relativePath(from: string, to: string) {
  if (!to) {
    return from;
  }

  const parts = from.split("/");
  parts.pop();

  for (const part of to.split("/")) {
    if (!part || part === ".") {
      continue;
    }

    if (part !== "..") {
      parts.push(part);
      continue;
    }

    if (!parts.pop()) {
      return undefined;
    }
  }

  return parts.join("/");
}

export function resolveNoteLink(
  context: { campaign: Pick<Campaign, "notes">; path: NotePath },
  destination: string,
): NoteLink {
  const inert: NoteLink = { kind: "inert", destination };
  const hash = destination.indexOf("#");
  const rawPath = hash < 0 ? destination : destination.slice(0, hash);
  const decoded = decodePath(rawPath);

  if (decoded === undefined) {
    return inert;
  }

  if (decoded === "" && hash < 0) {
    return inert;
  }

  const path = relativePath(context.path, decoded);

  if (path === undefined) {
    return inert;
  }

  const normalized = path.normalize();

  const entry =
    context.campaign.notes.find((note) => note.path === path) ??
    context.campaign.notes.find((note) => note.path.normalize() === normalized);

  const fragment = hash < 0 ? "" : destination.slice(hash + 1);

  return entry ? { kind: "campaign-note", path: entry.path, fragment } : inert;
}
