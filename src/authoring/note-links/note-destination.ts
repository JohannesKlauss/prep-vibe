import * as v from "valibot";
import {
  markdownDestination,
  notePath,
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

function relativePath(from: NotePath, to: string) {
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

function destinationParts(destination: string) {
  const hash = destination.indexOf("#");

  return hash < 0
    ? { rawPath: destination, fragment: "" }
    : { rawPath: destination.slice(0, hash), fragment: destination.slice(hash + 1) };
}

function resolveRelativeDestination(
  from: NotePath,
  { rawPath, fragment }: ReturnType<typeof destinationParts>,
) {
  const decoded = decodePath(rawPath);

  if (decoded === undefined) return undefined;

  const path = relativePath(from, decoded);

  return path === undefined ? undefined : { path, fragment };
}

type NoteLinkDataAttributes = {
  "data-note-path"?: NotePath;
  "data-note-fragment"?: string;
  "data-note-missing"?: "";
};

export function noteLinkDataAttributes(
  from: NotePath | undefined,
  link: NoteLink,
): NoteLinkDataAttributes {
  if (link.kind === "campaign-note") {
    return { "data-note-path": link.path, "data-note-fragment": link.fragment };
  }

  if (!from || !link.destination) return {};

  const target = resolveRelativeDestination(from, destinationParts(link.destination));

  return v.is(notePath, target?.path) ? { "data-note-missing": "" } : {};
}

function resolveLink(
  from: NotePath,
  destination: string,
  findPath: (path: string) => NotePath | undefined,
): NoteLink {
  const inert: NoteLink = { kind: "inert", destination };

  if (!destination) return inert;

  const target = resolveRelativeDestination(from, destinationParts(destination));

  if (!target) return inert;

  const path = findPath(target.path);

  return path ? { kind: "campaign-note", path, fragment: target.fragment } : inert;
}

export function resolveNoteLink(
  context: { campaign: Pick<Campaign, "notes">; path: NotePath },
  destination: string,
): NoteLink {
  const { notes } = context.campaign;

  return resolveLink(context.path, destination, (path) => {
    const normalized = path.normalize();

    return (
      notes.find((note) => note.path === path) ??
      notes.find((note) => note.path.normalize() === normalized)
    )?.path;
  });
}

export function indexNoteLinks(notes: Campaign["notes"]) {
  const exact = new Map<string, NotePath>();
  const normalized = new Map<string, NotePath>();

  for (const { path } of notes) {
    exact.set(path, path);
    const key = path.normalize();

    if (!normalized.has(key)) normalized.set(key, path);
  }

  return (from: NotePath, destination: string) =>
    resolveLink(from, destination, (path) => exact.get(path) ?? normalized.get(path.normalize()));
}
