<script lang="ts">
  import type { Result } from "@praha/byethrow";
  import { ChevronLeft, ChevronRight, Maximize, Minus, Plus } from "@lucide/svelte";
  import Button from "../../ui/Button.svelte";
  import type { PdfError, PdfFilename } from "../../workspace/campaign-pdf-store";
  import PdfCanvas from "./PdfCanvas.svelte";
  import {
    maximumPdfZoom,
    minimumPdfZoom,
    thumbnailPages,
    updatePdfPosition,
    type PdfPosition,
  } from "./pdf-position";
  import { showPdf, type PdfViewerState } from "./pdf-viewer-load";

  let {
    name,
    read,
    position,
    onPosition,
  }: {
    name: PdfFilename;
    read: () => Result.ResultAsync<ArrayBuffer, PdfError>;
    position: PdfPosition;
    onPosition: (position: PdfPosition) => void;
  } = $props();

  const sideInset = 12;
  const thumbnailColumn = 118;

  const pageSteps = new Map([
    ["ArrowLeft", -1],
    ["ArrowRight", 1],
  ]);

  const pageModifiers = ["Alt", "Control", "Meta", "Shift"];
  let viewportWidth = $state(0);
  let viewportHeight = $state(0);
  let viewport = $state<HTMLDivElement>();
  let textHost = $state<HTMLDivElement>();
  let retry = $state(0);
  let viewer = $state.raw<PdfViewerState>({ kind: "loading" });

  const pageCount = $derived(viewer.kind === "ready" ? viewer.document.pageCount : 0);
  const page = $derived(Math.min(position.page, Math.max(1, pageCount)));
  const zoom = $derived(position.zoom);

  const paperWidth = $derived(
    Math.min(690, Math.max(0, viewportWidth - thumbnailColumn - 52)) * zoom,
  );

  const paperStart = $derived(
    thumbnailColumn + Math.max(sideInset, (viewportWidth - thumbnailColumn - paperWidth) / 2),
  );

  const thumbnails = $derived(thumbnailPages(page, pageCount));

  $effect(() => {
    const request = retry;
    viewer = { kind: "loading" };

    return showPdf(read, (next) => {
      if (retry === request) viewer = next;
    });
  });

  function goToPage(number: number) {
    const next = updatePdfPosition(position, pageCount, { kind: "page", page: number });
    onPosition(next);
    viewport?.scrollTo({ top: 0 });
  }

  function zoomTo(scale: number) {
    onPosition(updatePdfPosition(position, pageCount, { kind: "zoom", scale }));
  }

  function pageStep(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing) return;

    if (pageModifiers.some((modifier) => event.getModifierState(modifier))) return;

    return pageSteps.get(event.key);
  }

  function onPageKey(event: KeyboardEvent) {
    if (viewer.kind !== "ready" || event.target !== viewport) return;

    const step = pageStep(event);

    if (step === undefined) return;

    event.preventDefault();
    const next = page + step;

    if (next >= 1 && next <= pageCount) goToPage(next);
  }

  function onEnteredPage(event: Event & { currentTarget: HTMLInputElement }) {
    const { currentTarget: input } = event;

    const next = updatePdfPosition(position, pageCount, {
      kind: "page",
      page: input.valueAsNumber,
    });

    if (Number.isSafeInteger(input.valueAsNumber)) goToPage(next.page);
    input.value = String(Math.min(next.page, pageCount));
  }
</script>

