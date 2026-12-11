<script lang="ts">
  import { Result } from "@praha/byethrow";
  import Button from "../../ui/Button.svelte";
  import {
    dice,
    makeRandomTable,
    randomTableLayouts,
    rollValues,
    type Die,
    type RandomTable,
  } from "./random-table";
  import RandomTableLayout from "./RandomTableLayout.svelte";

  let {
    table,
    onSave,
    onCancel,
  }: {
    table?: RandomTable;
    onSave: (value: RandomTable) => boolean;
    onCancel: () => void;
  } = $props();

  const initial = () => table;

  let setup = $state({
    name: initial()?.name ?? "",
    die: initial()?.die ?? 4,
    columns: initial()?.columns ?? 2,
  });

  let entries = $state(initial()?.outcomes.map(({ text }) => text) ?? []);
  let error = $state("");

  const values = $derived(rollValues(setup.die));
  const listEditor = $derived(values.length > 20);
  const filled = $derived(entries.filter((entry) => entry.trim()).length);

  function chooseDie(die: Die) {
    setup.die = die;

    if (!randomTableLayouts(die).some(({ columns }) => columns === setup.columns)) {
      setup.columns = 1;
    }

    error = "";
  }

  function pasteOutcomes(event: ClipboardEvent & { currentTarget: HTMLTextAreaElement }) {
    const source = event.clipboardData?.getData("text/plain") ?? "";
    const lines = source.trimEnd().split(/\r?\n/);

    if (lines.length < 2 || lines.length > values.length) return;

    const numbered = lines.map((line, index) => {
      const prefix = `${values[index]}.`;
      const trimmed = line.trim();

      if (trimmed === prefix) return "";

      if (trimmed.startsWith(prefix + " ")) return trimmed.slice(prefix.length + 1);
    });

    if (numbered.includes(undefined)) return;

    event.preventDefault();
    const field = event.currentTarget;
    field.setRangeText(numbered.join("\n"), field.selectionStart, field.selectionEnd, "end");
    entries = field.value.split("\n");
    error = "";
  }

  function submit(event: SubmitEvent) {
    event.preventDefault();

    const outcomes = listEditor
      ? entries.slice(0, entries.findLastIndex((entry) => entry?.trim()) + 1)
      : values.map((_, index) => entries[index] ?? "");

    const table = makeRandomTable({ ...setup, entries: outcomes });

    if (Result.isFailure(table)) {
      error = {
        "invalid-name": "Enter a table name on one line.",
        "invalid-outcomes": `Enter ${values.length} outcomes, one per line.`,
        "invalid-layout": "Choose a layout for this die.",
        "invalid-die": "Choose a supported die.",
      }[table.error];
    } else if (!onSave(table.value)) {
      error = "The table could not be saved. Your entries are still here.";
    }
  }
</script>

<form class="table-form" data-random-table-form onsubmit={submit} oninput={() => (error = "")}>
  <h2>{table ? "Edit random table" : "New random table"}</h2>
  <div class="settings">
    <input
      class="table-name"
      aria-label="Table name"
      bind:value={setup.name}
      required
      placeholder="Table name"
    />
    <select
      aria-label="Die"
      value={setup.die}
      onchange={(event) => {
        const die = dice.find((value) => value === Number(event.currentTarget.value));

        if (die !== undefined) chooseDie(die);
      }}
    >
      {#each dice as die (die)}
        <option value={die}>d{die}</option>
      {/each}
    </select>
    <RandomTableLayout
      die={setup.die}
      columns={setup.columns}
      onChange={(columns) => (setup.columns = columns)}
    />
  </div>

  {#if listEditor}
    <label class="paste">
      <span class="outcome-title"
        >Outcomes <span aria-hidden="true">{filled} / {values.length}</span></span
      >
      <textarea
        aria-label="Outcomes"
        value={entries.join("\n")}
        oninput={(event) => (entries = event.currentTarget.value.split("\n"))}
        onpaste={pasteOutcomes}
        rows="5"
        spellcheck="false"
        placeholder="Write or paste one outcome per line."></textarea>
    </label>
  {:else}
    <div class="grid" style:--columns={setup.columns} role="group" aria-label="Outcomes">
      {#each values as value, index (value)}
        <label class="entry">
          <span aria-hidden="true">{value}.</span>
          <input
            value={entries[index] ?? ""}
            aria-label={`Outcome ${value}`}
            oninput={(event) => (entries[index] = event.currentTarget.value)}
          />
        </label>
      {/each}
    </div>
  {/if}

  {#if error}<p class="error" role="alert">{error}</p>{/if}

  <footer>
    <Button class="secondary" onclick={onCancel}>Cancel</Button>
    <Button type="submit" class="primary">{table ? "Save table" : "Insert table"}</Button>
  </footer>
</form>

<style>
  .table-form {
    margin-block: 0.6em;
    padding: 12px;
    color: var(--ink);
    box-sizing: border-box;
    font: 13px/1.35 var(--chrome-family);
  }

  h2 {
    margin: 0 0 10px;
    color: var(--ink);
    font: 650 16px/1.3 var(--chrome-family);
  }

  .settings,
  footer {
    display: flex;
    gap: 8px;
    align-items: end;
    flex-wrap: wrap;
  }

  label {
    display: grid;
    gap: 4px;
    color: var(--secondary);
    font-size: 12px;
  }

  .table-name {
    flex: 1 1 150px;
  }

  input,
  select,
  textarea {
    min-width: 0;
    width: 100%;
    border: 1px solid var(--divider);
    border-radius: var(--control-radius);
    background: var(--canvas);
    color: var(--ink);
    font: inherit;
    padding: 6px 7px;
  }

  input,
  select {
    min-height: 31px;
  }

  select {
    width: auto;
  }

  input::placeholder,
  textarea::placeholder {
    color: var(--secondary);
  }

  .table-form :is(input, textarea):focus-visible {
    background: var(--canvas);
    border-color: var(--focus);
  }

  textarea {
    resize: vertical;
    min-height: 100px;
    font: 14px/1.45 var(--prose-family);
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(var(--columns), minmax(0, 1fr));
    max-height: 224px;
    overflow: auto;
    gap: 4px;
  }

  .grid,
  .paste,
  footer {
    margin-top: 10px;
  }

  .entry {
    display: flex;
    align-items: baseline;
    gap: 0;
    padding-inline-start: 5px;
    border-radius: var(--control-radius);
    border: 1px solid var(--divider);
    background: var(--canvas);
    font: 14px/1.35 var(--prose-family);
  }

  .entry input {
    border: 0;
    background: transparent;
    flex: 1;
    width: auto;
    padding-inline-start: 4px;
  }

  .table-form .entry input:focus-visible {
    background: transparent;
  }

  .entry:has(input:focus-visible) {
    border-color: var(--focus);
  }

  .entry > span {
    flex: none;
    white-space: nowrap;
  }

  .outcome-title {
    display: flex;
    justify-content: space-between;
  }

  footer {
    align-items: center;
    justify-content: flex-end;
  }

  footer :global(button) {
    padding: 5px 10px;
    min-height: 27px;
    font: 600 12px/1.2 var(--chrome-family);
  }

  footer :global(.secondary:hover) {
    color: var(--ink);
  }

  footer :global(.primary) {
    background: var(--accent);
    color: var(--primary-ink);
  }

  footer :global(.primary:hover) {
    background: var(--focus);
  }

  .error {
    margin: 8px 0 0;
    color: var(--danger);
  }
</style>
