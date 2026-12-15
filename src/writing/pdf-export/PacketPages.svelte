<script lang="ts">
  import { ChevronLeft, ChevronRight } from "@lucide/svelte";
  import Button from "../../ui/Button.svelte";
  import PdfCanvas from "../pdf-viewer/PdfCanvas.svelte";
  import type { PdfDocument } from "../pdf-viewer/pdf-document";

  let {
    document,
    disabled,
    onPainted,
    onPageChange,
  }: {
    document: PdfDocument;
    disabled: boolean;
    onPainted: () => void;
    onPageChange: () => void;
  } = $props();

  let page = $state(1);
  let width = $state(0);
  let viewport: HTMLDivElement;
  const count = $derived(document.pageCount);
  const paperWidth = $derived(Math.max(0, Math.min(560, width - 36)));

  function go(next: number) {
    onPageChange();
    page = next;
    viewport.scrollTop = 0;
  }
</script>

<section class="pages" aria-label="PDF preview">
  <header class="packet-preview-toolbar">
    <span>A4 preview</span>
    <nav aria-label="PDF pages">
      <Button
        size="icon"
        disabled={disabled || page === 1}
        aria-label="Previous page"
        onclick={() => go(page - 1)}><ChevronLeft size={15} aria-hidden="true" /></Button
      >
      <span aria-live="polite">Page {page} of {count}</span>
      <Button
        size="icon"
        disabled={disabled || page === count}
        aria-label="Next page"
        onclick={() => go(page + 1)}><ChevronRight size={15} aria-hidden="true" /></Button
      >
    </nav>
  </header>
  <div class="paper-viewport" bind:this={viewport} bind:clientWidth={width}>
    <div class="paper" style:width={`${paperWidth}px`}>
      <PdfCanvas
        {document}
        {page}
        width={paperWidth}
        label={`A4 page ${page}`}
        onPainted={(painted) => {
          if (painted === page) onPainted();
        }}
      />
    </div>
  </div>
</section>

<style>
  .pages {
    background: var(--desktop);
    border-radius: 8px 0 0 8px;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  nav {
    align-items: center;
    color: var(--secondary);
    display: flex;
    gap: 6px;
    font-size: 12px;
  }

  nav :global(button:disabled) {
    opacity: 0.45;
    cursor: default;
  }

  .paper-viewport {
    flex: 1;
    min-height: 0;
    overflow: auto;
    scrollbar-color: var(--divider) transparent;
    padding: 0 12px 24px;
  }

  .paper {
    aspect-ratio: 1 / 1.414;
    margin-inline: auto;
    background: white;
    box-shadow: 0 4px 18px rgb(0 0 0 / 42%);
  }
</style>
