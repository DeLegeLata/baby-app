<script lang="ts">
  // Tummy time against the day's goal for his age (baby.ts, TUMMY_GOALS): the
  // clock counts down to the goal while he is on his tummy, then counts up past
  // it. One button starts and stops it; spells done without the timer go in with
  // one tap ("+5 min"); every spell can be corrected.
  import { app } from '../state.svelte';
  import { ui } from '../ui.svelte';
  import { clockAt, dur, tidy } from '../format';
  import { minutesOn } from '../habits';
  import { ageDays, tummyWhy } from '../baby';
  import Countdown from './Countdown.svelte';

  const tz = $derived(app.settings.time_zone);
  const at = (iso: string) => tidy(clockAt(Date.parse(iso), tz));
  const t = $derived(app.tummy);
  const why = $derived(tummyWhy(ageDays(app.baby.birth_at, app.minute)));
  const length = (start: string, end: string | null) => dur(((end ? Date.parse(end) : app.now) - Date.parse(start)) / 60_000);
  const guessed = $derived(t.today.filter((h) => h.guess));
</script>

<section class="card">
  <div class="spread">
    <h3>Tummy time</h3>
    <span class="tag">Goal {t.goalMin} min a day</span>
  </div>

  <Countdown mode="goal" goal={t.goalMin} running={Boolean(t.running)} used={(now) => minutesOn(app.babyHabits, 'tummy', app.today, tz, now)} />

  {#if t.running}
    <button class="primary big-button" onclick={() => app.stopTummy()}>Done</button>
    <p class="muted center">On his tummy since {at(t.running.start_at)}.</p>
  {:else}
    <button class="primary big-button" onclick={() => app.startTummy()}>Start tummy time</button>
  {/if}

  <div class="row quick" role="group" aria-label="Tummy time done without the timer">
    <span class="muted">Did some without the timer?</span>
    {#each [2, 5, 10] as min}
      <button onclick={() => app.addTummy(min)}>+{min} min</button>
    {/each}
  </div>

  {#if guessed.length}
    <p class="muted">
      A spell nobody stopped was taken as {dur((Date.parse(guessed[0].end_at!) - Date.parse(guessed[0].start_at)) / 60_000)} long.
      <button class="link" onclick={() => (ui.habit = { id: guessed[0].id, kind: 'tummy' })}>Set the real time</button>
    </p>
  {/if}

  {#if t.today.length}
    <ul class="sleeps" style="margin-top: 8px">
      {#each [...t.today].reverse() as h (h.id)}
        <li>
          <span class="key tummy {h.guess ? 'guess' : ''}" aria-hidden="true"></span>
          <span class="what">
            <b>{at(h.start_at)}</b>
            <span class="muted">
              · {h.end_at ? length(h.start_at, h.end_at) : 'going now'}{h.guess ? ' (end assumed)' : ''}
            </span>
          </span>
          <button class="ghost" onclick={() => (ui.habit = { id: h.id, kind: 'tummy' })}>Edit</button>
        </li>
      {/each}
    </ul>
  {:else}
    <p class="muted">None yet today.</p>
  {/if}
  <button class="link" style="margin-top: 8px" onclick={() => (ui.habit = { id: null, kind: 'tummy' })}>Add tummy time from earlier</button>

  <details>
    <summary>Why {t.goalMin} minutes?</summary>
    <ul class="reasons">
      {#each why as line}<li>{line}</li>{/each}
    </ul>
  </details>
</section>
