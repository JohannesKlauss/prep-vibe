<script lang="ts">
  import NotesRail from "./NotesRail.svelte";
  import NoteTabs from "./NoteTabs.svelte";
  import UpdateControls from "./UpdateControls.svelte";
  import type { WritingScreenModel } from "./writing-screen.svelte";
  import type { Snippet } from "svelte";

  let { screen, children }: { screen: WritingScreenModel; children: Snippet } = $props();

  const {
    nativeTitleBar,
    compact,
    parentRoom,
    campaign,
    emptyCampaign,
    tabs,
    commandHeld,
    railOpen,
    activeTab,
    overlayVisible,
    id,
    railId,
    currentRailNote,
    updates,
    toggleRail,
    activateNoteTab,
    closeNoteTab,
    openNote,
    closeRail,
    changeRoomParent,
    selectRoomParent,
  } = $derived(screen);

  const updateInRail = $derived(campaign && !emptyCampaign && railOpen && !parentRoom);
</script>

<div
  class="window"
  class:with-toolbar={nativeTitleBar ||
    (compact && campaign && !emptyCampaign) ||
    tabs.length ||
    (updates.offer && !updateInRail)}
  class:native-title-bar={nativeTitleBar}
  class:command-held={commandHeld}
  class:with-wide-rail={campaign && !emptyCampaign && railOpen && !overlayVisible}
>
  <header data-tauri-drag-region={nativeTitleBar ? "" : undefined}>
    {#if campaign && !emptyCampaign && (compact || tabs.length > 0)}
      <button
        class="rail-toggle"
        type="button"
        aria-label="Notes rail"
        aria-controls={railId}
        aria-expanded={railOpen}
        bind:this={() => screen.railToggle, (element) => (screen.railToggle = element ?? undefined)}
        onclick={toggleRail}
      >
        <span class="rail-icon" aria-hidden="true"></span>
      </button>
    {/if}
    {#if campaign && tabs.length}
      <NoteTabs
        prefix={id}
        {tabs}
        active={activeTab?.id}
        notes={campaign.notes}
        {commandHeld}
        onActivate={activateNoteTab}
        onClose={(tab) => void closeNoteTab(tab)}
      />
    {/if}
    <div class="titlebar-drag-space" data-tauri-drag-region={nativeTitleBar ? "" : undefined}></div>
    {#if updates.offer && !updateInRail}
      <UpdateControls {updates} />
    {/if}
  </header>
  {#if campaign && !emptyCampaign}
    <div id={railId} class="rail" class:overlay={overlayVisible} hidden={!railOpen}>
      <NotesRail
        hidden={!railOpen}
        notes={campaign.notes}
        current={currentRailNote}
        {parentRoom}
        onParentSelect={selectRoomParent}
        onParentDrop={(room, parent) => void changeRoomParent(room, parent)}
        onSelect={(path) => openNote(path)}
      />
      {#if updates.offer && updateInRail}
        <UpdateControls {updates} inRail />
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

  .with-toolbar {
    --window-title-bar-height: 44px;
    grid-template-areas: "toolbar" "document";
    grid-template-rows: var(--window-title-bar-height) minmax(0, 1fr);
  }

  .with-wide-rail {
    grid-template-areas: "rail document";
    grid-template-columns: var(--rail-width) minmax(0, 1fr);
  }

  .with-wide-rail.with-toolbar {
    grid-template-areas: "toolbar toolbar" "rail document";
  }

  header {
    display: none;
  }

  .with-toolbar header {
    align-items: center;
    background: var(--canvas);
    display: flex;
    gap: 8px;
    grid-area: toolbar;
    min-width: 0;
    padding-inline: 12px 16px;
  }

  .native-title-bar header {
    padding-inline-start: 94px;
  }

  .titlebar-drag-space {
    align-self: stretch;
    flex: 1;
    min-width: 8px;
  }

  button.rail-toggle {
    align-items: center;
    border: 0;
    color: var(--secondary);
    display: grid;
    flex: none;
    height: 28px;
    padding: 0;
    place-items: center;
    width: 27px;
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
    border-start-end-radius: 8px;
    display: grid;
    grid-area: rail;
    grid-template-rows: minmax(0, 1fr) auto;
    min-height: 0;
    overflow: hidden;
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

  .window.command-held :global([data-note-path]) {
    cursor: pointer;
  }

  @media (width < 840px) {
    header {
      position: relative;
      z-index: 3;
    }
  }

  .rail.overlay {
    box-shadow: 12px 0 32px rgb(0 0 0 / 30%);
    inset: var(--window-title-bar-height) auto 0 0;
    position: absolute;
    z-index: 2;
  }

  .scrim {
    background: rgb(0 0 0 / 24%);
    border: 0;
    border-radius: 0;
    inset: var(--window-title-bar-height) 0 0;
    position: absolute;
    z-index: 1;
  }

  .scrim:hover {
    background: rgb(0 0 0 / 24%);
  }
</style>
