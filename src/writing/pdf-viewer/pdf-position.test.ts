import fc from "fast-check";
import { expect, it } from "vitest";
import { initialPdfPosition, thumbnailPages, updatePdfPosition } from "./pdf-position";

it("keeps navigation and thumbnail pages inside the document", () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 10_000 }), fc.integer(), (pageCount, requestedPage) => {
      const position = updatePdfPosition(initialPdfPosition, pageCount, {
        kind: "page",
        page: requestedPage,
      });

      const thumbnails = thumbnailPages(position.page, pageCount);

      expect(position.page).toBeGreaterThanOrEqual(1);
      expect(position.page).toBeLessThanOrEqual(pageCount);
      expect(thumbnails.length).toBe(Math.min(12, pageCount));
      expect(thumbnails).toContain(position.page);
      expect(thumbnails[0]).toBeGreaterThanOrEqual(1);
      expect(thumbnails.at(-1)).toBeLessThanOrEqual(pageCount);
    }),
  );
});
