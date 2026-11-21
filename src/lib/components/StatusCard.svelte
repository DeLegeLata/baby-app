<script lang="ts">
  // Where he is now, and the next thing to do: tonight's bedtime while he is
  // up, the morning wake while a night is running. Every recommendation can be
  // opened up to show why the app chose it.
  import { app } from '../state.svelte';
  import { ui } from '../ui.svelte';
  import { clockAt, dayLabel, dur, since, tidy } from '../format';
  import { KIND_LABEL, MOODS, MOOD_LABEL, SLEEP_KINDS } from '../model';
  import { netSleepMinutes, wakingMinutes } from '../engine';
  import ActivityPicker from './ActivityPicker.svelte';
  import AssumedNote from './AssumedNote.svelte';

  const tz = $derived(app.settings.time_zone);
  const at = (ms: number) => clockAt(ms, tz);
  const cur = $derived(app.current);
  // In bed, never marked asleep, and past the time he is taken to be asleep:
  // shown as asleep from then, until a real time goes in.
  const assumedAt = $derived(cur && !cur.asleep_at && app.phase !== 'in_bed' ? app.asleepAssumed : null);
  const shown = $derived(cur && assumedAt !== null ? { ...cur, asleep_at: new Date(assumedAt).toISOString() } : cur);
  // Up, no nap logged, and inside the nap window: shown as napping until it ends.
  const napNow = $derived(
    app.phase === 'awake' && app.napAssumed && app.napAssumed.start <= app.now && app.now < app.napAssumed.end
      ? app.napAssumed
      : null
  );
  // Up, no night logged, between the latest bedtime and his usual wake-up: shown as asleep for the night.
  const nightNow = $derived(
    app.phase === 'awake' && !napNow && app.nightAssumed && app.now < app.nightAssumed.end ? app.nightAssumed : null
  );

  /** "in 1 h 25 min", "5 min ago" */
  function relative(target: number): string {
    const diff = target - app.now;
    if (Math.abs(diff) < 60_000) return 'now';
    return diff > 0 ? `in ${since(diff)}` : `${since(-diff)} ago`;
  }

  // Ask how he woke, for a quarter of an hour after a sleep ends.
  const justWoke = $derived(
    app.phase === 'awake'
      ? (app.sleeps.find(
          (s) => s.woke_at && !s.mood && app.now - Date.parse(s.woke_at) < 15 * 60_000
        ) ?? null)
      : null
  );

  const nightWakings = $derived(cur?.kind === 'night' ? cur.wakings : []);
  const openWaking = $derived(nightWakings.find((w) => !w.end) ?? null);

  const sinceLine = $derived.by(() => {
    if (!shown?.asleep_at) return '';
    let line = `Since ${at(Date.parse(shown.asleep_at))}.`;
    if (nightWakings.length) {
      const times = nightWakings.length === 1 ? 'once' : `${nightWakings.length} times`;
      line += ` Woke ${times} (${dur(wakingMinutes(shown, app.now))} awake).`;
    }
    return tidy(line);
  });
</script>