<section class="pdf-viewer" aria-label={name}>
  <div class="toolbar" role="group" aria-label="PDF controls">
    <div class="document-name" title={name}>
      <strong>{name.slice(0, -4)}</strong>
    </div>
    {#if viewer.kind === "ready"}
      <div class="control-group" role="group" aria-label="Page navigation">
        <Button
          size="icon"
          title="Previous page"
          aria-label="Previous page"
          disabled={page === 1}
          onclick={() => goToPage(page - 1)}><ChevronLeft size={16} aria-hidden="true" /></Button
        >
        <input
          aria-label="Page number"
          title="Page number"
          type="number"
          min="1"
          max={pageCount}
          value={page}
          onchange={onEnteredPage}
          onkeydown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
        <span class="page-total">/ {pageCount}</span>
        <Button
          size="icon"
          title="Next page"
          aria-label="Next page"
          disabled={page === pageCount}
          onclick={() => goToPage(page + 1)}><ChevronRight size={16} aria-hidden="true" /></Button
        >
      </div>
      <div class="control-group" role="group" aria-label="Zoom">
        <Button
          size="icon"
          title="Zoom out"
          aria-label="Zoom out"
          disabled={zoom <= minimumPdfZoom}
          onclick={() => zoomTo(zoom - 0.25)}><Minus size={15} aria-hidden="true" /></Button
        >
        <span class="zoom-value" aria-live="polite">{Math.round(zoom * 100)}%</span>
        <Button
          size="icon"
          title="Zoom in"
          aria-label="Zoom in"
          disabled={zoom >= maximumPdfZoom}
          onclick={() => zoomTo(zoom + 0.25)}><Plus size={15} aria-hidden="true" /></Button
        >
        <Button size="icon" title="Fit width" aria-label="Fit width" onclick={() => zoomTo(1)}
          ><Maximize size={13} aria-hidden="true" /></Button
        >
      </div>
    {/if}
  </div>

  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (the scrollable page takes focus to handle paging keys) -->
  <div
    class="viewport"
    role="region"
    aria-label="PDF page"
    aria-keyshortcuts="ArrowLeft ArrowRight"
    data-pdf-viewport
    tabindex="0"
    bind:clientWidth={viewportWidth}
    bind:clientHeight={viewportHeight}
    bind:this={viewport}
    onkeydown={onPageKey}
  >
    {#if viewer.kind === "ready"}
      <div
        class="spread"
        style:--page-start={`${paperStart}px`}
        style:--page-width={`${paperWidth}px`}
        style:--viewport-height={`${viewportHeight}px`}
      >
        <nav class="thumbnails" aria-label="PDF pages">
          {#each thumbnails as number (number)}
            <button
              type="button"
              aria-label={`Go to page ${number}`}
              aria-current={number === page ? "page" : undefined}
              onclick={() => goToPage(number)}
            >
              <PdfCanvas document={viewer.document} page={number} width={81} />
              <span>{number}</span>
            </button>
          {/each}
        </nav>
        <div class="page-gutter" aria-hidden="true"></div>
        <div class="paper">
          <PdfCanvas
            document={viewer.document}
            {page}
            width={paperWidth}
            {textHost}
            label={`Page ${page} of ${name}`}
          />
          <div class="text-layer" bind:this={textHost}></div>
        </div>
      </div>
    {:else if viewer.kind === "failed"}
      <div class="notice">
        <p role="alert">{viewer.message}</p>
        <Button onclick={() => (retry += 1)}>Retry</Button>
      </div>
    {:else}
      <p class="notice" role="status">Opening PDF…</p>
    {/if}
  </div>
</section>

<style>
  .pdf-viewer {
    --page-side-inset: 12px;
    --page-top-inset: 17px;
    background: var(--desktop);
    container-type: inline-size;
    display: grid;
    flex: 1;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
    min-height: 0;
    min-width: 0;
    height: 100%;
  }

  .toolbar {
    align-items: center;
    background: var(--chrome);
    display: flex;
    flex-wrap: wrap;
    gap: 8px 14px;
    min-height: 47px;
    padding: 7px 12px;
  }

  .document-name {
    display: grid;
    flex: 1 1 120px;
    min-width: 0;
  }

  .document-name strong {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .control-group {
    align-items: center;
    display: flex;
    font-variant-numeric: tabular-nums;
    gap: 3px;
  }

  .control-group :global(button:disabled) {
    cursor: default;
    opacity: 0.35;
  }

  .control-group input {
    appearance: textfield;
    background: var(--canvas);
    border: 1px solid var(--divider);
    border-radius: var(--control-radius);
    color: var(--ink);
    font: inherit;
    padding: 2px 4px;
    text-align: center;
    width: 43px;
  }

  input::-webkit-inner-spin-button,
  input::-webkit-outer-spin-button {
    appearance: none;
    margin: 0;
  }

  .page-total,
  .zoom-value {
    color: var(--secondary);
    white-space: nowrap;
  }

  .zoom-value {
    min-width: 34px;
    text-align: center;
  }

  .viewport {
    min-width: 0;
    overflow: auto;
    scrollbar-width: thin;
  }

  .viewport:focus-visible {
    background: color-mix(in srgb, var(--desktop), var(--accent) 8%);
  }

  .spread {
    display: grid;
    align-items: start;
    grid-template-columns:
      calc(var(--page-start) - var(--page-side-inset)) var(--page-side-inset)
      var(--page-width) 1fr;
    min-width: calc(var(--page-start) + var(--page-width) + var(--page-side-inset));
    padding-block: var(--page-top-inset) 30px;
  }

  .thumbnails {
    grid-column: 1;
    display: grid;
    gap: 8px;
    justify-self: end;
    max-height: max(0px, calc(var(--viewport-height) - var(--page-top-inset) * 2));
    overflow: auto;
    scrollbar-width: none;
  }

  .thumbnails button {
    background: transparent;
    border: 1px solid transparent;
    border-radius: var(--control-radius);
    color: var(--secondary);
    cursor: pointer;
    display: grid;
    font: inherit;
    font-size: 11px;
    gap: 4px;
    justify-items: center;
    padding: 6px 6px 4px;
  }

  .thumbnails button:hover {
    background: var(--hover);
  }

  .thumbnails button[aria-current="page"] {
    background: var(--selection);
    border-color: var(--accent);
    color: var(--ink);
  }

  .page-gutter {
    grid-column: 2;
    align-self: stretch;
  }

  .paper {
    grid-column: 3;
    position: relative;
  }

  .text-layer {
    position: absolute;
    inset: 0;
    overflow: clip;
    line-height: 1;
    letter-spacing: normal;
    word-spacing: normal;
    --scale-round-x: 0.01px;
    --scale-round-y: 0.01px;
  }

  .text-layer:empty {
    pointer-events: none;
  }

  .text-layer :global([data-main-rotation]) {
    position: absolute;
    transform-origin: 0 0;
  }

  .text-layer :global([data-main-rotation="90"]) {
    transform: rotate(90deg) translateY(-100%);
  }

  .text-layer :global([data-main-rotation="180"]) {
    transform: rotate(180deg) translate(-100%, -100%);
  }

  .text-layer :global([data-main-rotation="270"]) {
    transform: rotate(270deg) translateX(-100%);
  }

  .text-layer :global(span),
  .text-layer :global(br) {
    position: absolute;
    color: transparent;
    white-space: pre;
    cursor: text;
    user-select: text;
    transform-origin: 0 0;
    font-size: calc(var(--total-scale-factor) * var(--min-font-size) * var(--font-height));
    transform: rotate(var(--rotate, 0deg)) scaleX(var(--scale-x, 1))
      scale(calc(1 / var(--min-font-size)));
  }

  .text-layer :global(span::selection) {
    color: transparent;
    background: color-mix(in srgb, var(--accent) 55%, transparent);
  }

  .paper :global(canvas) {
    box-shadow: 0 8px 20px rgb(0 0 0 / 28%);
  }

  .notice {
    color: var(--secondary);
    padding: 12px 16px;
  }

  @media (hover: hover) and (pointer: fine) {
    .thumbnails {
      opacity: 0;
      transition: opacity 160ms ease;
    }

    .spread:has(.page-gutter:hover) .thumbnails,
    .thumbnails:hover,
    .thumbnails:focus-within {
      opacity: 1;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .thumbnails {
      transition: none;
    }
  }

  @container (width < 380px) {
    .document-name {
      flex-basis: 100%;
    }

    .toolbar {
      gap: 6px;
      padding-inline: 8px;
    }
  }
</style>
