import fc from "fast-check";
import { expect, test, vi } from "vitest";
import * as v from "valibot";
import { parsePdfRename, pdfFilename } from "./campaign-pdf-store";
import { workspaceHandle } from "./campaign-workspace";
import { createCampaignWorkspace, type InvokeCommand } from "./tauri-workspace";

const workspace = v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e");
const name = v.parse(pdfFilename, "Écho.PDF");
const bytes = Uint8Array.of(1, 2, 3).buffer;

test("matches an import receipt with normalized filename and keeps the returned spelling", async () => {
  const storedName = name.normalize("NFD");
  const receipt = { kind: "imported", workspace, name: storedName };
  const invoke = vi.fn<InvokeCommand>().mockResolvedValue(receipt);
  const api = createCampaignWorkspace(invoke);

  expect(await api.importPdf({ workspace, name, bytes })).toBeSuccess((value) =>
    expect(value).toEqual(receipt),
  );
  expect(invoke).toHaveBeenCalledWith("import_pdf", bytes, {
    headers: { "x-workspace": workspace, "x-pdf-name": encodeURIComponent(name) },
  });

  invoke.mockResolvedValueOnce({ ...receipt, name: storedName.toLowerCase() });
  expect(await api.importPdf({ workspace, name, bytes })).toBeFailure((error) =>
    expect(error.kind).toBe("unconfirmed"),
  );
});

test("rejects a rename receipt from another workspace or source", async () => {
  const move = { from: name, to: v.parse(pdfFilename, "Docking Log.PDF") };
  const receipt = { kind: "renamed", workspace, move };
  const invoke = vi.fn<InvokeCommand>().mockResolvedValue(receipt);
  const api = createCampaignWorkspace(invoke);
  const request = { workspace, move };

  expect(await api.renamePdf(request)).toBeSuccess((value) => expect(value).toEqual(receipt));
  expect(invoke).toHaveBeenCalledWith("rename_pdf", { request });

  for (const mismatched of [
    { ...receipt, workspace: "d7dbbb0e-49db-43b5-bbc2-bc59513d72b2" },
    { ...receipt, move: { ...move, from: "Another.PDF" } },
  ]) {
    invoke.mockResolvedValueOnce(mismatched);
    expect(await api.renamePdf(request)).toBeFailure((error) =>
      expect(error.kind).toBe("unconfirmed"),
    );
  }
});

test("preserves valid PDF extension spelling and rejects unsafe titles before IPC", () => {
  const titles = fc.string({ unit: fc.constantFrom("a", "é", "한", "🛰", "-"), minLength: 1 });

  fc.assert(
    fc.property(titles, (title) => {
      expect(parsePdfRename(`${title}.pdf`, name)).toBeSuccess((target) =>
        expect(target).toEqual(`${title}.PDF`),
      );

      for (const invalid of ["/", "\\", ":", "\t", "\n"]) {
        expect(parsePdfRename(title + invalid, name)).toBeFailure((error) =>
          expect(error.kind).toBe("invalid-request"),
        );
      }
    }),
  );
});
