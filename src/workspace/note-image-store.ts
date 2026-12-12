import type { Result } from "@praha/byethrow";
import * as v from "valibot";
import type { NotePath, WorkspaceHandle } from "./campaign-workspace";

export const imageAssetName = v.pipe(
  v.string(),
  v.regex(/^[\da-f]{64}\.(?:png|jpg|gif|webp)$/),
  v.brand("ImageAssetName"),
);

export type ImageAssetName = v.InferOutput<typeof imageAssetName>;

export type NoteImageRef = Readonly<{ note: NotePath; file: ImageAssetName }>;

export interface NoteImageStore {
  importNoteImage(input: {
    workspace: WorkspaceHandle;
    note: NotePath;
    bytes: ArrayBuffer;
  }): Result.ResultAsync<NoteImageRef, ImageImportError>;
  readNoteImage(input: {
    workspace: WorkspaceHandle;
    image: NoteImageRef;
  }): Result.ResultAsync<ArrayBuffer, ImageReadError>;
}

const sharedImageErrors = ["invalid-request", "note-unavailable", "asset-collision"] as const;

export const imageImportError = v.object({
  kind: v.picklist([...sharedImageErrors, "invalid-image", "image-too-large", "write-failed"]),
  message: v.string(),
});

export const imageReadError = v.object({
  kind: v.picklist([...sharedImageErrors, "invalid-image", "image-too-large", "read-failed"]),
  message: v.string(),
});

export type ImageImportError = v.InferOutput<typeof imageImportError>;

export type ImageReadError = v.InferOutput<typeof imageReadError>;
