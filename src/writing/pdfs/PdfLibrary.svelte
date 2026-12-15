<script lang="ts">
  import { DropdownMenu } from "bits-ui";
  import { Ellipsis, Plus } from "@lucide/svelte";
  import Button from "../../ui/Button.svelte";
  import { pdfTitle, type PdfEntry, type PdfFilename } from "../../workspace/campaign-pdf-store";
  import type { PdfAction } from "./writing-pdfs.svelte";

  let {
    files,
    active,
    busy,
    onOpen,
    onImport,
    onAction,
  }: {
    files: readonly PdfEntry[];
    active?: PdfFilename;
    busy: boolean;
    onOpen: (name: PdfFilename) => void;
    onImport: () => void;
    onAction: (kind: PdfAction["kind"], name: PdfFilename) => void;
  } = $props();

  const heading = $props.id();
</script>

<section aria-labelledby={heading}>
  <div class="section-title">
    <h2 id={heading}>PDFs</h2>
    <Button
      size="icon"
      aria-label="Import PDF"
      title="Import PDF"
      disabled={busy}
      onclick={onImport}
    >
      <Plus size={14} aria-hidden="true" />
    </Button>
  </div>
  {#if !files.length}
    <p>Drop a PDF here or use Import PDF.</p>
  {/if}
  <ul>
    {#each files as { name } (name)}
      <li>
        <button
          class="rail-note pdf-row"
          type="button"
          title={name}
          data-rail-pdf={name}
          aria-current={name === active ? "true" : undefined}
          onclick={() => onOpen(name)}>{pdfTitle(name)}</button
        >
        <DropdownMenu.Root>
          <DropdownMenu.Trigger
            aria-label={`Actions for ${name}`}
            class="pdf-row-actions"
            disabled={busy}
          >
            <Ellipsis size={15} aria-hidden="true" />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content class="note-row-menu" align="start" sideOffset={2}>
              <DropdownMenu.Item class="note-row-action" onSelect={() => onAction("rename", name)}>
                Rename PDF…
              </DropdownMenu.Item>
              <DropdownMenu.Item
                class="note-row-action note-row-delete"
                onSelect={() => onAction("delete", name)}
              >
                Delete…
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </li>
    {/each}
  </ul>
</section>

<style>
  section {
    margin-block-start: 20px;
  }

  .section-title {
    align-items: center;
    display: flex;
    justify-content: space-between;
    margin: -4px 2px 3px 8px;
  }

  h2 {
    color: var(--secondary);
    font-size: 11px;
    font-weight: 600;
    margin: 0;
  }

  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  li {
    position: relative;
  }

  .pdf-row {
    padding-inline-end: 30px;
  }

  li :global(.pdf-row-actions) {
    background: transparent;
    border: 0;
    border-radius: var(--control-radius);
    color: var(--secondary);
    cursor: pointer;
    display: grid;
    inset: 3px 2px 3px auto;
    opacity: 0.6;
    padding: 0;
    place-items: center;
    position: absolute;
    width: 24px;
  }

  li :global(.pdf-row-actions:hover),
  li :global(.pdf-row-actions[aria-expanded="true"]) {
    background: var(--hover);
    color: var(--ink);
    opacity: 1;
  }

  p {
    color: var(--secondary);
    font-size: 12px;
    margin: 4px 8px;
  }
</style>
