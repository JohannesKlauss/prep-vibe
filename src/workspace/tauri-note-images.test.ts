import { expect, test, vi } from "vitest";
import * as v from "valibot";
import { imageAssetName, notePath, workspaceHandle } from "./campaign-workspace";
import { createCampaignWorkspace, type InvokeCommand } from "./tauri-workspace";

const workspace = v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e");
const note = v.parse(notePath, "Rooms/Étage (east).md");
const file = v.parse(imageAssetName, "a".repeat(64) + ".png");
const bytes = Uint8Array.of(1, 2, 3).buffer;

test("sends the bytes and note identity and accepts an image for that note", async () => {
  const image = { note, file };
  const invoke = vi.fn<InvokeCommand>().mockResolvedValue(image);
  const api = createCampaignWorkspace(invoke);

  expect(await api.importNoteImage({ workspace, note, bytes })).toBeSuccess((value) =>
    expect(value).toEqual(image),
  );
  expect(invoke.mock.calls).toEqual([
    [
      "import_note_image",
      bytes,
      { headers: { "x-workspace": workspace, "x-note": encodeURIComponent(note) } },
    ],
  ]);

  for (const malformed of [
    { ...image, note: "Other.md" },
    { ...image, file: "photo.png" },
  ]) {
    invoke.mockResolvedValueOnce(malformed);
    expect(await api.importNoteImage({ workspace, note, bytes })).toBeFailure((error) =>
      expect(error.kind).toBe("write-failed"),
    );
  }
});

test("validates the image reference and returns only a binary reading result", async () => {
  const image = { note, file };
  const invoke = vi.fn<InvokeCommand>().mockResolvedValue(bytes);
  const api = createCampaignWorkspace(invoke);

  expect(await api.readNoteImage({ workspace, image })).toBeSuccess((value) =>
    expect(value).toBe(bytes),
  );
  expect(invoke.mock.calls).toEqual([["read_note_image", { workspace, image }]]);

  invoke.mockResolvedValueOnce([1, 2, 3]);
  expect(await api.readNoteImage({ workspace, image })).toBeFailure((error) =>
    expect(error.kind).toBe("read-failed"),
  );
});

test("preserves typed native rejections", async () => {
  const invoke = vi.fn();
  const api = createCampaignWorkspace(invoke);
  const collision = { kind: "asset-collision", message: "Sidecar occupied." };
  const unavailable = { kind: "note-unavailable", message: "Missing note." };

  invoke.mockRejectedValueOnce(collision);
  expect(await api.importNoteImage({ workspace, note, bytes })).toBeFailure((error) =>
    expect(error).toEqual(collision),
  );

  invoke.mockRejectedValueOnce(unavailable);
  expect(await api.readNoteImage({ workspace, image: { note, file } })).toBeFailure((error) =>
    expect(error).toEqual(unavailable),
  );
});

test("rejects malformed image requests before contacting Tauri", async () => {
  const invoke = vi.fn();
  const api = createCampaignWorkspace(invoke);
  const importing = { workspace, note, bytes };
  const reading = { workspace, image: { note, file } };

  Object.assign(importing, { note: "../Other.md" });
  Object.assign(reading.image, { file: "../asset.png" });

  expect(await api.importNoteImage(importing)).toBeFailure((error) =>
    expect(error.kind).toBe("invalid-request"),
  );

  expect(await api.readNoteImage(reading)).toBeFailure((error) =>
    expect(error.kind).toBe("invalid-request"),
  );

  expect(invoke).not.toHaveBeenCalled();
});
