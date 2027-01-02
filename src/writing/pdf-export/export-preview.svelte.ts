import { Result } from "@praha/byethrow";
import { saveExportPdf } from "../../workspace/tauri-pdf-export";
import { loadPdf, type PdfDocument } from "../pdf-viewer/pdf-document";
import type { PacketPlan } from "./packet-plan";
import type { PacketArtifact, PacketReads, PacketRenderError } from "./packet-types";

type ExportPreview = {
  artifact: PacketArtifact;
  document: PdfDocument;
};

type PreviewState =
  | { kind: "pending" }
  | { kind: "failed"; message: string }
  | { kind: "available"; preview: ExportPreview; painted: boolean };

type PreparedPreview = Exclude<PreviewState, { kind: "pending" }>;

type Output = { plan: PacketPlan } & PreviewState;

type Saving = { kind: "idle" } | { kind: "saving" } | { kind: "failed"; message: string };

function renderError(error: PacketRenderError): string {
  switch (error.kind) {
    case "note-unreadable":
      return `Could not read ${error.path}. Retry or exclude this note from the packet.`;
    case "layout-failed":
    case "reference-failed":
      return error.message;
    case "empty-packet":
      return "Add a note to preview the packet.";
    case "missing-title":
      return "Enter an export title.";
    case "cancelled":
      return "Preview generation was cancelled.";
  }
}

async function openPreview(
  artifact: PacketArtifact,
  outdated: () => boolean,
  ownTask: (dispose: () => Promise<void>) => void,
) {
  const bytes = await artifact.pdf.arrayBuffer();

  if (outdated()) return;

  const task = await loadPdf(bytes);

  if (outdated()) {
    await task.dispose();

    return;
  }

  ownTask(task.dispose);
  const document = await task.ready;

  if (document === "unreadable" || document === "password-required") await task.dispose();

  return document;
}

type PreviewRequest = {
  plan: PacketPlan;
  reads: PacketReads;
  signal: AbortSignal;
  outdated: () => boolean;
};

async function preparePreview(
  { plan, reads, signal, outdated }: PreviewRequest,
  ownTask: (dispose: () => Promise<void>) => void,
): Promise<PreparedPreview | undefined> {
  const { renderPacket } = await import("./packet-pdfmake");

  if (outdated()) return;

  const result = await renderPacket(plan, reads, signal);

  if (outdated()) return;

  if (Result.isFailure(result)) return { kind: "failed", message: renderError(result.error) };

  const artifact = result.value;
  const document = await openPreview(artifact, outdated, ownTask);

  if (!document) return;

  return document === "unreadable" || document === "password-required"
    ? { kind: "failed", message: "Could not open the generated PDF." }
    : { kind: "available", preview: { artifact, document }, painted: false };
}

function schedulePreview(
  plan: PacketPlan,
  reads: PacketReads,
  isCurrent: () => boolean,
  publish: (result: PreparedPreview) => void,
) {
  const controller = new AbortController();
  const outdated = () => controller.signal.aborted || !isCurrent();
  let dispose: (() => Promise<void>) | undefined;

  function publishIfCurrent(result: PreparedPreview | undefined) {
    if (result && !outdated()) publish(result);
  }

  const timer = window.setTimeout(() => {
    void preparePreview({ plan, reads, signal: controller.signal, outdated }, (release) => {
      dispose = release;
    })
      .then(publishIfCurrent)
      .catch(() => {
        publishIfCurrent({ kind: "failed", message: "Could not prepare the preview." });
      });
  }, 160);

  return () => {
    controller.abort();
    window.clearTimeout(timer);
    void dispose?.();
  };
}

function printablePlan(plan: PacketPlan | undefined): PacketPlan | undefined {
  return plan?.roots.length && plan.title.trim() ? plan : undefined;
}

function reviewedArtifact(output: Output | undefined, saving: Saving): PacketArtifact | undefined {
  if (saving.kind === "saving") return;

  if (output?.kind === "available" && output.painted) return output.preview.artifact;
}

export function exportPreview(
  readPlan: () => PacketPlan | undefined,
  readSources: () => PacketReads,
  onSaved: (path: string) => void,
) {
  let output = $state.raw<Output>();
  let attempt = $state(0);
  let saving = $state.raw<Saving>({ kind: "idle" });
  const current = $derived(output?.plan === readPlan() ? output : undefined);
  const available = $derived(current?.kind === "available" ? current : undefined);
  const reviewed = $derived(reviewedArtifact(current, saving));

  $effect(() => {
    const plan = printablePlan(readPlan());
    const request = attempt;

    if (!plan) {
      output = undefined;

      return;
    }

    output = { kind: "pending", plan };

    return schedulePreview(
      plan,
      readSources(),
      () => attempt === request && readPlan() === plan,
      (result) => (output = { plan, ...result }),
    );
  });

  function setPainted(preview: ExportPreview, painted: boolean) {
    if (available?.preview !== preview || available.painted === painted) return;

    output = { ...available, painted };
  }

  async function save() {
    const artifact = reviewed;

    if (!artifact) return;

    saving = { kind: "saving" };

    try {
      const saved = await saveExportPdf(artifact);

      if (Result.isFailure(saved)) {
        saving = { kind: "failed", message: saved.error.message };
      } else if (saved.value.kind === "cancelled") {
        saving = { kind: "idle" };
      } else {
        onSaved(saved.value.path);
      }
    } catch {
      saving = { kind: "failed", message: "Could not save the PDF." };
    }
  }

  return {
    get current() {
      return current;
    },
    get saving() {
      return saving;
    },
    get canSave() {
      return reviewed !== undefined;
    },
    setPainted,
    save,
    retry() {
      attempt += 1;
    },
    clearSaveNotice() {
      if (saving.kind !== "saving") saving = { kind: "idle" };
    },
  };
}
