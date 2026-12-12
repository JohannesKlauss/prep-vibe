import * as v from "valibot";
import {
  imageAssetName,
  noteTitleFromPath,
  type NoteImageRef,
  type NotePath,
} from "../../workspace/campaign-workspace";

function assetDirectory(note: NotePath) {
  return `${noteTitleFromPath(note)}.assets`;
}

export function formatImageDestination({ note, file }: NoteImageRef) {
  const directory = encodeURIComponent(assetDirectory(note)).replace(
    /[!'()*]/g,
    (character) => "%" + character.charCodeAt(0).toString(16).toUpperCase(),
  );

  return `${directory}/${file}`;
}

export function parseImageDestination(note: NotePath, src: string): NoteImageRef | undefined {
  if (/[#?]/.test(src)) return;

  const segments = src.replace(/^\.\//, "").split("/");

  if (segments.length !== 2) return;

  const [directory, filename] = segments;

  try {
    if (decodeURIComponent(directory).normalize() !== assetDirectory(note).normalize()) return;

    const file = v.safeParse(imageAssetName, decodeURIComponent(filename));

    if (file.success) return { note, file: file.output };
  } catch {
    return;
  }
}
