<script lang="ts">
  // The baby now, and his next sleep: while he is up, the window for his next
  // nap or bedtime (after Huckleberry's SweetSpot); while he naps, what comes
  // after; in the night, how long he has been down or awake.
  import { app } from '../state.svelte';
  import { ui } from '../ui.svelte';
  import { clockAt, dur, since, tidy } from '../format';
  import { KIND_LABEL, PLACE_LABEL } from '../model';
  import { netSleepMinutes, wakingMinutes } from '../engine';
  import { ageLabelOf } from '../baby';

  const tz = $derived(app.settings.time_zone);
  const at = (ms: number) => clockAt(ms, tz);
  const st = $derived(app.babyState);
  const cur = $derived(app.babyCurrent);
  const next = $derived(app.babyNext);
  const plan = $derived(app.babyPlan);
  const norms = $derived(app.babyNorms);
  const name = $derived(app.baby.name);

  /** "in 25 min", "now", "10 min ago" */
  function relative(target: number): string {
    const diff = target - app.now;
    if (Math.abs(diff) < 60_000) return 'now';
    return diff > 0 ? `in ${since(diff)}` : `${since(-diff)} ago`;
  }

  const what = $derived(next?.kind === 'bed' ? 'Bedtime' : next?.bridge ? 'Short catnap' : 'Next nap');

  const statusLine = $derived.by(() => {
    if (!next) return '';
    if (next.status === 'later') return `Opens ${relative(next.start)}.`;
    if (next.status === 'soon') return `Opens ${relative(next.start)}: time to start winding down (dim room, swaddle or sleep sack, a feed if due).`;
    if (next.status === 'now') return next.kind === 'bed' ? 'Bedtime window now: put him down.' : 'Nap window now: put him down.';
    return `He has been up ${since(app.now - next.awakeSince)}, past his window. Put him down as soon as you can: an overtired baby fights sleep.`;
  });

  const restOfDay = $derived.by(() => {
    const parts = plan.naps.map((n) => `${n.bridge ? 'catnap' : 'nap'} ${at(n.start)}`);
    if (plan.bedtime !== null) parts.push(`bedtime ${at(plan.bedtime)}`);
    return parts.length ? tidy(`Rest of today, if naps run his usual length: ${parts.join(', ')}.`) : '';
  });

  const longNap = $derived(
    st.state === 'asleep' && cur && cur.kind !== 'night' && norms.ageDays >= 56 && netSleepMinutes(cur, app.now) > norms.napCap
  );
  const openWaking = $derived(cur?.wakings?.find((w) => !w.end) ?? null);
  /** the sleep he is up from, when the app filled in its end (or the whole sleep) */
  const upFromGuess = $derived(
    st.state === 'awake' && app.babyShownSleeps.some((s) => s.guess && s.woke_at && Date.parse(s.woke_at) === st.since)
  );
  const curGuessed = $derived(Boolean(cur?.guess?.made || cur?.guess?.asleep));
</script>

<section class="card status">
  <div class="spread">
    <p class="muted" style="margin: 0">
      {#if st.state === 'unknown'}Nothing logged yet
      {:else if st.state === 'awake'}Awake
      {:else if st.state === 'settling' && cur}Down for {cur.kind === 'night' ? 'the night' : 'a nap'}, not asleep yet
      {:else if st.state === 'waking'}Awake in the night
      {:else if cur}{cur.kind === 'night' ? 'Asleep for the night' : KIND_LABEL[cur.kind]}{cur.place ? ` · ${PLACE_LABEL[cur.place]}` : ''}{curGuessed
          ? ' (assumed)'
          : ''}
      {/if}
    </p>
    <span class="tag">{ageLabelOf(app.baby.birth_at ? norms.ageDays : null)}</span>
  </div>

  {#if st.state === 'unknown'}
    <p class="big">Start with his next sleep</p>
    <p class="muted">
      Tap <b>Put down</b> or <b>Fell asleep</b> when {name} next sleeps, and <b>Woke up</b> when he wakes. From the first
      wake-up the app shows the window for his next nap and bedtime.
    </p>
    <button class="link" onclick={() => ui.newSleep({}, true)}>Or add his last sleep from earlier</button>
  {:else if st.state === 'awake'}
    <p class="big">Up {since(app.now - st.since)}</p>
    <p class="muted">since {tidy(`${at(st.since)}`)}{upFromGuess ? ' (assumed: nobody marked him awake)' : ''}.</p>
    {#if next?.stale}
      <p class="flag">That is much longer than babies his age usually stay awake.</p>
      <p class="muted">If he slept since {tidy(`${at(st.since)},`)} add that sleep so his windows are right.</p>
      <button onclick={() => ui.newSleep({}, true)}>Add the sleep</button>
    {:else if next}
      <p class="next" style="margin-bottom: 0">{what}</p>
      <p class="window {next.status}">{at(next.start)} to {at(next.end)}</p>
      <p class="muted">{tidy(statusLine)}</p>
      {#if restOfDay}<p class="muted">{restOfDay}</p>{/if}
      <details>
        <summary>Why this time?</summary>
        <ul>
          {#each next.reasons as reason}<li>{tidy(reason)}</li>{/each}
        </ul>
      </details>
    {/if}
  {:else if st.state === 'settling'}
    <p class="big">Settling {since(app.now - st.since)}</p>
    <p class="muted">{tidy(`Down at ${at(st.since)}.`)} Tap Fell asleep once he drifts off.</p>
  {:else if st.state === 'waking' && cur && openWaking}
    <p class="big">Awake {since(app.now - Date.parse(openWaking.start))}</p>
    <p class="muted">
      {tidy(`Asleep since ${at(Date.parse(cur.asleep_at ?? cur.in_bed_at!))}.`)}
      {cur.wakings.length > 1 ? `Waking ${cur.wakings.length} tonight.` : ''}
    </p>
  {:else if cur}
    <p class="big">Asleep {dur(netSleepMinutes(cur, app.now))}</p>
    <p class="muted">
      {tidy(`Since ${at(Date.parse(cur.asleep_at!))}.`)}
      {#if cur.kind === 'night' && cur.wakings.length}
        Woke {cur.wakings.length} {cur.wakings.length === 1 ? 'time' : 'times'} ({dur(wakingMinutes(cur, app.now))} awake).
      {/if}
    </p>
    {#if longNap}
      <p class="flag">This nap is past {dur(norms.napCap)}. At his age Huckleberry suggests waking him gently, to keep his night sleep long.</p>
    {/if}
    {#if cur.kind !== 'night' && restOfDay}<p class="muted">{restOfDay}</p>{/if}
  {/if}

  {#if cur && cur.guess?.made}
    <p class="muted">Nothing was logged, so this is his usual pattern. Tap <b>Woke up</b> when he wakes, or set the real times.</p>
    <button class="ghost" onclick={() => ui.fixBabySleep(cur)}>Set the real times</button>
  {:else if cur}
    <div class="chips" style="margin-top: 8px" role="group" aria-label="Kind of sleep">
      {#each ['nap', 'night'] as const as kind}
        <button aria-pressed={cur.kind === kind} onclick={() => app.saveBabySleep(cur.id, kind, {})}>{KIND_LABEL[kind]}</button>
      {/each}
      <button class="ghost" onclick={() => ui.fixBabySleep(cur)}>Edit</button>
    </div>
  {/if}
</section>
