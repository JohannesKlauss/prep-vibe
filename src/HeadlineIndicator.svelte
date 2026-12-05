<script lang="ts">
  import { observeHeadlines, type VisibleHeadlines, type WatchHeadlines } from "./note-headlines";
  import type { PfmDocument } from "./pfm";

  let {
    watchEditor,
    reader,
    readerDocument,
  }: { watchEditor?: WatchHeadlines; reader?: HTMLElement; readerDocument?: PfmDocument } =
    $props();

  const id = $props.id();
  let view = $state.raw<VisibleHeadlines>();
  let preview = $state<{ index: number; anchor: number }>();
  let focused = $state<number>();
  let navigation = $state<HTMLElement>();
  const headline = $derived(preview && view?.headings[preview.index]);
  const excerpt = $derived(headline?.excerpt());

  $effect(() => {
    view = undefined;
    preview = undefined;
    focused = undefined;

    const publish = (result: VisibleHeadlines) => (view = result);

    return reader && readerDocument
      ? observeHeadlines({ reader, document: readerDocument }, publish)
      : watchEditor?.(publish);
  });

  function showPreview(index: number, button: HTMLButtonElement) {
    if (!navigation) return;

    const { top, height } = button.getBoundingClientRect();
    preview = { index, anchor: top + height / 2 - navigation.getBoundingClientRect().top };
  }

  function jump(index: number) {
    preview = undefined;
    view?.jump(index);
  }

  function moveFocus(event: KeyboardEvent, index: number) {
    if (!view) return;

    const last = view.headings.length - 1;
    let next: number;

    switch (event.key) {
      case "ArrowUp":
        next = Math.max(0, index - 1);
        break;
      case "ArrowDown":
        next = Math.min(last, index + 1);
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = last;
        break;
      default:
        return;
    }

    event.preventDefault();
    navigation?.querySelectorAll("button")[next]?.focus();
  }
</script>

<svelte:window
  onkeydown={(event) => {
    if (event.key === "Escape") preview = undefined;
  }}
/>

{#if view?.headings.length}
  <nav
    class="headline-navigation"
    aria-label="Note headings"
    bind:this={navigation}
    onpointerleave={() => (preview = undefined)}
  >
    <div class="headline-buttons">
      {#each view.headings as heading, index}
        <button
          type="button"
          class:in-view={view.inView.has(index)}
          class:previewed={preview?.index === index}
          aria-label={`Jump to ${heading.title}`}
          aria-current={view.current === index ? "location" : undefined}
          aria-describedby={preview?.index === index ? id : undefined}
          tabindex={(focused ?? view.current) === index ? 0 : -1}
          onpointerenter={(event) => showPreview(index, event.currentTarget)}
          onfocus={(event) => {
            focused = index;
            if (event.currentTarget.matches(":focus-visible"))
              showPreview(index, event.currentTarget);
          }}
          onblur={() => {
            focused = undefined;
            if (preview?.index === index) preview = undefined;
          }}
          onkeydown={(event) => moveFocus(event, index)}
          onclick={() => jump(index)}
        >
          <span aria-hidden="true"></span>
        </button>
      {/each}
    </div>
    {#if preview && headline}
      <div {id} role="tooltip" class="headline-preview" style:--anchor={`${preview.anchor}px`}>
        <strong>{headline.title}</strong>
        {#if excerpt}<p>{excerpt}</p>{/if}
      </div>
    {/if}
  </nav>
{/if}

<style>
  .headline-navigation {
    --marker-width: 34px;
    --hover-scale: 2.4;
    --neighbor-scale: 1.7;
    --outer-scale: 1.3;
    align-items: center;
    display: flex;
    inset: 0 0 0 5px;
    pointer-events: none;
    position: absolute;
    z-index: 1;
  }

  .headline-buttons {
    display: flex;
    flex-direction: column;
    max-height: calc(100% - 16px);
    overflow-y: auto;
    overscroll-behavior: contain;
    padding-block: 4px;
    pointer-events: auto;
    scrollbar-width: none;
  }

  button {
    align-items: center;
    background: transparent;
    border: 0;
    border-radius: var(--control-radius);
    cursor: pointer;
    display: flex;
    flex: none;
    height: 16px;
    padding: 0 4px;
    width: var(--marker-width);
  }

  button:focus-visible {
    outline-offset: -2px;
  }

  button span {
    background: color-mix(in srgb, var(--secondary) 58%, var(--canvas));
    border-radius: 2px;
    height: 2px;
    transform: scaleX(var(--line-scale, 1));
    transform-origin: left;
    transition:
      transform 160ms cubic-bezier(0.16, 1, 0.3, 1),
      background-color 140ms ease-out;
    width: 10px;
  }

  button.previewed + button + button span,
  button:has(+ button + button.previewed) span {
    --line-scale: var(--outer-scale);
  }

  button.previewed + button span,
  button:has(+ button.previewed) span {
    --line-scale: var(--neighbor-scale);
  }

  button.previewed span {
    --line-scale: var(--hover-scale);
    background: var(--secondary);
  }

  button.in-view span {
    background: var(--ink);
  }

  .headline-preview {
    background: var(--elevated);
    border: 1px solid var(--divider);
    border-radius: 8px;
    color: var(--ink);
    font: 13px/1.45 var(--chrome-family);
    inset-inline-start: calc(var(--marker-width) + 4px);
    padding: 10px 12px;
    pointer-events: auto;
    position: absolute;
    top: clamp(56px, var(--anchor), max(56px, calc(100% - 56px)));
    translate: 0 -50%;
    width: min(328px, calc(100% - var(--marker-width) - 16px));
  }

  .headline-preview::before {
    content: "";
    inset: 0 100% 0 auto;
    position: absolute;
    width: 6px;
  }

  strong {
    display: block;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  p {
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    color: var(--secondary);
    display: -webkit-box;
    line-clamp: 3;
    margin: 4px 0 0;
    overflow: hidden;
    overflow-wrap: anywhere;
  }

  @media (width <= 520px) {
    .headline-navigation {
      --marker-width: 24px;
      --hover-scale: 1.4;
      --neighbor-scale: 1.28;
      --outer-scale: 1.14;
      inset-inline-start: 2px;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    button span {
      transition: none;
    }
  }
</style>
