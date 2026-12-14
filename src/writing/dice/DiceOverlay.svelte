<script lang="ts">
  import { onMount } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { formatDiceRequest, type DiceRoll } from "./dice-roll";
  import { diceFaces, dieFaceLabel } from "./dice-faces";
  import { paintDie } from "./draw-die";

  let {
    roll,
    onReveal,
    onFinish,
  }: {
    roll: DiceRoll;
    onReveal: () => void;
    onFinish: () => void;
  } = $props();

  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const tumble = reduceMotion ? 0 : 1020;
  const hold = 2400;
  const fade = reduceMotion ? 0 : 260;
  const faces = $derived(diceFaces(roll));
  const showBreakdown = $derived(roll.request.count > 1 || roll.request.sides === 100);

  const breakdown = $derived(
    roll.request.count === 1 ? faces.map(dieFaceLabel).join(" + ") : roll.values.join(" + "),
  );

  const failedCanvases = new SvelteSet<number>();
  let phase = $state<"rolling" | "result" | "leaving">("rolling");

  onMount(() => {
    const reveal = window.setTimeout(() => {
      phase = "result";
      onReveal();
    }, tumble);

    const leave = window.setTimeout(() => {
      phase = "leaving";
    }, tumble + hold);

    const finish = window.setTimeout(onFinish, tumble + hold + fade);

    return () => {
      window.clearTimeout(reveal);
      window.clearTimeout(leave);
      window.clearTimeout(finish);
    };
  });

  function dieCanvas(canvas: HTMLCanvasElement, index: number) {
    const animation = { die: faces[index], index, duration: tumble };

    return { destroy: paintDie(canvas, animation, () => failedCanvases.add(index)) };
  }
</script>

<div
  class="roll-layer"
  class:rolling={phase === "rolling"}
  class:leaving={phase === "leaving"}
  style:--tumble-duration={`${tumble}ms`}
  data-roll-style="spotlight"
  aria-hidden="true"
>
  <div class="roll-panel">
    <div class="roll-caption">
      <span>{formatDiceRequest(roll.request)}</span>
      <span>{phase === "rolling" ? "Rolling" : "Result"}</span>
    </div>

    <div class="dice" class:many={faces.length > 4} class:pool={faces.length > 12}>
      {#each faces as die, index (index)}
        {@const label = dieFaceLabel(die)}
        <div class="die">
          {#if failedCanvases.has(index)}
            <span class="face-label" data-die-face={label}>{label}</span>
          {:else}
            <canvas use:dieCanvas={index} data-die-face={label}></canvas>
          {/if}
        </div>
      {/each}
    </div>

    <div class="result" class:revealed={phase !== "rolling"}>
      <strong data-roll-total={phase === "result" ? roll.total : undefined}>{roll.total}</strong>
      {#if showBreakdown}
        <span>{breakdown}</span>
      {/if}
    </div>
  </div>
</div>

<style>
  .roll-layer {
    --die-size: clamp(72px, 15vw, 146px);
    --spotlight-shade: #18151d;
    position: absolute;
    inset: var(--window-title-bar-height, 0px) 0 0;
    z-index: 1;
    display: grid;
    place-items: center;
    padding-inline-start: var(--writing-rail-inset, 0px);
    background: radial-gradient(
      ellipse at 56% 48%,
      color-mix(in srgb, var(--spotlight-shade) 80%, transparent) 0,
      color-mix(in srgb, var(--spotlight-shade) 65%, transparent) 28%,
      color-mix(in srgb, var(--spotlight-shade) 27%, transparent) 66%,
      transparent
    );
    pointer-events: none;
    color: var(--ink);
    font-family: var(--chrome-family);
    font-variant-numeric: tabular-nums;
    transition: opacity 260ms ease;
  }

  :global(:root[data-palette="daylight"]) .roll-layer {
    --spotlight-shade: var(--desktop);
  }

  .roll-layer.leaving {
    opacity: 0;
  }

  .roll-panel {
    display: grid;
    justify-items: center;
    max-width: calc(100vw - 24px);
    padding: 10px 24px;
  }

  .roll-caption {
    display: flex;
    align-items: baseline;
    gap: 8px;
    color: var(--secondary);
    font-size: 11px;
  }

  .roll-caption span:first-child {
    color: var(--accent);
    font-family: var(--source-family, ui-monospace, monospace);
  }

  .dice {
    display: flex;
    justify-content: center;
    flex-wrap: wrap;
    column-gap: 10px;
    max-width: min(460px, 85vw);
  }

  .die {
    position: relative;
    width: var(--die-size);
    height: var(--die-size);
    isolation: isolate;
  }

  .die::before {
    content: "";
    position: absolute;
    inset: auto 21% 5% 21%;
    height: 13%;
    border-radius: 50%;
    z-index: -1;
    background: #07060b;
    filter: blur(7px);
    opacity: 0.8;
  }

  canvas {
    display: block;
    width: 100%;
    height: 100%;
    animation: die-arrive var(--tumble-duration) cubic-bezier(0.17, 0.72, 0.26, 1) both;
  }

  .face-label {
    display: grid;
    width: 100%;
    height: 100%;
    place-items: center;
    font: 650 clamp(14px, calc(var(--die-size) / 3), 34px)/1
      var(--title-family, var(--chrome-family));
    color: var(--ink);
  }

  .rolling .face-label {
    visibility: hidden;
  }

  @keyframes die-arrive {
    0% {
      transform: translate(-60%, -40%) scale(0.63);
      opacity: 0.42;
    }
    52% {
      transform: translateY(3%) scale(1.02);
      opacity: 1;
    }
    73% {
      transform: translateY(-7%) scale(0.97);
    }
    100% {
      transform: none;
      opacity: 1;
    }
  }

  .result {
    display: grid;
    justify-items: center;
    min-width: 2ch;
    min-height: 76px;
    gap: 3px;
    color: var(--ink);
    text-align: center;
    opacity: 0;
    transform: translateY(4px);
    transition:
      opacity 180ms ease,
      transform 180ms ease;
  }

  .revealed {
    opacity: 1;
    transform: none;
  }

  .result strong {
    font: 650 62px/1 var(--title-family, var(--chrome-family));
    letter-spacing: -0.035em;
  }

  .result span {
    max-width: 40ch;
    color: var(--secondary);
    font-size: 11px;
    line-height: 1.4;
    overflow-wrap: anywhere;
  }

  .many {
    --die-size: 66px;
  }
  .pool {
    --die-size: 42px;
  }

  @media (max-width: 540px) {
    .many {
      --die-size: 44px;
    }
    .pool {
      --die-size: 28px;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .roll-layer,
    .result {
      transition: none;
    }
    canvas {
      animation: none;
    }
  }
</style>
