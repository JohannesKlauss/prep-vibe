<script lang="ts">
  import { untrack } from "svelte";
  import Button from "../../ui/Button.svelte";
  import type { PdfDocument } from "./pdf-document";

  let {
    document,
    page,
    width,
    label,
    textHost,
    onPaintChange,
  }: {
    document: PdfDocument;
    page: number;
    width: number;
    label?: string;
    textHost?: HTMLElement;
    onPaintChange?: (page: number | undefined) => void;
  } = $props();

  let canvas = $state<HTMLCanvasElement>();
  let failed = $state(false);
  let revision = $state(0);

  $effect(() => {
    const target = canvas;

    if (!target || width <= 0) return;

    const controller = new AbortController();
    const paint = label ? document.renderPage : document.renderThumbnail;
    const request = revision;
    const requestedPage = page;
    const host = textHost;
    failed = false;

    void paint(requestedPage, { canvas: target, textHost: host }, width, controller.signal).then(
      (outcome) => {
        if (controller.signal.aborted || revision !== request) return;

        failed = outcome === "failed";

        if (outcome === "rendered") {
          target.dataset.renderedPage = String(requestedPage);
          onPaintChange?.(requestedPage);
        }
      },
    );

    return () => {
      controller.abort();
      host?.replaceChildren();
      target.removeAttribute("data-rendered-page");
      target.width = 0;
      target.height = 0;
      untrack(() => onPaintChange?.(undefined));
    };
  });
</script>

{#if failed}
  {#if label}
    <div class="page-error">
      <p role="status">Page unavailable</p>
      <Button onclick={() => (revision += 1)}>Retry</Button>
    </div>
  {:else}
    <span class="thumbnail-error" aria-hidden="true">Unavailable</span>
  {/if}
{/if}
<canvas
  bind:this={canvas}
  aria-label={label}
  aria-hidden={label ? undefined : "true"}
  hidden={failed}
  style:width={`${width}px`}
></canvas>

<style>
  canvas {
    background: white;
    display: block;
    height: auto;
  }

  .page-error,
  .thumbnail-error {
    color: var(--secondary);
    text-align: center;
  }

  .thumbnail-error {
    font-size: 10px;
  }
</style>
