<script lang="ts">
  import { CloudDownload, RotateCw } from "@lucide/svelte";
  import { Tooltip } from "bits-ui";
  import TooltipButton from "./TooltipButton.svelte";
  import type { appUpdateControls } from "./app-update-controls.svelte";

  let {
    updates,
    inRail = false,
  }: { updates: ReturnType<typeof appUpdateControls>; inRail?: boolean } = $props();

  const { offer, stage, progress, canActivate, feedback } = $derived(updates);
  const downloading = $derived(stage === "downloading");
  const downloaded = $derived(
    stage === "ready" || stage === "restarting" || stage === "installing",
  );
  const label = $derived(
    {
      downloading:
        progress === undefined ? "Downloading update…" : `Downloading update… ${progress}%`,
      ready: `Install and restart Prep Vibe (${offer?.version})`,
      installing: "Saving and installing…",
      restarting: "Restarting Prep Vibe…",
      available: feedback?.action === "check" ? "Check for updates again" : "Retry update download",
    }[stage],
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
