<script lang="ts">
  import { Dialog, Tabs } from "bits-ui";
  import NotesRail from "../campaign/rail/NotesRail.svelte";
  import NoteTabs from "./note-tabs/NoteTabs.svelte";
  import UpdateControls from "../updates/UpdateControls.svelte";
  import type { WritingScreenModel } from "./writing-screen.svelte";
  import type { Snippet } from "svelte";
  import type { NoteRename } from "./rename/note-rename.svelte";

  let {
    screen,
    rename,
    children,
    search,
  }: {
    screen: WritingScreenModel;
    rename: NoteRename;
    children: Snippet;
    search?: Snippet;
  } = $props();

  const {
    nativeTitleBar,
    compact,
    choosingParentFor,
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
    changeNoteParent,
    selectNoteParent,
  } = $derived(screen);

  let railSheet = $state<HTMLDivElement | null>(null);

  function selectTab(value: string) {
    const tab = tabs.find(({ id }) => id === value);

    if (tab && rename.canLeave()) activateNoteTab(tab.id);
  }

  const updateInRail = $derived(campaign && !emptyCampaign && railOpen && !choosingParentFor);
</script>

<Tabs.Root activationMode="manual" loop bind:value={() => activeTab?.id ?? "", selectTab}>
  {#snippet child({ props })}
    <div
      {...props}
      class="window"
      class:with-toolbar={nativeTitleBar ||
        campaign ||
        tabs.length ||
        (updates.offer && !updateInRail)}
      class:native-title-bar={nativeTitleBar}
      class:command-held={commandHeld && !search}
      class:with-wide-rail={campaign && !emptyCampaign && railOpen && !overlayVisible}
    >
      <header inert={overlayVisible} data-tauri-drag-region={nativeTitleBar ? "" : undefined}>
        {#if campaign && !emptyCampaign && (compact || tabs.length > 0)}
          <button
            class="rail-toggle"
            type="button"
            aria-label="Notes rail"
            aria-controls={railId}
            aria-expanded={railOpen}
            bind:this={
              () => screen.railToggle, (element) => (screen.railToggle = element ?? undefined)
            }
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
            commandHeld={commandHeld && !search}
            onActivate={selectTab}
            onClose={(tab) => {
              if (rename.canLeave()) void closeNoteTab(tab);
            }}
          />
        {/if}
        <div
          class="titlebar-drag-space"
          data-tauri-drag-region={nativeTitleBar ? "" : undefined}
        ></div>
        {#if campaign}
          <button
            class="search-toggle"
            type="button"
            aria-label="Search Notes…"
            aria-keyshortcuts={screen.commandModifier === "⌘" ? "Meta+O" : "Control+O"}
            title={`Search Notes… (${screen.commandModifier}O)`}
            onclick={() => {
              if (rename.canLeave()) screen.search.toggle();
            }}><span class="search-icon" aria-hidden="true"></span></button
          >
          <button
            class="palette-toggle"
            type="button"
            aria-label="Open Command Palette"
            aria-haspopup="dialog"
            aria-keyshortcuts={screen.commandModifier === "⌘" ? "Meta+P" : "Control+P"}
            title={`Command Palette (${screen.commandModifier}P)`}
            onclick={(event) => void screen.palette.toggle(event.currentTarget)}
          >
            <kbd aria-hidden="true">{screen.commandModifier}P</kbd>
          </button>
        {/if}
        {#if updates.offer && !updateInRail}
          <UpdateControls {updates} />
        {/if}
      </header>
      {#if campaign && !emptyCampaign}
        <Dialog.Root
          bind:open={
            () => overlayVisible,
            (open) => {
              if (!open) closeRail();
            }
          }
        >
          <Dialog.Overlay>
            {#snippet child({ props })}
              <div {...props} class="rail-scrim"></div>
            {/snippet}
          </Dialog.Overlay>
          <Dialog.Content
            id={railId}
            forceMount
            preventScroll={false}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              if (!choosingParentFor) railSheet?.focus({ preventScroll: true });
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (compact && !search) screen.railToggle?.focus({ preventScroll: true });
            }}
            onInteractOutside={(event) => {
              if (!(event.target instanceof HTMLElement && event.target.matches(".rail-scrim"))) {
                event.preventDefault();
              }
            }}
          >
            {#snippet child({ props, open })}
              <div
                {...props}
                class="rail"
                class:overlay={open}
                hidden={!railOpen}
                role={open ? "dialog" : undefined}
                aria-modal={open || undefined}
                aria-label={open ? "Notes rail" : undefined}
                tabindex="-1"
                bind:this={railSheet}
              >
                <NotesRail
                  hidden={!railOpen}
                  notes={campaign.notes}
                  hierarchy={screen.noteHierarchy}
                  current={currentRailNote}
                  {choosingParentFor}
                  onParentSelect={selectNoteParent}
                  onParentDrop={(child, parent) => void changeNoteParent(child, parent)}
                  onSelect={(path) => {
                    if (rename.canLeave()) void openNote(path);
                  }}
                  onDelete={screen.deletion.requestDelete}
                  onRename={(path) => rename.begin(path, "dialog")}
                />
                {#if updates.offer && updateInRail}
                  <UpdateControls {updates} inRail />
                {/if}
                {#if open}
                  <Dialog.Close aria-label="Close notes rail">
                    {#snippet child({ props: closeProps })}
                      <button {...closeProps} class="rail-toggle rail-close" type="button">
                        <span class="rail-icon" aria-hidden="true"></span>
                      </button>
                    {/snippet}
                  </Dialog.Close>
                {/if}
              </div>
            {/snippet}
          </Dialog.Content>
        </Dialog.Root>
      {/if}
      <div class="reading-pane" inert={overlayVisible}>
        {@render children()}
      </div>
      {@render search?.()}
    </div>
  {/snippet}
</Tabs.Root>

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
    --search-inline-start: var(--rail-width);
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

  .search-toggle,
  .palette-toggle {
    border: 0;
    color: var(--secondary);
    display: grid;
    flex: none;
    height: 28px;
    padding: 0 2px 2px 0;
    place-items: center;
    width: 28px;
  }

  .palette-toggle {
    padding: 0 5px;
    width: auto;
    min-width: 44px;
  }

  .palette-toggle kbd {
    font: 600 11px/1 var(--chrome-family);
  }

  .search-icon {
    border: 1.5px solid currentColor;
    border-radius: 50%;
    height: 11px;
    position: relative;
    width: 11px;
  }

  .search-icon::after {
    background: currentColor;
    border-radius: 1px;
    bottom: -2px;
    content: "";
    height: 1.5px;
    position: absolute;
    right: -4px;
    transform: rotate(45deg);
    width: 5px;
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

  .rail[hidden] {
    display: none;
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
    inset: var(--window-title-bar-height, 0px) auto 0 0;
    position: absolute;
    z-index: 2;
  }

  .rail .rail-close {
    inset-block-start: 2px;
    inset-inline-end: 6px;
    position: absolute;
  }

  .rail-scrim {
    background: rgb(0 0 0 / 24%);
    inset: var(--window-title-bar-height, 0px) 0 0;
    position: absolute;
    z-index: 1;
  }
</style>
