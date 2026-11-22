<script lang="ts">
  // The baby's sleep buttons, following where he is: up, settling, asleep, or
  // awake in the night.
  import { app } from '../state.svelte';
  import { ui } from '../ui.svelte';
  import { dateKey, minutesOf } from '../time';

  const st = $derived(app.babyState);
  const cur = $derived(app.babyCurrent);
  const morning = $derived.by(() => {
    const tz = app.settings.time_zone;
    const min = minutesOf(dateKey(app.now, tz), app.now, tz);
    return min >= 5 * 60 && min < 12 * 60;
  });
</script>

<nav class="actions no-print" aria-label="Log {app.baby.name}'s sleep">
  {#if st.state === 'awake' || st.state === 'unknown'}
    <!-- Put down: into the crib or bassinet, not asleep yet. Fell asleep: asleep now (held, the car). -->
    <button class="primary" onclick={() => app.babyPutDown()}>Put down</button>
    <button onclick={() => (ui.babyAsleep = true)}>Fell asleep</button>
  {:else if st.state === 'settling'}
    <button class="primary" onclick={() => app.babyFellAsleep()}>Fell asleep</button>
    <button onclick={() => app.babyNotSleeping()}>Not sleeping</button>
  {:else if st.state === 'waking'}
    <button class="primary" onclick={() => app.babyBackAsleep()}>Back asleep</button>
    <button onclick={() => app.babyUpForTheDay()}>Up for the day</button>
  {:else if cur && cur.kind !== 'night'}
    <button class="primary" onclick={() => app.babyWoke()}>Woke up</button>
  {:else}
    <button class={morning ? '' : 'primary'} onclick={() => app.babyWoke()}>Woke up</button>
    <button class={morning ? 'primary' : ''} onclick={() => app.babyUpForTheDay()}>Up for the day</button>
  {/if}
</nav>
