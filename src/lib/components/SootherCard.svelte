<script lang="ts">
  // The soother in the day, its last week, and the weaning plan (research/10).
  // Only a parent moves the plan on; the card says when the next stage fits.
  import { app } from '../state.svelte';
  import { ui } from '../ui.svelte';
  import { clockAt, dayLabel, dur, tidy } from '../format';
  import { sessions } from '../habits';

  const tz = $derived(app.settings.time_zone);
  const day = $derived(app.soother);
  const wean = $derived(app.wean);
  const recent = $derived(sessions(app.habits, 'soother').reverse().slice(0, 8));
  const length = (start: string, end: string | null) => dur(((end ? Date.parse(end) : app.now) - Date.parse(start)) / 60_000);
  let stopping = $state(false);
</script>

<section class="card">
  <div class="spread">
    <h3>Soother</h3>
    {#if day.running}<span class="tag">In</span>{:else if wean.active}<span class="tag">Stage {wean.stage} of 4</span>{/if}
  </div>

  <ul class="reasons">
    <li>
      {#if day.running}
        {tidy(`In since ${clockAt(day.running.start_at, tz)}.`)} {dur(day.dayMin)} in the day today.
      {:else}
        {day.dayMin >= 1 ? `${dur(day.dayMin)} in the day today.` : 'Not used in the day today.'}
      {/if}
    </li>
    {#each app.sootherWeek.lines as line}<li>{line}</li>{/each}
  </ul>
  <div class="row" style="margin-top: 10px">
    {#if day.running}
      <button class="primary" onclick={() => app.stopHabit('soother')}>Soother out</button>
    {:else}
      <button onclick={() => app.startHabit('soother')}>Soother in</button>
    {/if}
    <button class="ghost" onclick={() => (ui.habit = { id: null, kind: 'soother' })}>An earlier time...</button>
  </div>

  {#if recent.length}
    <details>
      <summary>Recent daytime use</summary>
      <ul class="sleeps">
        {#each recent as s (s.id)}
          <li>
            <span class="what">
              {dayLabel(s.start_at, tz)}, {clockAt(s.start_at, tz)}{s.end_at ? ` to ${clockAt(s.end_at, tz)}` : ', still in'}
              <span class="muted"> · {length(s.start_at, s.end_at)}</span>
            </span>
            <button class="ghost" onclick={() => (ui.habit = { id: s.id, kind: 'soother' })}>Edit</button>
          </li>
        {/each}
      </ul>
    </details>
  {/if}

  <h3 style="margin-top: 14px">Weaning plan</h3>
  {#if !wean.active}
    <button class="primary" style="margin-top: 8px" onclick={() => app.setWeanStage(1)}>Start the plan</button>
  {:else}
    <ul class="reasons">
      {#each wean.lines as line}<li>{line}</li>{/each}
    </ul>
    <div class="row" style="margin-top: 10px">
      {#if wean.stage < 4}
        <button class={wean.suggestNext ? 'primary' : ''} onclick={() => app.setWeanStage(wean.stage + 1)}>
          Move to stage {wean.stage + 1}
        </button>
      {/if}
      {#if wean.stage > 1}
        <button class="ghost" onclick={() => app.setWeanStage(wean.stage - 1)}>Back to stage {wean.stage - 1}</button>
      {/if}
    </div>
    <div class="row" style="margin-top: 8px">
      {#if stopping}
        <button style="color: var(--alarm)" onclick={() => { stopping = false; app.setWeanStage(0); }}>Really stop the plan</button>
        <button class="ghost" onclick={() => (stopping = false)}>Keep it</button>
      {:else}
        <button class="ghost" onclick={() => (stopping = true)}>Stop the plan</button>
      {/if}
    </div>
  {/if}

</section>
