<script lang="ts">
  // The baby's day in numbers against what is usual at his age, and every
  // sleep of the last 24 hours, each one editable.
  import { app } from '../state.svelte';
  import { ui } from '../ui.svelte';
  import { clockAt, dur, tidy } from '../format';
  import { KIND_LABEL, PLACE_LABEL } from '../model';
  import { netSleepMinutes } from '../engine';
  import type { BabySleep } from '../baby';

  const tz = $derived(app.settings.time_zone);
  const at = (iso: string) => clockAt(Date.parse(iso), tz);
  const t = $derived(app.babyTotals);
  const norms = $derived(app.babyNorms);

  const recent = $derived(
    app.babyShownSleeps
      .filter((s) => {
        const start = Date.parse(s.asleep_at ?? s.in_bed_at ?? '');
        const end = s.woke_at ? Date.parse(s.woke_at) : app.now;
        return end >= app.now - 24 * 3_600_000 && start <= app.now;
      })
      .sort((a, b) => Date.parse(a.asleep_at ?? a.in_bed_at!) - Date.parse(b.asleep_at ?? b.in_bed_at!))
  );

  const anyGuess = $derived(recent.some((s) => s.guess));

  function describe(s: BabySleep): string {
    const start = s.asleep_at ?? s.in_bed_at!;
    const span = s.woke_at ? `${at(start)} to ${at(s.woke_at)}` : `${at(start)}, still asleep`;
    const len = s.asleep_at ? `, ${dur(netSleepMinutes(s, app.now))}` : '';
    const wakings = s.kind === 'night' && s.wakings.length ? `, woke ${s.wakings.length}×` : '';
    const where = s.place && s.place !== 'bed' ? ` · ${PLACE_LABEL[s.place]}` : '';
    return tidy(span + len + wakings + where + (s.guess ? ' (assumed)' : ''));
  }

  const daySleep = $derived(
    norms.daySleepH ? `${dur(t.dayMin)} (${norms.daySleepH[0]} to ${norms.daySleepH[1]} h is usual)` : `${dur(t.dayMin)} (it varies a lot at ${norms.label})`
  );
</script>

<section class="card">
  <div class="spread">
    <h3>Today</h3>
    <span class="tag">{t.napCount} {t.napCount === 1 ? 'nap' : 'naps'}</span>
  </div>

  <table class="stats" style="margin-top: 6px">
    <tbody>
      <tr><td>Naps</td><td>{t.napCount} <span class="muted">({norms.naps[0]} to {norms.naps[1]} is usual)</span></td></tr>
      <tr><td>Day sleep</td><td>{daySleep}</td></tr>
      <tr>
        <td>Last night</td>
        <td>{t.nightMin === null ? 'not logged' : `${dur(t.nightMin)}${t.nightWakings ? `, woke ${t.nightWakings}×` : ''}`}</td>
      </tr>
      <tr>
        <td>Last 24 hours</td>
        <td>
          {dur(t.last24Min)}
          <span class="muted">
            {t.loggedFrom !== null ? tidy(`(logged only since ${clockAt(t.loggedFrom, tz)})`) : `(about ${norms.totalSleepH} h is usual)`}
          </span>
        </td>
      </tr>
    </tbody>
  </table>

  {#if recent.length}
    <ul class="sleeps" style="margin-top: 8px">
      {#each recent as s (s.id)}
        <li>
          <span class="key {s.kind} {s.guess ? 'guess' : ''}" aria-hidden="true"></span>
          <span class="what">
            <b>{KIND_LABEL[s.kind]}</b>
            <span class="muted">{describe(s)}</span>
          </span>
          <button class="ghost" onclick={() => ui.fixBabySleep(s)}>{s.guess?.made ? 'Fix' : 'Edit'}</button>
        </li>
      {/each}
    </ul>
  {:else}
    <p class="muted">No sleeps in the last 24 hours.</p>
  {/if}
  {#if anyGuess}
    <p class="muted" style="margin: 6px 0 0">Paler entries were filled in because nothing was logged; the totals include them.</p>
  {/if}
  <button class="link" style="margin-top: 8px" onclick={() => ui.newSleep({}, true)}>Add a sleep from earlier</button>
</section>
