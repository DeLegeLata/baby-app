<script lang="ts">
  // One tap when he is fussy. Over a week, the taps show whether his fussy
  // spells follow long stretches awake (his schedule), a feed running late, or
  // the evening, when crying normally peaks at 6 to 8 weeks.
  import { app } from '../state.svelte';
  import { clockAt, dayLabel, since, tidy } from '../format';
  import { ageNorms, ageDays, babyNow } from '../baby';

  const tz = $derived(app.settings.time_zone);
  const taps = $derived(
    app.babyHabits
      .filter((h) => h.kind === 'fussy')
      .sort((a, b) => Date.parse(b.start_at) - Date.parse(a.start_at))
      .slice(0, 5)
  );

  /** What the app saw at that moment: how long he had been up, against his age. */
  function context(iso: string): string {
    const t = Date.parse(iso);
    const state = babyNow({ ...app.babyInput, now: t });
    if (state.state !== 'awake') return '';
    const awake = t - state.since;
    const max = ageNorms(ageDays(app.baby.birth_at, t)).wake[1];
    return `up ${since(awake)}${awake / 60_000 > max ? ', past his window' : ''}`;
  }

  let justNow = $state<string | null>(null);

  async function tap() {
    const row = await app.logFussy();
    justNow = row.id;
    setTimeout(() => (justNow = null), 15_000);
  }
</script>

<section class="card">
  <div class="spread">
    <h3>Fussy spells</h3>
    <button class="primary" onclick={tap}>Fussy now</button>
  </div>
  {#if justNow}
    <p class="muted">
      Logged.
      <button class="link" onclick={() => (app.removeHabit(justNow!), (justNow = null))}>Undo</button>
    </p>
  {/if}

  {#if app.fussy.lines.length}
    <ul class="reasons">
      {#each app.fussy.lines as line}<li>{tidy(line)}</li>{/each}
    </ul>
  {:else}
    <p class="muted">
      Tap whenever he is fussy or crying hard to settle. After a few, this shows whether the spells come after long
      stretches awake, when a feed is due, or in the evening.
    </p>
  {/if}

  {#if taps.length}
    <ul class="sleeps" style="margin-top: 6px">
      {#each taps as h (h.id)}
        {@const note = context(h.start_at)}
        <li>
          <span class="key fussy" aria-hidden="true"></span>
          <span class="what">
            <b>{dayLabel(h.start_at, tz)}, {tidy(clockAt(h.start_at, tz))}</b>
            {#if note}<span class="muted"> · {note}</span>{/if}
          </span>
          <button class="ghost" onclick={() => app.removeHabit(h.id)}>Remove</button>
        </li>
      {/each}
    </ul>
  {/if}
</section>
