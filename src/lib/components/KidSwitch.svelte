<script lang="ts">
  // The two children side by side at the top. The one not on screen says what
  // needs a parent there (red: now, amber: soon, blue: a timer running), and
  // tapping it opens the tab that thing is on.
  import { app } from '../state.svelte';
  import { ui, type Kid } from '../ui.svelte';
  import type { Alert } from '../baby';

  const kids = $derived<{ id: Kid; name: string; alert: Alert | null }[]>([
    { id: 'toddler', name: app.child.name, alert: app.toddlerTop },
    { id: 'baby', name: app.baby.name, alert: app.babyTop }
  ]);

  function pick(kid: Kid, alert: Alert | null) {
    if (ui.kid === kid) return;
    ui.showKid(kid, alert?.tab);
    window.scrollTo(0, 0);
  }
</script>

<div class="kids" role="tablist" aria-label="Child">
  {#each kids as k (k.id)}
    {@const shown = ui.kid === k.id}
    <button role="tab" aria-selected={shown} onclick={() => pick(k.id, k.alert)}>
      <span class="name">{k.name}</span>
      {#if !shown && k.alert}
        <span class="badge {k.alert.level}"><i aria-hidden="true"></i>{k.alert.text}</span>
      {/if}
    </button>
  {/each}
</div>
