<script lang="ts">
  import { untrack } from "svelte";
  import SearchNotes from "../campaign/search/SearchNotes.svelte";
  import CommandPalette from "./command-palette/CommandPalette.svelte";
  import WritingLayout from "./WritingLayout.svelte";
  import DiceOverlay from "./dice/DiceOverlay.svelte";
  import WritingDocument from "./WritingDocument.svelte";
  import WritingNotices from "./WritingNotices.svelte";
  import DeleteNoteDialog from "../campaign/deletion/DeleteNoteDialog.svelte";
  import RestoreNoteDialog from "../campaign/deletion/RestoreNoteDialog.svelte";
  import DraftDialogs from "../drafts/DraftDialogs.svelte";
  import NewNoteSheet from "../campaign/creation/NewNoteSheet.svelte";
  import { writingScreen, type WritingScreenProps } from "./writing-screen.svelte";
  import { createNoteRename } from "./rename/note-rename.svelte";
  import RenameNoteDialog from "./rename/RenameNoteDialog.svelte";

  const props: WritingScreenProps = $props();
  const id = $props.id();
  const screen = writingScreen(id, () => props);
  const rename = createNoteRename(screen);
  let documentPane: WritingDocument;

  screen.setRenameInteractionBlocked(() => rename.blocksNavigation);

  const {
    campaign,
    search,
    palette,
    dice,
    openSearchResult,
    closeBlocked,
    exitBlockedPath,
    keepEditing,
    closeApp,
    newNote,
    handleWindowKey,
  } = $derived(screen);

  $effect(() => {
    const activePath = screen.snapshot?.path;

    untrack(() => {
      if (rename.draft?.surface === "inline" && rename.draft.path !== activePath) {
        rename.canLeave();
      }
    });
  });

  function onWindowClick(event: MouseEvent) {
    if (event.target instanceof Element && !event.target.matches("[data-note-title-input]")) {
      rename.finishInline();
    }
  }

  function onWindowKey(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing) return;

    if (rename.draft?.surface === "dialog" || palette.view) return;

    if (handleRenameKey(event.key)) event.preventDefault();
    else handleWindowKey(event);
  }

  function handleRenameKey(key: string) {
    if (key === "Escape" && rename.draft?.surface === "inline") {
      rename.cancel();

      return true;
    }

    return key === "F6" && beginInlineRename();
  }

  function beginInlineRename() {
    const path = screen.snapshot?.path;

    if (!path) return false;

    if (!rename.begin(path, "inline") && rename.draft?.surface !== "inline") return false;

    documentPane?.revealTitle();

    return true;
  }
</script>

<svelte:window
  onclickcapture={onWindowClick}
  onkeydown={onWindowKey}
  onkeyup={(event) => (screen.commandHeld = event.metaKey)}
  onblur={() => (screen.commandHeld = false)}
/>

{#snippet searchOverlay()}
  {#if campaign}
    <SearchNotes
      {campaign}
      textSearch={search.text}
      sourceGeneration={search.generation}
      commandModifier={screen.commandModifier}
      onOpen={(result) => void openSearchResult(result)}
      onDismiss={() => void search.dismiss()}
    />
  {/if}
{/snippet}

{#snippet diceOverlay()}
  {#each [dice.active] as roll (roll)}
    {#if roll}
      <DiceOverlay {roll} onReveal={() => dice.reveal(roll)} onFinish={() => dice.finish(roll)} />
    {/if}
  {/each}
{/snippet}

<WritingLayout {screen} {rename} {diceOverlay} search={search.open ? searchOverlay : undefined}>
  <WritingNotices {screen} beforeDocument />
  <WritingDocument bind:this={documentPane} {screen} {rename} />
  <WritingNotices {screen} {rename} />
</WritingLayout>

<span class="dice-announcement" role="status" aria-atomic="true" data-dice-announcement>
  {dice.announcement}
</span>

{#if palette.view}
  <CommandPalette
    view={palette.view}
    onQuery={palette.setQuery}
    onSubmit={(view, id) => void palette.submit(view, id)}
    onDismiss={() => void palette.dismiss()}
  />
{/if}

<DeleteNoteDialog deletion={screen.deletion} notes={campaign?.notes ?? []} />
<RestoreNoteDialog restoration={screen.restoration} />

{#if rename.draft?.surface === "dialog"}
  <RenameNoteDialog {rename} />
{/if}

<DraftDialogs
  {closeBlocked}
  closeBlockedPath={exitBlockedPath}
  onKeepEditing={keepEditing}
  onDiscard={() => closeApp(true)}
/>

{#if campaign && newNote.open}
  <NewNoteSheet
    {campaign}
    creating={newNote.creating}
    onCreate={newNote.create}
    onDismiss={newNote.dismiss}
  />
{/if}

<style>
  .dice-announcement {
    position: absolute;
    inset: 0 auto auto 0;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
</style>
