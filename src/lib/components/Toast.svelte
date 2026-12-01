<script lang="ts">
  // The strip after a one-tap log: what was logged, "earlier" for a late tap
  // (5, 15 or 30 minutes before the tap), and Undo for a wrong one. It goes
  // after 15 seconds; any tap on it restarts that.
  import { app } from '../state.svelte';
  import { ui } from '../ui.svelte';
  import { clockAt } from '../format';

  const t = $derived(ui.toast);
  const STEPS = [5, 15, 30];
  let busy = $state(false);

  const text = $derived.by(() => {
    if (!t) return '';
    if (!t.earlier || !t.shifted) return t.text;
    const tz = app.settings.time_zone;
    return t.text.replace(clockAt(t.earlier.at, tz), clockAt(t.earlier.at - t.shifted * 60_000, tz));
  });

  async function earlier(min: number) {
    const toast = ui.toast;
    if (!toast?.earlier || busy) return;
    busy = true;
    const next = toast.shifted === min ? 0 : min;
    try {
      await toast.earlier.set(toast.earlier.at - next * 60_000);
      if (ui.toast?.id === toast.id) ui.toast = { ...toast, shifted: next };
      ui.keepToast();
    } finally {
      busy = false;
    }
  }

  async function undo() {
    const toast = ui.toast;
    if (!toast?.undo || busy) return;
    busy = true;
    ui.toast = null;
    try {
      await toast.undo();
    } finally {
      busy = false;
    }
  }
</script>

{#if t}
  <div class="toast" role="status">
    <div class="spread">
      <span class="toast-text">{text}</span>
      <button class="ghost toast-x" aria-label="Close" onclick={() => (ui.toast = null)}>×</button>
    </div>
    <div class="toast-row">
      {#if t.earlier}
        <span class="muted">Earlier:</span>
        {#each STEPS as min}
          <button
            aria-pressed={t.shifted === min}
            disabled={busy || t.earlier.at - min * 60_000 <= t.earlier.floor}
            onclick={() => earlier(min)}>{min} min</button
          >
        {/each}
      {/if}
      {#if t.undo}
        <button class="undo" disabled={busy} onclick={undo}>Undo</button>
      {/if}
    </div>
  </div>
{/if}
