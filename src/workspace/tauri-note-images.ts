import { Result } from "@praha/byethrow";
import * as v from "valibot";
import {
  imageAssetName,
  notePath,
  workspaceHandle,
  type NoteImageStore,
} from "./campaign-workspace";
import { imageImportError, imageReadError } from "./note-image-store";
import type { InvokeCommand } from "./tauri-workspace";

const bytes = v.instance(ArrayBuffer);
const imageRef = v.object({ note: notePath, file: imageAssetName });
const importRequest = v.object({ workspace: workspaceHandle, note: notePath, bytes });
const readRequest = v.object({ workspace: workspaceHandle, image: imageRef });

const invalidRequest = {
  kind: "invalid-request",
  message: "Prep Vibe couldn’t identify that note image.",
} as const;

const importFailed = {
  kind: "write-failed",
  message: "Prep Vibe couldn’t confirm the image import. Try dropping the image again.",
} as const;

const readFailed = {
  kind: "read-failed",
  message: "Prep Vibe couldn’t read that image.",
} as const;

export function tauriNoteImages(invoke: InvokeCommand): NoteImageStore {
  return {
    async importNoteImage(input) {
      const request = v.safeParse(importRequest, input);

      if (!request.success) return Result.fail(invalidRequest);

      const { workspace, note, bytes } = request.output;

      try {
        const response = await invoke("import_note_image", bytes, {
          headers: { "x-workspace": workspace, "x-note": encodeURIComponent(note) },
        });

        const image = v.safeParse(imageRef, response);

        return image.success && image.output.note === note
          ? Result.succeed(image.output)
          : Result.fail(importFailed);
      } catch (reason) {
        const error = v.safeParse(imageImportError, reason);

        return Result.fail(error.success ? error.output : importFailed);
      }
    },
    async readNoteImage(input) {
      const request = v.safeParse(readRequest, input);

      if (!request.success) return Result.fail(invalidRequest);

      try {
        const response = await invoke("read_note_image", request.output);

        const image = v.safeParse(bytes, response);

        return image.success ? Result.succeed(image.output) : Result.fail(readFailed);
      } catch (reason) {
        const error = v.safeParse(imageReadError, reason);

        return Result.fail(error.success ? error.output : readFailed);
      }
    },
  };
}
