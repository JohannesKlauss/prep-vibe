import type { Result } from "@praha/byethrow";
import type { PfmDocument } from "../../authoring/pfm/pfm";
import type {
  NoteImageRef,
  NoteImageStore,
  NotePath,
  WorkspaceHandle,
} from "../../workspace/campaign-workspace";

export type PacketReadError =
  | { kind: "note-unreadable"; path: NotePath; message: string }
  | { kind: "cancelled" };

export type PacketSource = Readonly<{ title: string; document: PfmDocument }>;

export type PacketReads = Readonly<{
  workspace: WorkspaceHandle;
  readNote(path: NotePath): Result.ResultAsync<PacketSource, PacketReadError>;
  readImage(image: NoteImageRef): ReturnType<NoteImageStore["readNoteImage"]>;
}>;

export type PacketWarning = Readonly<{
  path: NotePath;
  kind: "image-unavailable" | "embed-unavailable";
  message: string;
}>;

export type PacketArtifact = Readonly<{
  suggestedFilename: string;
  pdf: Blob;
  warnings: readonly PacketWarning[];
}>;

export type PacketRenderError =
  | PacketReadError
  | { kind: "empty-packet" | "missing-title" }
  | { kind: "layout-failed" | "reference-failed"; message: string };
