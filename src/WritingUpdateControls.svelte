<script lang="ts">
  import UpdateControls from "./UpdateControls.svelte";
  import type { appUpdateControls } from "./app-update-controls.svelte";

  let {
    updates,
    inRail = false,
  }: { updates: ReturnType<typeof appUpdateControls>; inRail?: boolean } = $props();
</script>

<UpdateControls
  {inRail}
  offer={updates.offer}
  stage={updates.stage}
  feedback={updates.feedback}
  open={updates.open}
  activate={updates.activate}
  check={() => void updates.check("menu")}
  install={updates.install}
  dismiss={updates.dismiss}
/>
