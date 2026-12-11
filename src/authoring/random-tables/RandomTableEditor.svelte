<script lang="ts">
  import RandomTableForm from "./RandomTableForm.svelte";
  import RandomTableView from "./RandomTableView.svelte";
  import type { RandomTable } from "./random-table";

  let {
    table,
    save,
    setLayout,
    removeStarter,
  }: {
    table?: RandomTable;
    save: (table: RandomTable) => boolean;
    setLayout: (columns: number) => void;
    removeStarter: () => void;
  } = $props();

  let editing = $state(false);

  function submit(value: RandomTable) {
    if (!save(value)) return false;

    editing = false;

    return true;
  }
</script>

{#if table && !editing}
  <RandomTableView {table} onEdit={() => (editing = true)} onLayout={setLayout} />
{:else}
  <RandomTableForm
    {table}
    onSave={submit}
    onCancel={table ? () => (editing = false) : removeStarter}
  />
{/if}
