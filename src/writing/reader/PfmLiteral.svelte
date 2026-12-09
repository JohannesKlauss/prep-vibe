<script lang="ts">
  let { text }: { text: string } = $props();
</script>

<span class="pfm-literal">{text}</span>

<style>
  .pfm-literal {
    white-space: pre-wrap;
  }
</style>
