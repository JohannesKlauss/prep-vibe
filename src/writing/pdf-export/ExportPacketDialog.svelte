<script lang="ts">
  import { Result } from "@praha/byethrow";
  import { Check, Download, FileText, X } from "@lucide/svelte";
  import { Dialog } from "bits-ui";
  import { untrack } from "svelte";
  import "../../ui/note-dialog.css";
  import Button from "../../ui/Button.svelte";
  import type { Campaign, NotePath } from "../../workspace/campaign-workspace";
  import PacketOutline from "./PacketOutline.svelte";
  import PacketPages from "./PacketPages.svelte";
  import { exportPreview } from "./export-preview.svelte";
  import { editPacket, type PacketEdit, PacketPlan } from "./packet-plan";
  import { openPacket } from "./packet-sources";
  import type { PacketReads } from "./packet-types";

  type Session =
    | { kind: "loading" }
    | { kind: "failed"; message: string }
    | { kind: "editing"; plan: PacketPlan; unavailable: readonly NotePath[] };

  const {
    active,
    campaign,
    reads,
    onDismiss,
  }: {
    active: NotePath;
    campaign: Campaign;
    reads: PacketReads;
    onDismiss: () => void;
  } = $props();

  let session = $state.raw<Session>({ kind: "loading" });
  let attempt = $state(0);
  let editError = $state<string>();
  const plan = $derived(session.kind === "editing" ? session.plan : undefined);

  const preview = exportPreview(
    () => plan,
    () => reads,
  );

  const busy = $derived(preview.saving.kind === "saving");
  const sourceTitle = $derived(campaign.notes.find((note) => note.path === active)?.title);

  $effect(() => {
    const request = attempt;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && request === attempt;
    const previous = untrack(() => session);
    const existing = previous.kind === "editing" ? previous.plan : undefined;
    session = { kind: "loading" };

    void openPacket(active, campaign, reads, controller.signal)
      .then((opened) => {
        if (!current()) return;

        if (Result.isSuccess(opened)) {
          const { plan, unavailable } = opened.value;
          session = {
            kind: "editing",
            plan: existing ? PacketPlan.addDiscovered(existing, plan) : plan,
            unavailable,
          };
        } else if (opened.error.kind === "note-unreadable") {
          session = { kind: "failed", message: opened.error.message };
        }
      })
      .catch(() => {
        if (!current()) return;

        const message = "Could not read the campaign notes.";

        if (previous.kind === "editing") {
          session = previous;
          editError = message;
        } else {
          session = { kind: "failed", message };
        }
      });

    return () => controller.abort();
  });

  function retryPreview() {
    if (session.kind === "editing" && session.unavailable.length) {
      editError = undefined;
      preview.clearSaveNotice();
      attempt += 1;
    } else {
      preview.retry();
    }
  }

  function apply(edit: PacketEdit) {
    if (busy || session.kind !== "editing") return;
    const updated = editPacket(session.plan, edit);

    if (Result.isSuccess(updated)) {
      editError = undefined;
      preview.clearSaveNotice();
      session = { ...session, plan: updated.value };
    } else {
      editError =
        updated.error.kind === "invalid-placement"
          ? "That note cannot move to this position."
          : "That campaign note is unavailable.";
    }
  }

  function onOpenChange(open: boolean) {
    if (!open && !busy) onDismiss();
  }
</script>

