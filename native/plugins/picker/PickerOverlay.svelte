<!--
  The picker as the `overlay` slot draws it: nothing while closed, and while open a dimmed window
  with the card on it. Each time the picker opens the card is built afresh, so the query and the
  highlighted row start over.
-->
<script lang="ts">
  import type { EditorService } from "../editor/service";
  import Modal from "../frame/Modal.svelte";
  import PickerCard from "./PickerCard.svelte";
  import type { PickerService } from "./service";

  let { picker, editor }: { picker: PickerService; editor: EditorService } = $props();

  const session = $derived(picker.session());
</script>

{#if session}
  {#key session}
    <Modal top={48} onclose={() => picker.close()}>
      <PickerCard {picker} {session} {editor} />
    </Modal>
  {/key}
{/if}
