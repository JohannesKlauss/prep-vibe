<script lang="ts">
  import { Tooltip } from "bits-ui";
  import { observeHeadlines, type VisibleHeadlines, type WatchHeadlines } from "./note-headlines";

  let { watchEditor, reader }: { watchEditor?: WatchHeadlines; reader?: HTMLElement } = $props();

  const preview = Tooltip.createTether<number>();
  let view = $state.raw<VisibleHeadlines>();
  let focused = $state<number>();
  let navigation = $state<HTMLElement>();

  $effect(() => {
    view = undefined;
    focused = undefined;

    const publish = (result: VisibleHeadlines) => (view = result);

    return reader ? observeHeadlines({ reader }, publish) : watchEditor?.(publish);
  });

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

{#if view?.stickyTitle}
  <div class="sticky-heading" aria-hidden="true">{view.stickyTitle}</div>
{/if}

{#if view?.headings.length}
  <nav class="headline-navigation" aria-label="Note headings" bind:this={navigation}>
    <Tooltip.Provider delayDuration={0} ignoreNonKeyboardFocus>
      <Tooltip.Root tether={preview}>
        {#snippet children({ open, payload })}
          <div class="headline-buttons">
            {#each view?.headings ?? [] as heading, index}
              <Tooltip.Trigger
                payload={index}
                tabindex={(focused ?? view?.current) === index ? 0 : -1}
                aria-label={`Jump to ${heading.title}`}
                aria-current={view?.current === index ? "location" : undefined}
                onfocus={() => (focused = index)}
                onblur={() => (focused = undefined)}
                onkeydown={(event) => moveFocus(event, index)}
                onclick={() => view?.jump(index)}
              >
                {#snippet child({ props })}
                  <button {...props} class:in-view={view?.inView.has(index)}>
                    <span aria-hidden="true"></span>
                  </button>
                {/snippet}
              </Tooltip.Trigger>
            {/each}
          </div>
          <Tooltip.Content
            role="tooltip"
            class="headline-preview"
            side="right"
            sideOffset={4}
            collisionPadding={8}
          >
            {#if open && payload !== null}
              {@const headline = view?.headings[payload]}
              {#if headline}
                {@const excerpt = headline.excerpt()}
                <strong>{headline.title}</strong>
                {#if excerpt}<p>{excerpt}</p>{/if}
              {/if}
            {/if}
          </Tooltip.Content>
        {/snippet}
      </Tooltip.Root>
    </Tooltip.Provider>
  </nav>
{/if}

<style>
  .sticky-heading {
    border-block-end: 1px solid var(--divider);
    color: var(--secondary);
    font: 600 13px / calc(var(--sticky-heading-height) - 1px) var(--chrome-family);
    inset: 0 0 auto;
    overflow: hidden;
    padding-inline: max(var(--editor-gutter), (100% - var(--note-text-width)) / 2);
    pointer-events: none;
    position: absolute;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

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

  .headline-buttons :global(button[data-state$="-open"] + button + button span),
  .headline-buttons :global(button:has(+ button + button[data-state$="-open"]) span) {
    --line-scale: var(--outer-scale);
  }

  .headline-buttons :global(button[data-state$="-open"] + button span),
  .headline-buttons :global(button:has(+ button[data-state$="-open"]) span) {
    --line-scale: var(--neighbor-scale);
  }

  button[data-state$="-open"] span {
    --line-scale: var(--hover-scale);
    background: var(--secondary);
  }

  button.in-view span {
    background: var(--ink);
  }

  .headline-navigation :global(.headline-preview) {
    background: var(--elevated);
    border: 1px solid var(--divider);
    border-radius: 8px;
    color: var(--ink);
    font: 13px/1.45 var(--chrome-family);
    padding: 10px 12px;
    width: min(328px, calc(100vw - var(--marker-width) - 16px));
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