<Dialog.Root open {onOpenChange}>
  <Dialog.Portal>
    <Dialog.Overlay class="note-mutation-overlay packet-scrim" />
    <Dialog.Content
      class="note-mutation-dialog packet-dialog"
      interactOutsideBehavior="ignore"
      onEscapeKeydown={(event) => {
        if (busy) event.preventDefault();
      }}
    >
      <header class="dialog-header">
        <div>
          <Dialog.Title class="packet-dialog-title">Export PDF</Dialog.Title>
          <Dialog.Description class="packet-dialog-description">
            {sourceTitle ?? "Campaign notes"}
          </Dialog.Description>
        </div>
        <Dialog.Close class="packet-close" aria-label="Close export" disabled={busy}>
          <X size={18} aria-hidden="true" />
        </Dialog.Close>
      </header>

      {#if session.kind === "editing"}
        {@const output = preview.current}
        <div class="packet-content">
          <PacketOutline
            plan={session.plan}
            catalog={campaign.notes}
            unavailable={session.unavailable}
            disabled={busy}
            onEdit={apply}
          />

          {#if output?.kind === "available"}
            {@const rendered = output.preview}
            {#key rendered}
              <PacketPages
                document={rendered.document}
                disabled={busy}
                onPaintChange={(painted) => preview.setPainted(rendered, painted)}
              />
            {/key}
          {:else}
            <section class="preview-pending" aria-label="PDF preview">
              <header class="packet-preview-toolbar"><span>A4 preview</span></header>
              <div class="preview-placeholder">
                <FileText size={28} aria-hidden="true" />
                {#if !session.plan.title.trim()}
                  <p>Enter an export title.</p>
                {:else if !session.plan.roots.length}
                  <p>Check a note to preview the packet.</p>
                {:else if output?.kind === "failed"}
                  <p role="alert">{output.message}</p>
                  <Button onclick={retryPreview}>Retry preview</Button>
                {:else}
                  <p role="status">Preparing preview…</p>
                {/if}
              </div>
            </section>
          {/if}
        </div>
      {:else}
        <div class="feedback">
          {#if session.kind === "failed"}
            <p role="alert">{session.message}</p>
            <Button onclick={() => (attempt += 1)}>Retry</Button>
          {:else}
            <p role="status">Reading linked notes…</p>
          {/if}
        </div>
      {/if}

      <footer class="dialog-footer">
        <div class="notice">
          {#if editError}
            <p role="alert">{editError}</p>
          {:else if preview.saving.kind === "failed"}
            <p role="alert">{preview.saving.message}</p>
          {:else if preview.saving.kind === "saved"}
            <p role="status"><Check size={13} aria-hidden="true" /> PDF saved.</p>
          {:else if preview.current?.kind === "available" && preview.current.preview.artifact.warnings.length}
            {@const warnings = preview.current.preview.artifact.warnings}
            <details>
              <summary
                >{warnings.length}
                {warnings.length === 1 ? "export warning" : "export warnings"}</summary
              >
              <ul>
                {#each warnings as warning}
                  <li>{warning.path} · {warning.message}</li>
                {/each}
              </ul>
            </details>
          {/if}
        </div>
        {#if session.kind === "editing" && session.unavailable.length && preview.current?.kind === "available"}
          <Button onclick={retryPreview} disabled={busy}>Retry linked notes</Button>
        {/if}
        <Dialog.Close class="packet-cancel" disabled={busy}>Cancel</Dialog.Close>
        <Button
          class="packet-primary"
          disabled={!preview.canSave}
          onclick={() => void preview.save()}
        >
          <Download size={15} aria-hidden="true" />
          {busy ? "Saving…" : "Save PDF"}
        </Button>
      </footer>
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>

<style>
  :global(.packet-scrim) {
    background: rgb(12 10 16 / 50%);
  }

  :global(.packet-dialog) {
    --packet-surface: color-mix(in srgb, var(--elevated) 78%, var(--canvas));
    color: var(--ink);
    font: 13px/1.4 var(--chrome-family);
    background: var(--packet-surface);
    width: min(1060px, calc(100vw - 42px));
    height: min(800px, calc(100dvh - 44px));
    display: flex;
    flex-direction: column;
    overflow: hidden;
    overflow-wrap: normal;
  }

  .dialog-header {
    align-items: flex-start;
    display: flex;
    flex: none;
    gap: 12px;
    padding: 18px 22px 14px;
  }

  :global(.packet-dialog-title) {
    color: var(--ink);
    font: 600 21px/1.15 var(--chrome-family);
    letter-spacing: -0.02em;
    margin: 0;
  }

  :global(.packet-dialog-description) {
    color: var(--secondary);
    font: 12px/1.4 var(--chrome-family);
    margin: 3px 0 0;
    overflow-wrap: anywhere;
  }

  :global(.packet-close),
  :global(.packet-cancel) {
    align-items: center;
    background: transparent;
    border: 0;
    border-radius: var(--control-radius);
    color: var(--secondary);
    display: inline-flex;
    flex: none;
    font: inherit;
    justify-content: center;
    min-height: 31px;
    padding: 4px 10px;
    white-space: nowrap;
  }

  :global(.packet-close) {
    margin-inline-start: auto;
    min-height: 28px;
    width: 28px;
    padding: 0;
  }

  :global(.packet-close:enabled:hover),
  :global(.packet-cancel:enabled:hover) {
    background: var(--hover);
    color: var(--ink);
    cursor: pointer;
  }

  .packet-content {
    display: grid;
    grid-template-columns: minmax(365px, 42%) minmax(0, 1fr);
    flex: 1 1 auto;
    min-height: 0;
  }

  .preview-pending {
    display: flex;
    flex-direction: column;
    background: var(--desktop);
    border-radius: 8px 0 0 8px;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  :global(.packet-preview-toolbar) {
    align-items: center;
    display: flex;
    flex: none;
    justify-content: space-between;
    gap: 8px;
    min-height: 42px;
    padding: 4px 16px;
    color: var(--accent);
    font-size: 12px;
    font-weight: 600;
  }

  .preview-placeholder {
    color: var(--secondary);
    display: grid;
    align-content: center;
    justify-items: center;
    flex: 1;
    padding: 24px 12px;
    text-align: center;
    overflow: auto;
    overflow-wrap: anywhere;
  }

  .preview-placeholder :global(svg) {
    color: var(--accent);
  }

  .feedback {
    flex: 1;
    padding: 24px;
    color: var(--secondary);
  }

  .dialog-footer {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    flex: none;
    align-items: center;
    padding: 11px 22px;
  }

  .notice {
    margin-inline-end: auto;
    color: var(--secondary);
    font-size: 12px;
    min-width: 0;
    max-height: 85px;
    overflow: auto;
    overflow-wrap: anywhere;
  }

  .notice p {
    display: flex;
    gap: 4px;
    margin: 0;
  }

  .notice ul {
    margin: 0;
    padding-inline-start: 16px;
  }

  :global(.packet-dialog [role="alert"]) {
    color: var(--danger);
  }

  .dialog-footer :global(.packet-primary) {
    background: var(--accent);
    color: var(--primary-ink);
    flex: none;
    font-weight: 600;
    min-height: 31px;
    gap: 6px;
    padding: 4px 10px;
  }

  .dialog-footer :global(.packet-primary:enabled:hover) {
    background: var(--focus);
  }

  :global(.packet-close:disabled),
  :global(.packet-cancel:disabled),
  .dialog-footer :global(.packet-primary:disabled) {
    opacity: 0.45;
    cursor: default;
  }

  @media (width <= 760px) {
    .packet-content {
      display: block;
      overflow: auto;
    }

    .packet-content :global(.pages),
    .preview-pending {
      height: min(560px, 65dvh);
    }
  }

  @media (width <= 510px) {
    :global(.packet-dialog) {
      width: calc(100vw - 12px);
      height: calc(100dvh - 18px);
    }

    .dialog-header,
    .dialog-footer {
      padding-inline: 12px;
    }
  }
</style>
