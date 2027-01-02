import fc from "fast-check";
import { expect, test, vi } from "vitest";
import { saveExportPdf } from "./tauri-pdf-export";
import type { InvokeCommand } from "./tauri-workspace";

const pdf = new Blob(["%PDF-1.7\nExport bytes"], { type: "application/pdf" });
const suggestedFilename = "Écho River.pdf";

test("sends the previewed PDF bytes and only the suggested basename", async () => {
  const saved = { kind: "saved", path: "/Exports/Renamed packet.pdf" };
  const invoke = vi.fn<InvokeCommand>().mockResolvedValue(saved);

  expect(await saveExportPdf({ suggestedFilename, pdf }, invoke)).toBeSuccess((value) =>
    expect(value).toEqual(saved),
  );
  expect(invoke).toHaveBeenCalledWith("save_export_pdf", await pdf.arrayBuffer(), {
    headers: { "x-pdf-name": "%C3%89cho%20River.pdf" },
  });
});

test("preserves the exact destination chosen in the save panel", async () => {
  const invoke = vi.fn<InvokeCommand>();
  await fc.assert(
    fc.asyncProperty(
      fc.string().filter((name) => !name.includes("\0")),
      async (name) => {
        const saved = { kind: "saved", path: `/Exports/Packet ${name}.pdf` };
        invoke.mockResolvedValueOnce(saved);
        expect(await saveExportPdf({ suggestedFilename, pdf }, invoke)).toBeSuccess((value) =>
          expect(value).toEqual(saved),
        );
      },
    ),
  );
});

test("rejects filenames that could introduce a path before contacting the picker", async () => {
  const invoke = vi.fn<InvokeCommand>();
  const characters = fc.constantFrom("/", "\\", ":", "\0", "\n");

  await fc.assert(
    fc.asyncProperty(fc.string(), characters, async (title, character) => {
      const request = { suggestedFilename: `${title}${character}Packet.pdf`, pdf };

      expect(await saveExportPdf(request, invoke)).toBeFailure((error) =>
        expect(error.kind).toBe("invalid-request"),
      );
    }),
  );
  expect(invoke).not.toHaveBeenCalled();
});

test("separates cancellation, an explicit write failure, and an unconfirmed save", async () => {
  const invoke = vi.fn<InvokeCommand>();
  const request = { suggestedFilename, pdf };

  invoke.mockResolvedValueOnce({ kind: "cancelled" });
  expect(await saveExportPdf(request, invoke)).toBeSuccess((value) =>
    expect(value).toEqual({ kind: "cancelled" }),
  );

  const failure = { kind: "write-failed", message: "Prep Vibe couldn’t change that PDF." };
  invoke.mockRejectedValueOnce(failure);
  expect(await saveExportPdf(request, invoke)).toBeFailure((error) =>
    expect(error).toEqual(failure),
  );

  for (const receipt of [
    { kind: "saved" },
    { kind: "saved", path: "Packet.pdf" },
    { kind: "saved", path: "/Exports/Packet\0.pdf" },
    { kind: "cancelled", path: "/Exports/Packet.pdf" },
  ]) {
    invoke.mockResolvedValueOnce(receipt);
    expect(await saveExportPdf(request, invoke)).toBeFailure((error) =>
      expect(error.kind).toBe("unconfirmed"),
    );
  }
});

test("forwards the managed destination error from the native picker", async () => {
  const failure = {
    kind: "campaign-destination",
    message: "Choose a different folder to save the PDF.",
  };

  const invoke = vi.fn<InvokeCommand>().mockRejectedValue(failure);

  expect(await saveExportPdf({ suggestedFilename, pdf }, invoke)).toBeFailure((error) =>
    expect(error).toEqual(failure),
  );
});
