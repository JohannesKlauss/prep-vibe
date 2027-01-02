<script lang="ts">
  import { untrack } from "svelte";
  import { Toaster } from "svelte-sonner";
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
  import Button from "../ui/Button.svelte";
  import PdfDialogs from "./pdfs/PdfDialogs.svelte";
  import PdfLibrary from "./pdfs/PdfLibrary.svelte";
  import { writingPdfs } from "./pdfs/writing-pdfs.svelte";
  import ExportPacketDialog from "./pdf-export/ExportPacketDialog.svelte";
  import { writingPacket } from "./pdf-export/writing-packet.svelte";

  const props: WritingScreenProps = $props();
  const id = $props.id();
  const screen = writingScreen(id, () => props, openExport);
  const rename = createNoteRename(screen);
  let documentPane: WritingDocument;
  let picker: HTMLInputElement;

  const pdfs = writingPdfs({
    campaign: () => screen.campaign,
    store: screen.workspace,
    changing: () => screen.isChangingCampaign,
    apply: screen.applyPdfChange,
    refresh: screen.refreshPdfs,
    open: async (name) => {
      if (!rename.draft) await screen.openPdf(name);
    },
    captureOpen: screen.pdfOpenIsCurrent,
  });

  const packet = writingPacket(screen, rename, () => !!pdfs.action);

  function openExport() {
    packet.open();
  }

  screen.setRenameInteractionBlocked(() => rename.blocksNavigation || !!packet.current);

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
    input,
  } = $derived(screen);

  const overlayHandlesKeys = $derived(
    rename.draft?.surface === "dialog" || pdfs.action || palette.view || packet.current,
  );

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

    if (overlayHandlesKeys) return;

    if (handleRenameKey(event.key)) event.preventDefault();
    else input.handleWindowKey(event);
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
  ondragovercapture={pdfs.onDragOver}
  ondropcapture={pdfs.onDrop}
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

{#snippet afterNotes()}
  {#if campaign}
    {@const active = screen.activeTab?.document}
    <PdfLibrary
      files={campaign.pdfs}
      active={active?.kind === "pdf" ? active.name : undefined}
      busy={pdfs.busy}
      onOpen={(name) => {
        if (rename.canLeave()) void screen.openPdf(name);
      }}
      onImport={() => picker.click()}
      onAction={pdfs.begin}
    />
  {/if}
{/snippet}

<WritingLayout
  {screen}
  {rename}
  {diceOverlay}
  {afterNotes}
  search={search.open ? searchOverlay : undefined}
>
  <WritingNotices {screen} beforeDocument />
  <WritingDocument bind:this={documentPane} {screen} {rename}>
    {#snippet importPdf()}
      <Button class="empty-pdf-import" disabled={pdfs.busy} onclick={() => picker.click()}>
        Import PDF
      </Button>
    {/snippet}
  </WritingDocument>
  <WritingNotices {screen} {rename} />
  {#if pdfs.notice}
    <div class="pdf-notice">
      <p role="alert">{pdfs.notice.message}</p>
      <Button onclick={pdfs.clearNotice}>Close</Button>
    </div>
  {/if}
</WritingLayout>

<input
  type="file"
  accept=".pdf,application/pdf"
  multiple
  hidden
  aria-label="Choose PDFs to import"
  bind:this={picker}
  onchange={({ currentTarget }) => {
    const files = Array.from(currentTarget.files ?? []);
    currentTarget.value = "";
    if (files.length) void pdfs.importFiles(files);
  }}
/>

{#if pdfs.action}
  {#key pdfs.action}
    <PdfDialogs
      action={pdfs.action}
      busy={pdfs.busy}
      onSubmit={pdfs.submit}
      onDismiss={pdfs.dismiss}
    />
  {/key}
{/if}

{#if packet.current}
  {@const request = packet.current}
  {#key request}
    <ExportPacketDialog
      active={request.active}
      campaign={request.campaign}
      reads={request.reads}
      onDismiss={() => void packet.dismiss()}
      onSaved={(path) => void packet.saved(request, path)}
    />
  {/key}
{/if}

<Toaster duration={8000} offset={{ bottom: 44 }} toastOptions={{ class: "pdf-export-toast" }} />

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
  :global(.pdf-export-toast) {
    --normal-bg: var(--elevated);
    --normal-text: var(--ink);
    --normal-border: var(--divider);
    font-family: var(--chrome-family);
  }

  :global(.pdf-export-toast[data-sonner-toast] button[data-button]) {
    background: transparent;
    color: var(--accent);
    font: inherit;
    text-decoration: underline;
  }

  :global(.pdf-export-toast[data-sonner-toast] button[data-button]:focus-visible) {
    outline: 2px solid var(--focus);
  }

  .pdf-notice {
    align-items: center;
    background: var(--chrome);
    display: flex;
    gap: 12px;
    justify-content: space-between;
    padding: 6px 12px;
  }

  .pdf-notice p {
    margin: 0;
  }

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
