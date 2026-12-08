<script lang="ts">
  import SearchNotes from "../campaign/search/SearchNotes.svelte";
  import WritingLayout from "./WritingLayout.svelte";
  import WritingDocument from "./WritingDocument.svelte";
  import WritingNotices from "./WritingNotices.svelte";
  import DeleteNoteDialog from "../campaign/deletion/DeleteNoteDialog.svelte";
  import RestoreNoteDialog from "../campaign/deletion/RestoreNoteDialog.svelte";
  import DraftDialogs from "../drafts/DraftDialogs.svelte";
  import NewNoteSheet from "../campaign/creation/NewNoteSheet.svelte";
  import { writingScreen, type WritingScreenProps } from "./writing-screen.svelte";

  const props: WritingScreenProps = $props();
  const id = $props.id();
  const screen = writingScreen(id, () => props);

  const {
    campaign,
    search,
    openSearchResult,
    review,
    choiceError,
    choosing,
    closeBlocked,
    exitBlockedPath,
    cancelRecovered,
    chooseConflict,
    keepEditing,
    closeApp,
    newNote,
    handleWindowKey,
  } = $derived(screen);
</script>

<svelte:window
  onkeydown={handleWindowKey}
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

<WritingLayout {screen} search={search.open ? searchOverlay : undefined}>
  <WritingNotices {screen} beforeDocument />
  <WritingDocument {screen} />
  <WritingNotices {screen} />
</WritingLayout>

<DeleteNoteDialog deletion={screen.deletion} notes={campaign?.notes ?? []} />
<RestoreNoteDialog restoration={screen.restoration} />

<DraftDialogs
  conflict={review?.conflict}
  recovered={review?.origin === "recovered"}
  {choiceError}
  {choosing}
  {closeBlocked}
  closeBlockedPath={exitBlockedPath}
  onCancelRecovered={cancelRecovered}
  onChoose={chooseConflict}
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
