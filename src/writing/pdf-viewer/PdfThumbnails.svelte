<script lang="ts">
  import { SvelteSet } from "svelte/reactivity";
  import PdfCanvas from "./PdfCanvas.svelte";
  import type { PdfDocument } from "./pdf-document";
  import { thumbnailPages } from "./pdf-position";

  let {
    document,
    page,
    onPage,
  }: {
    document: PdfDocument;
    page: number;
    onPage: (page: number) => void;
  } = $props();

  const thumbnails = $derived(thumbnailPages(document.pageCount));
  const visible = new SvelteSet<number>();
  let focused = $state<number>();

  function moveFocus(event: KeyboardEvent & { currentTarget: HTMLButtonElement }, number: number) {
    const buttons = event.currentTarget.parentElement?.children;

    if (!buttons) return;

    let next: number;

    switch (event.key) {
      case "ArrowUp":
        next = Math.max(1, number - 1);
        break;
      case "ArrowDown":
        next = Math.min(buttons.length, number + 1);
        break;
      case "Home":
        next = 1;
        break;
      case "End":
        next = buttons.length;
        break;
      default:
        return;
    }

    event.preventDefault();
    const button = buttons[next - 1];

    if (button instanceof HTMLButtonElement) button.focus();
  }

  function observe(nav: HTMLElement, current: number) {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          const number = Number(target.getAttribute("data-page"));

          if (isIntersecting) visible.add(number);
          else visible.delete(number);
        }
      },
      { root: nav },
    );

    for (const button of nav.children) observer.observe(button);

    function reveal(number: number) {
      const button = nav.children[number - 1];

      if (!(button instanceof HTMLButtonElement)) return;

      const top = button.offsetTop;
      const bottom = top + button.offsetHeight;

      if (top < nav.scrollTop) nav.scrollTop = top;
      else if (bottom > nav.scrollTop + nav.clientHeight) nav.scrollTop = bottom - nav.clientHeight;
    }

    reveal(current);

    return { update: reveal, destroy: () => observer.disconnect() };
  }
</script>

<nav aria-label="PDF pages" use:observe={page}>
  {#each thumbnails as number (number)}
    <button
      type="button"
      data-page={number}
      aria-label={`Go to page ${number}`}
      aria-current={number === page ? "page" : undefined}
      tabindex={number === (focused ?? page) ? 0 : -1}
      onfocus={() => (focused = number)}
      onblur={() => (focused = undefined)}
      onkeydown={(event) => moveFocus(event, number)}
      onclick={() => onPage(number)}
    >
      <span class="thumbnail-preview">
        {#if visible.has(number)}
          <PdfCanvas {document} page={number} width={81} />
        {/if}
      </span>
      <span>{number}</span>
    </button>
  {/each}
</nav>

<style>
  nav {
    position: relative;
    display: grid;
    gap: 8px;
    max-height: inherit;
    overflow: auto;
    overscroll-behavior-y: contain;
    scrollbar-width: none;
  }

  .thumbnail-preview {
    display: grid;
    place-items: center;
    width: 81px;
    aspect-ratio: 1 / 1.414;
  }

  .thumbnail-preview :global(canvas) {
    height: 100%;
    object-fit: contain;
    background: transparent;
  }

  button {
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

  button:hover {
    background: var(--hover);
  }

  button[aria-current="page"] {
    background: var(--selection);
    border-color: var(--accent);
    color: var(--ink);
  }
</style>
