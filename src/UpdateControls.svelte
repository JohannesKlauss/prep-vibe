<script module lang="ts">
  export type UpdateStage = "available" | "downloading" | "ready" | "installing" | "restarting";

  export type UpdateFeedback = { message: string; action?: "check" | "download" };
</script>

<script lang="ts">
  import { tick } from "svelte";
  import type { UpdateOffer } from "./tauri-update";

  type Props = {
    offer?: UpdateOffer;
    stage: UpdateStage;
    feedback?: UpdateFeedback;
    open: boolean;
    inRail?: boolean;
    activate: () => void;
    check: () => void;
    install: () => void;
    dismiss: () => void;
  };

  let {
    offer,
    stage,
    feedback,
    open,
    inRail = false,
    activate,
    check,
    install,
    dismiss,
  }: Props = $props();

  const controlsId = $props.id();
  let icon = $state<HTMLButtonElement>();
  const busy = $derived(stage === "installing" || stage === "restarting");
  const label = $derived(offer ? `Update Prep Vibe to ${offer.version}` : "Prep Vibe update");

  function close() {
    dismiss();
    void tick().then(() => icon?.focus());
  }

  function escape(event: KeyboardEvent) {
    if (event.key === "Escape" && open && !busy) {
      event.stopPropagation();
      close();
    }
  }
</script>

<div class:rail-update={inRail} class:standalone={!inRail}>
  {#if inRail}
    <button
      class="icon"
      bind:this={icon}
      type="button"
      aria-label={label}
      title={label}
      aria-expanded={open}
      aria-controls={open ? controlsId : undefined}
      onclick={open && !busy ? close : activate}
      onkeydown={escape}
    >
      <svg
        width="17"
        height="17"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M5.2 17a4 4 0 0 1 .8-7.9 6.1 6.1 0 0 1 11.6-1.6A4.9 4.9 0 0 1 19 17" />
        <path d="M12 12v9m-3-3 3 3 3-3" />
      </svg>
    </button>
  {/if}
  {#if open}
    <section id={controlsId} aria-label="Prep Vibe update">
      {#if offer}
        <h2>Prep Vibe {offer.version}</h2>
      {/if}
      {#if feedback}
        <p role="status">{feedback.message}</p>
      {:else if stage === "downloading"}
        <p role="status">Downloading update…</p>
      {:else if stage === "installing"}
        <p role="status">Saving and installing…</p>
      {:else if stage === "restarting"}
        <p role="status">Restarting Prep Vibe…</p>
      {/if}
      {#if !busy}
        <div class="actions">
          {#if stage === "ready" && offer}
            <button type="button" class="primary" onclick={install} onkeydown={escape}
              >Install and Restart</button
            >
          {:else if stage === "available" && offer && feedback?.action !== "check"}
            <button type="button" class="primary" onclick={activate} onkeydown={escape}
              >{feedback?.action === "download" ? "Retry Download" : "Download"}</button
            >
          {/if}
          {#if feedback?.action === "check"}
            <button type="button" class="primary" onclick={check} onkeydown={escape}
              >Check Again</button
            >
          {/if}
          <button type="button" onclick={close} onkeydown={escape}
            >{offer ? "Later" : "Close"}</button
          >
        </div>
      {/if}
    </section>
  {/if}
</div>

<style>
  .rail-update {
    position: relative;
    justify-self: stretch;
    display: flex;
    justify-content: flex-end;
    padding: 5px 12px 9px;
  }

  section {
    background: var(--elevated);
    border: 1px solid var(--divider);
    border-radius: 8px;
    padding: 11px;
  }

  .rail-update section {
    position: absolute;
    bottom: 100%;
    inset-inline: 8px;
    z-index: 1;
  }

  .standalone {
    max-width: 290px;
  }

  h2 {
    font-size: 13px;
    margin: 0 0 8px;
  }

  p {
    margin: 0 0 8px;
    color: var(--secondary);
    overflow-wrap: anywhere;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }

  button {
    background: transparent;
    border: 1px solid var(--divider);
    border-radius: var(--control-radius);
    color: var(--ink);
    cursor: pointer;
    font: inherit;
    min-height: 28px;
    padding: 3px 8px;
  }

  button:hover {
    background: var(--hover);
  }

  .primary {
    background: var(--accent);
    border-color: transparent;
    color: var(--primary-ink);
  }

  .primary:hover {
    background: var(--focus);
  }

  .icon {
    align-items: center;
    border-color: transparent;
    color: var(--accent);
    display: inline-flex;
    justify-content: center;
    min-height: 30px;
    min-width: 30px;
    padding: 3px;
  }
</style>
