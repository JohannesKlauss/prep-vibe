<script lang="ts">
  import { onMount, tick, type Snippet } from "svelte";
  import NotesRail from "./NotesRail.svelte";
  import UpdateControls from "./UpdateControls.svelte";
  import type { appUpdateControls } from "./app-update-controls.svelte";
  import type { Campaign, NotePath } from "./campaign-workspace";

  type Props = {
    campaign?: Campaign;
    selectedPath?: NotePath;
    onSelect: (path: NotePath) => void;
    updates: ReturnType<typeof appUpdateControls>;
    focusDocument: (options?: FocusOptions) => void;
    children: Snippet;
  };

  let { campaign, selectedPath, onSelect, updates, focusDocument, children }: Props = $props();

  const id = $props.id();
  const railId = `${id}-notes`;
  const viewport = window.matchMedia("(width < 840px)");
  let compact = $state(viewport.matches);
  let railOpen = $state(!viewport.matches);
  let railToggle = $state<HTMLButtonElement>();
  const overlayVisible = $derived(compact && railOpen);

  export function isOverlayVisible() {
    return overlayVisible;
  }

  export function resetRail() {
    railOpen = !compact;
  }

  export function revealRail() {
    if (!campaign) return false;

    railOpen = true;

    return true;
  }

  // Note selection chooses its own focus target after the overlay closes.
  export function hideRail() {
    railOpen = false;
  }

  function railHasFocus() {
    return document.getElementById(railId)?.contains(document.activeElement);
  }

  export function closeOverlay() {
    if (!overlayVisible) return false;

    closeRail();

    return true;
  }

  function closeRail() {
    railOpen = false;

    if (compact) {
      railToggle?.focus();
    } else if (railHasFocus()) {
      focusDocument({ preventScroll: true });
    }
  }

  export function toggleRail() {
    if (!campaign) {
      return;
    }

    if (railOpen) {
      closeRail();
    } else {
      railOpen = true;

      if (compact) {
        railToggle?.focus({ preventScroll: true });
      }
    }
  }

  function handleEscape(event: KeyboardEvent) {
    if (event.key === "Escape" && overlayVisible) {
      closeRail();
    }
  }

  onMount(() => {
    const adjust = () => {
      const railHadFocus = railHasFocus();
      compact = viewport.matches;
      railOpen = !compact;

      if (compact && railHadFocus) {
        void tick().then(() => railToggle?.focus());
      }
    };

    viewport.addEventListener("change", adjust);

    return () => viewport.removeEventListener("change", adjust);
  });
</script>

<svelte:window onkeydown={handleEscape} />

<div
  class="window"
  class:with-campaign={campaign}
  class:with-wide-rail={campaign && !compact && railOpen}
>
  {#if campaign}
    <header>
      <button
        class="rail-toggle"
        type="button"
        aria-label="Notes rail"
        aria-controls={railId}
        aria-expanded={overlayVisible}
        bind:this={railToggle}
        onclick={toggleRail}
      >
        <span class="rail-icon" aria-hidden="true"></span>
        Notes
      </button>
    </header>
    <div id={railId} class="rail" class:overlay={overlayVisible} hidden={!railOpen}>
      <NotesRail hidden={!railOpen} notes={campaign.notes} current={selectedPath} {onSelect} />
      {#if updates.offer}
        <UpdateControls
          inRail
          offer={updates.offer}
          stage={updates.stage}
          feedback={updates.feedback}
          open={updates.open}
          activate={updates.activate}
          check={() => void updates.check("menu")}
          install={updates.install}
          dismiss={updates.dismiss}
        />
      {/if}
    </div>
    {#if overlayVisible}
      <button
        class="scrim"
        type="button"
        aria-label="Close notes rail"
        tabindex="-1"
        onclick={closeRail}
      ></button>
    {/if}
  {/if}
  <div class="reading-pane" inert={overlayVisible}>
    {@render children()}
  </div>
</div>

<style>
  .window {
    background: var(--canvas);
    display: grid;
    grid-template-areas: "document";
    grid-template-rows: minmax(0, 1fr);
    height: 100dvh;
    isolation: isolate;
    position: relative;
  }

  .with-wide-rail {
    grid-template-areas: "rail document";
    grid-template-columns: var(--rail-width) minmax(0, 1fr);
  }

  header {
    display: none;
  }

  button {
    border: 1px solid var(--divider);
    border-radius: var(--control-radius);
    background: transparent;
    color: var(--ink);
    cursor: pointer;
    font: inherit;
    padding: 6px 11px;
  }

  button:hover {
    background: var(--hover);
  }

  .rail-icon {
    border: 1px solid currentColor;
    border-radius: 2px;
    display: inline-block;
    height: 11px;
    position: relative;
    width: 14px;
  }

  .rail-icon::before {
    border-inline-end: 1px solid currentColor;
    content: "";
    inset: 0 auto 0 4px;
    position: absolute;
  }

  .rail {
    background: var(--rail);
    border-inline-end: 1px solid var(--divider);
    display: grid;
    grid-area: rail;
    grid-template-rows: minmax(0, 1fr) auto;
    min-height: 0;
    width: var(--rail-width);
  }

  .reading-pane {
    display: flex;
    flex-direction: column;
    grid-area: document;
    min-height: 0;
    min-width: 0;
    position: relative;
  }

  @media (width < 840px) {
    .with-campaign {
      grid-template-areas: "toolbar" "document";
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: 45px minmax(0, 1fr);
    }

    header {
      align-items: center;
      border-bottom: 1px solid var(--divider);
      display: flex;
      grid-area: toolbar;
      padding-inline: var(--footer-inset);
      position: relative;
      z-index: 3;
    }

    .rail-toggle {
      align-items: center;
      display: inline-flex;
      gap: 6px;
    }

    .rail.overlay {
      box-shadow: 12px 0 32px rgb(0 0 0 / 30%);
      inset: 45px auto 0 0;
      position: absolute;
      z-index: 2;
    }

    .scrim {
      background: rgb(0 0 0 / 24%);
      border: 0;
      border-radius: 0;
      inset: 45px 0 0;
      position: absolute;
      z-index: 1;
    }

    .scrim:hover {
      background: rgb(0 0 0 / 24%);
    }
  }
</style>
