import { Result } from "@praha/byethrow";
import { readable, type Readable } from "svelte/store";
import type {
  NoteImageRef,
  NoteImageStore,
  WorkspaceHandle,
} from "../workspace/campaign-workspace";

type ImageSource = Readable<string | undefined>;

const sources = new WeakMap<NoteImageStore, Map<string, ImageSource>>();

export function noteImageSource(
  store: NoteImageStore,
  workspace: WorkspaceHandle,
  image: NoteImageRef,
): ImageSource {
  return {
    subscribe(run, invalidate) {
      return activeImageSource(store, workspace, image).subscribe(run, invalidate);
    },
  };
}

function activeImageSource(
  store: NoteImageStore,
  workspace: WorkspaceHandle,
  image: NoteImageRef,
): ImageSource {
  const storeSources = sources.get(store) ?? new Map<string, ImageSource>();

  sources.set(store, storeSources);

  const key = JSON.stringify([workspace, image.note, image.file]);
  const existing = storeSources.get(key);

  if (existing) return existing;

  function forgetSource() {
    if (storeSources.get(key) === source) storeSources.delete(key);
  }

  const source = readable<string | undefined>(undefined, (publish) => {
    let active = true;
    let url: string | undefined;
    const extension = image.file.slice(image.file.lastIndexOf(".") + 1);
    const type = extension === "jpg" ? "image/jpeg" : `image/${extension}`;

    void store.readNoteImage({ workspace, image }).then((result) => {
      if (!active) return;

      if (Result.isFailure(result)) return forgetSource();

      url = URL.createObjectURL(new Blob([result.value], { type }));
      publish(url);
    });

    return () => {
      active = false;
      forgetSource();

      if (url) URL.revokeObjectURL(url);
    };
  });

  storeSources.set(key, source);

  return source;
}