<section class="card status" aria-live="polite">
  {#each app.unfinished as u (u.sleep.id)}
    <AssumedNote
      key="end:{u.sleep.id}"
      banner
      onfix={() => ui.fixSleep({ id: u.sleep.id, kind: u.sleep.kind, start: 0, end: u.end })}
    >
      {tidy(
        `${KIND_LABEL[u.sleep.kind]} from ${dayLabel(Date.parse(u.sleep.asleep_at ?? u.sleep.in_bed_at!), tz)}, ${at(
          Date.parse(u.sleep.asleep_at ?? u.sleep.in_bed_at!)
        )}, was never marked over. Taken as over at ${at(u.end)}.`
      )}
    </AssumedNote>
  {/each}
  {#if napNow}
    <p class="muted">Nap (assumed)</p>
    <p class="big">Asleep {dur((app.now - napNow.start) / 60_000)}</p>
    <p class="muted">{tidy(`Since ${at(napNow.start)}, up about ${at(napNow.end)}.`)}</p>
    <AssumedNote
      key="nap:{app.today}"
      label="Set when he really went down"
      onfix={() => ui.fixSleep({ id: null, kind: 'nap', start: napNow.start, end: null })}
    >
      <span class="muted">
        No nap is logged, so a nap is assumed. If he is not napping, tap "He did not nap" on the
        {app.todaySchedule.daycare ? 'Daycare' : 'Nap'} card.
      </span>
    </AssumedNote>
  {:else if nightNow}
    <p class="muted">Asleep for the night (assumed)</p>
    <p class="big">Asleep {dur((app.now - nightNow.start) / 60_000)}</p>
    <AssumedNote
      key="night:{nightNow.date}"
      label="Set when he really fell asleep"
      onfix={() => ui.fixSleep({ id: null, kind: 'night', start: nightNow.start, end: null })}
    >
      <span class="muted">Not logged, so taken as asleep since {tidy(`${at(nightNow.start)}.`)}</span>
    </AssumedNote>
  {:else if app.phase === 'awake'}
    <p class="muted">Awake</p>
    <p class="big">
      {app.lastUp ? `Up ${since(app.now - app.lastUp.at)}` : 'Up'}
    </p>
    {#if app.lastUp}
      <p class="muted">since {at(app.lastUp.at)}</p>
      {#if app.lastUp.assumed}
        {@const fix = app.lastUp.fix}
        {#if fix}
          <AssumedNote key="up:{fix.id ?? fix.kind}:{app.lastUp.at}" onfix={() => ui.fixSleep(fix)}>
            <span class="muted">{app.lastUp.assumed}</span>
          </AssumedNote>
        {:else}
          <p class="muted">{app.lastUp.assumed}</p>
        {/if}
      {/if}
    {/if}
  {:else if app.phase === 'in_bed' && cur}
    <p class="muted">In bed for {KIND_LABEL[cur.kind].toLowerCase()}</p>
    <p class="big">Settling {since(app.now - Date.parse(cur.in_bed_at!))}</p>
    <p class="muted">
      {tidy(`In bed at ${at(Date.parse(cur.in_bed_at!))}.`)} He usually takes about
      {dur(app.settle)} to fall asleep.
      {#if app.asleepAssumed !== null}If nobody marks it, he is taken as asleep at {tidy(`${at(app.asleepAssumed)}.`)}{/if}
    </p>
  {:else if app.phase === 'waking' && shown && openWaking}
    <p class="muted">Awake in the night</p>
    <p class="big">Awake {since(app.now - Date.parse(openWaking.start))}</p>
    <p class="muted">{tidy(`Asleep since ${at(Date.parse(shown.asleep_at!))}.`)}</p>
  {:else if shown}
    <p class="muted">{shown.kind === 'night' ? 'Asleep for the night' : `${KIND_LABEL[shown.kind]}`}</p>
    <p class="big">Asleep {dur(netSleepMinutes(shown, app.now))}</p>
    <p class="muted">{sinceLine}</p>
  {/if}
  {#if cur && assumedAt !== null}
    <p class="muted">
      Not marked asleep, so taken as asleep at {tidy(`${at(assumedAt)}.`)}
      <button class="link" onclick={() => ui.editSleep(cur.id)}>Set the real time</button>
    </p>
  {/if}

  {#if cur}
    <div class="chips" style="margin-top: 8px" role="group" aria-label="Kind of sleep">
      {#each SLEEP_KINDS as kind}
        <button aria-pressed={cur.kind === kind} onclick={() => app.setKind(cur.id, kind)}>
          {KIND_LABEL[kind]}
        </button>
      {/each}
    </div>
    <label for="before-sleep">Before this sleep</label>
    <ActivityPicker
      id="before-sleep"
      selected={cur.activities ?? []}
      onchange={(next) => app.setActivities(cur.id, next)}
    />
    <label for="with-soother">With the soother</label>
    <div class="chips" id="with-soother" role="group">
      <button aria-pressed={cur.soother === true} onclick={() => app.setSleepSoother(cur.id, cur.soother === true ? null : true)}>
        Yes
      </button>
      <button aria-pressed={cur.soother === false} onclick={() => app.setSleepSoother(cur.id, cur.soother === false ? null : false)}>
        No
      </button>
    </div>
    {#if openWaking}
      <div class="chips" style="margin-top: 8px" role="group" aria-label="This waking">
        <button aria-pressed={Boolean(openWaking.soother)} onclick={() => app.setWakingSoother(!openWaking.soother)}>
          Soother put back in
        </button>
      </div>
    {/if}
  {/if}

  {#if justWoke}
    <p class="muted" style="margin: 12px 0 6px">How did he wake?</p>
    <div class="chips">
      {#each MOODS as mood}
        <button onclick={() => app.setMood(justWoke.id, mood)}>{MOOD_LABEL[mood]}</button>
      {/each}
    </div>
  {/if}

  {#if app.wake}
    {@const plan = app.wake}
    <p class="next">
      Wake him at <span class="when">{at(plan.wakeAt)}</span>
    </p>
    <p class="muted">
      {tidy(
        `Best between ${at(plan.windowStart)} and ${at(plan.windowEnd)}, ${relative(plan.wakeAt)}.` +
          (plan.mustBeUpAt ? ` Must be up by ${at(plan.mustBeUpAt)}.` : '')
      )}
    </p>
    <details>
      <summary>Why this time?</summary>
      <ul>
        {#each plan.reasons as reason}<li>{reason}</li>{/each}
      </ul>
    </details>
  {:else if app.bedtime && !nightNow}
    {@const plan = app.bedtime}
    <p class="next">
      Asleep by <span class="when">{at(plan.asleepBy)}</span>
    </p>
    <p class="muted">Window {at(plan.windowStart)} to {at(plan.windowEnd)}</p>
    <p class="muted">
      Start the routine at <b>{at(plan.routineAt)}</b> ({relative(plan.routineAt)}), in bed by
      {tidy(`${at(plan.inBedBy)}.`)}
    </p>
    {#if plan.assumptions.length}
      <ul>
        {#each plan.assumptions as note}<li>{note}</li>{/each}
      </ul>
    {/if}
    <details>
      <summary>Why this time?</summary>
      <ul>
        {#each plan.reasons as reason}<li>{reason}</li>{/each}
      </ul>
    </details>
  {/if}
</section>
