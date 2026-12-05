<script lang="ts">
  import WritingLayout from "./WritingLayout.svelte";
  import WritingDocument from "./WritingDocument.svelte";
  import WritingNotices from "./WritingNotices.svelte";
  import DraftDialogs from "./DraftDialogs.svelte";
  import NewNoteSheet from "./NewNoteSheet.svelte";
  import { writingScreen, type WritingScreenProps } from "./writing-screen.svelte";

  const props: WritingScreenProps = $props();
  const id = $props.id();
  const screen = writingScreen(id, () => props);

  const {
    campaign,
    review,
    choiceError,
    choosing,
    closeBlocked,
    exitBlockedSession,
    cancelRecovered,
    chooseConflict,
    keepEditing,
    closeApp,
    newNoteOpen,
    creatingNote,
    createNote,
    dismissNewNote,
    handleWindowKey,
  } = $derived(screen);
</script>

<svelte:window
  onkeydown={handleWindowKey}
  onkeyup={(event) => (screen.commandHeld = event.metaKey)}
  onblur={() => (screen.commandHeld = false)}
/>

<WritingLayout {screen}>
  <WritingNotices {screen} beforeDocument />
  <WritingDocument {screen} />
  <WritingNotices {screen} />
</WritingLayout>

<DraftDialogs
  conflict={review?.conflict}
  recovered={review?.origin === "recovered"}
  {choiceError}
  {choosing}
  {closeBlocked}
  closeBlockedPath={exitBlockedSession?.snapshot.path}
  onCancelRecovered={cancelRecovered}
  onChoose={chooseConflict}
  onKeepEditing={keepEditing}
  onDiscard={() => closeApp(true)}
/>

{#if campaign && newNoteOpen}
  <NewNoteSheet
    {campaign}
    creating={creatingNote}
    onCreate={createNote}
    onDismiss={dismissNewNote}
  />
{/if}
