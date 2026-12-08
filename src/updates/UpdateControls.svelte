<script lang="ts">
  import { CloudDownload, RotateCw } from "@lucide/svelte";
  import { Tooltip } from "bits-ui";
  import TooltipButton from "../ui/TooltipButton.svelte";
  import type { appUpdateControls } from "./app-update-controls.svelte";

  let {
    updates,
    inRail = false,
  }: { updates: ReturnType<typeof appUpdateControls>; inRail?: boolean } = $props();

  const { stage, progress, canActivate, label } = $derived(updates);
  const downloading = $derived(stage === "downloading");

  const downloaded = $derived(
    stage === "ready" || stage === "restarting" || stage === "installing",
  );
</script>

<div class="update" class:rail-update={inRail}>
  <Tooltip.Provider delayDuration={180} ignoreNonKeyboardFocus>
    <TooltipButton {label} unavailable={!canActivate} onclick={updates.activate}>
      <span class="icon" aria-hidden="true">
        {#if downloaded}
          <RotateCw size={16} />
        {:else}
          <CloudDownload size={downloading ? 12 : 16} />
        {/if}
        {#if downloading}
          <svg
            class:indeterminate={progress === undefined}
            class="progress-ring"
            width="25"
            height="25"
            viewBox="0 0 28 28"
            fill="none"
            stroke-width="1.5"
          >
            <circle class="track" cx="14" cy="14" r="12" />
            <circle
              class="progress"
              cx="14"
              cy="14"
              r="12"
              pathLength="100"
              stroke-dasharray={`${progress ?? 25} 100`}
              stroke-linecap="round"
              transform="rotate(-90 14 14)"
            />
          </svg>
        {/if}
      </span>
    </TooltipButton>
  </Tooltip.Provider>
</div>

<style>
  .update {
    display: flex;
    flex: none;
  }

  .rail-update {
    justify-content: flex-end;
    padding: 5px 12px 9px;
  }

  .update :global([data-slot="button"]) {
    height: 30px;
    padding: 0;
    width: 30px;
  }

  .update :global([aria-disabled="true"]) {
    cursor: default;
  }

  .icon {
    color: var(--accent);
    display: grid;
    place-items: center;
    position: relative;
  }

  .progress-ring {
    position: absolute;
  }

  .track {
    stroke: var(--divider);
  }

  .progress {
    stroke: currentColor;
  }

  .indeterminate {
    animation: rotate 1s linear infinite;
  }

  @keyframes rotate {
    to {
      transform: rotate(360deg);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .indeterminate {
      animation: none;
    }
  }
</style>
