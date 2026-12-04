import type { NoteContext, NoteLink } from "./pfm-tree";

function decodePath(path: string) {
  if (/%(?:2f|5c)|[:?]/i.test(path)) {
    return undefined;
  }

  try {
    const decoded = decodeURIComponent(path);

    return /^\s|^\/|[\\\p{Cc}]/u.test(decoded) ? undefined : decoded;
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

export function resolveNoteLink(context: NoteContext, destination: string): NoteLink {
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
