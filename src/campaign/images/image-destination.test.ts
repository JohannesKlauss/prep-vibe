import fc from "fast-check";
import * as v from "valibot";
import { expect, test } from "vitest";
import { imageAssetName, notePath } from "../../workspace/campaign-workspace";
import { formatImageDestination, parseImageDestination } from "./image-destination";

const title = fc
  .tuple(
    fc.string({ unit: fc.constantFrom("字", "🧭", "e\u0301", " ") }),
    fc.constantFrom("Room #2", "<[Gallery]>", "Theo's (relay)!", "Gate%20?"),
  )
  .map(([prefix, name]) => prefix + name);

test("round-trips an image relative to the owning note", () => {
  fc.assert(
    fc.property(title, title, fc.constantFrom("png", "jpg", "gif", "webp"), (folder, name, ext) => {
      const note = v.parse(notePath, `${folder}/${name}.md`);
      const file = v.parse(imageAssetName, `${"a".repeat(64)}.${ext}`);
      const destination = formatImageDestination({ note, file });

      expect(destination.split("/")).toHaveLength(2);
      expect(destination).not.toMatch(/[\s<>()[\]#?!']/u);
      expect(decodeURIComponent(destination)).toBe(`${name}.assets/${file}`);
      expect(parseImageDestination(note, destination)).toEqual({ note, file });
      expect(parseImageDestination(note, "./" + destination)).toEqual({ note, file });
    }),
  );
});

test("refuses destinations outside the note's managed sidecar", () => {
  const note = v.parse(notePath, "Rooms/Relay Gallery.md");
  const file = "a".repeat(64) + ".png";

  for (const destination of [
    `Other.assets/${file}`,
    `../Relay%20Gallery.assets/${file}`,
    `/Relay%20Gallery.assets/${file}`,
    `Relay%20Gallery.assets%2F${file}`,
    `Relay%20Gallery.assets/${file}#preview`,
    "Relay%20Gallery.assets/%E0%A4%A",
    "Relay%20Gallery.assets/photo.png",
  ]) {
    expect(parseImageDestination(note, destination)).toBeUndefined();
  }
});

test("admits only note paths that can be encoded as UTF-8", () => {
  expect(v.is(notePath, "Rooms/🧭.md")).toBe(true);
  expect(v.is(notePath, "Rooms/\uD800.md")).toBe(false);
  expect(v.is(notePath, "Rooms/\uDFFF.md")).toBe(false);
});
