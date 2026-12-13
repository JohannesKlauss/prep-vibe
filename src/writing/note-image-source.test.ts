import { resolveObjectURL } from "node:buffer";
import { Result } from "@praha/byethrow";
import fc from "fast-check";
import * as v from "valibot";
import { expect, test, vi } from "vitest";
import {
  imageAssetName,
  notePath,
  workspaceHandle,
  type NoteImageStore,
} from "../workspace/campaign-workspace";
import { noteImageSource } from "./note-image-source";

const workspace = v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e");

const image = {
  note: v.parse(notePath, "Rooms/Relay.md"),
  file: v.parse(imageAssetName, "a".repeat(64) + ".png"),
};

test("a new subscriber retries a failed image read", async () => {
  const readNoteImage = vi
    .fn<NoteImageStore["readNoteImage"]>()
    .mockResolvedValueOnce(Result.fail({ kind: "read-failed", message: "Asset unavailable." }))
    .mockResolvedValue(Result.succeed(Uint8Array.of(1, 2, 3).buffer));

  const store: NoteImageStore = { importNoteImage: vi.fn(), readNoteImage };
  const source = noteImageSource(store, workspace, image);
  const unavailableUrl = vi.fn<(url: string | undefined) => void>();
  const retriedUrl = vi.fn<(url: string | undefined) => void>();
  const overlapUrl = vi.fn<(url: string | undefined) => void>();

  const releaseUnavailable = source.subscribe(unavailableUrl);
  await Promise.resolve();
  expect(unavailableUrl.mock.calls).toEqual([[undefined]]);

  const releaseRetried = source.subscribe(retriedUrl);
  await Promise.resolve();
  expect(retriedUrl.mock.lastCall?.[0]).toBeDefined();
  releaseUnavailable();

  const releaseOverlap = source.subscribe(overlapUrl);
  expect(overlapUrl).toHaveBeenLastCalledWith(retriedUrl.mock.lastCall?.[0]);
  releaseRetried();
  releaseOverlap();
  expect(readNoteImage).toHaveBeenCalledTimes(2);
});

test("shares a live URL until the last subscriber leaves and starts fresh on resubscribe", async () => {
  await fc.assert(
    fc.asyncProperty(fc.uint8Array(), fc.scheduler(), async (bytes, scheduler) => {
      const readNoteImage = vi.fn<NoteImageStore["readNoteImage"]>().mockImplementation(() => {
        return scheduler.schedule(Promise.resolve(Result.succeed(bytes.slice().buffer)));
      });

      const store: NoteImageStore = { importNoteImage: vi.fn(), readNoteImage };
      const source = noteImageSource(store, workspace, image);
      const abandonedUrl = vi.fn<(url: string | undefined) => void>();
      const currentUrl = vi.fn<(url: string | undefined) => void>();
      const overlapUrl = vi.fn<(url: string | undefined) => void>();
      const reopenedUrl = vi.fn<(url: string | undefined) => void>();

      source.subscribe(abandonedUrl)();
      const releaseCurrent = source.subscribe(currentUrl);
      await scheduler.waitAll();

      expect(abandonedUrl.mock.calls).toEqual([[undefined]]);
      const url = currentUrl.mock.lastCall?.[0];
      expect(url).toBeDefined();

      const releaseOverlap = noteImageSource(store, workspace, { ...image }).subscribe(overlapUrl);
      expect(overlapUrl).toHaveBeenLastCalledWith(url);
      releaseCurrent();
      expect(url && (await resolveObjectURL(url)?.arrayBuffer())).toEqual(bytes.buffer);
      releaseOverlap();
      expect(url && resolveObjectURL(url)).toBeUndefined();

      const releaseReopened = source.subscribe(reopenedUrl);
      expect(reopenedUrl.mock.calls).toEqual([[undefined]]);
      await scheduler.waitAll();
      expect(reopenedUrl.mock.lastCall?.[0]).toBeDefined();
      expect(reopenedUrl.mock.lastCall?.[0]).not.toBe(url);
      releaseReopened();
      expect(readNoteImage).toHaveBeenCalledTimes(3);
    }),
  );
});
