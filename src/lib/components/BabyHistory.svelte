<script lang="ts">
  // The baby's last two weeks, as the toddler's History shows his: the sleep
  // diary chart (feeds as ticks), then a day at a time with every entry a tap
  // away from being corrected, and the CSV exports.
  import { app } from '../state.svelte';
  import { ui } from '../ui.svelte';
  import { clockAt, dur, keyLabel, tidy } from '../format';
  import { KIND_LABEL, MILK_LABEL, type Feed, type Habit } from '../model';
  import { dayOf, netSleepMinutes } from '../engine';
  import { babyChartRows, nursingSeconds, type BabyFeed, type BabySleep } from '../baby';
  import { addDays, dateKey } from '../time';
  import { feedsCsv, saveFile, sleepsCsv } from '../export';
  import SleepChart from './SleepChart.svelte';

  const DAYS = 14;
  const tz = $derived(app.settings.time_zone);
  const at = (iso: string) => tidy(clockAt(Date.parse(iso), tz));
  const today = $derived(dateKey(app.now, tz));
  const rows = $derived(babyChartRows(app.babyShownSleeps, app.feeds, tz, today, DAYS, app.babyInput.now));

  type Item =
    | { type: 'sleep'; at: number; row: BabySleep }
    | { type: 'feed'; at: number; row: BabyFeed }
    | { type: 'fussy' | 'tummy'; at: number; row: Habit & { guess?: boolean } };

  const days = $derived.by(() => {
    return Array.from({ length: DAYS }, (_, i) => addDays(today, -i)).map((date) => {
      const sleeps = app.babyShownSleeps.filter((s) => !s.deleted_at && (s.asleep_at || s.in_bed_at) && dayOf(s, tz) === date);
      const feeds = app.babyShownFeeds.filter((f) => !f.deleted_at && dateKey(f.start_at, tz) === date);
      const habits = app.babyHabits.filter((h) => (h.kind === 'fussy' || h.kind === 'tummy') && dateKey(h.start_at, tz) === date);
      const naps = sleeps.filter((s) => s.kind !== 'night');
      const night = sleeps.find((s) => s.kind === 'night') ?? null;
      const bottles = feeds.filter((f) => f.method === 'bottle');
      const nurseMin = Math.round(
        feeds.filter((f) => f.method === 'breast').reduce((sum, f) => {
          const s = nursingSeconds(f, app.now);
          return sum + (s.left + s.right) / 60;
        }, 0)
      );
      const tummyMin = Math.round(
        habits
          .filter((h) => h.kind === 'tummy')
          .reduce((sum, h) => sum + ((h.end_at ? Date.parse(h.end_at) : app.now) - Date.parse(h.start_at)) / 60_000, 0)
      );
      const items: Item[] = [
        ...sleeps.map((row) => ({ type: 'sleep' as const, at: Date.parse(row.asleep_at ?? row.in_bed_at!), row })),
        ...feeds.map((row) => ({ type: 'feed' as const, at: Date.parse(row.start_at), row })),
        ...habits.map((row) => ({ type: row.kind as 'fussy' | 'tummy', at: Date.parse(row.start_at), row }))
      ].sort((a, b) => a.at - b.at);
      return {
        date,
        napCount: naps.length,
        dayMin: Math.round(naps.reduce((sum, s) => sum + netSleepMinutes(s, app.now), 0)),
        night,
        feedCount: feeds.length,
        bottleMl: bottles.reduce((sum, f) => sum + (f.bottle_ml ?? 0), 0),
        nurseMin,
        tummyMin,
        fussy: habits.filter((h) => h.kind === 'fussy').length,
        items
      };
    });
  });

  function sleepLine(s: BabySleep): string {
    const start = s.asleep_at ?? s.in_bed_at!;
    const span = s.woke_at ? `${at(start)} to ${at(s.woke_at)}` : `${at(start)}, still going`;
    return `${KIND_LABEL[s.kind]} ${span}${s.asleep_at ? `, ${dur(netSleepMinutes(s, app.now))}` : ''}${s.guess ? ' (assumed)' : ''}`;
  }

  function feedLine(f: BabyFeed): string {
    if (f.method === 'bottle') return `Bottle ${f.bottle_ml ?? '?'} mL${f.milk ? ` ${MILK_LABEL[f.milk].toLowerCase()}` : ''}`;
    const s = nursingSeconds(f, app.now);
    return `Nursed L ${Math.round(s.left / 60)} · R ${Math.round(s.right / 60)} min${f.guess ? ' (end assumed)' : ''}`;
  }

  async function exportSleeps() {
    await saveFile(`${app.baby.name.toLowerCase()}-sleep-${today}.csv`, sleepsCsv(app.babySleeps, tz));
  }

  async function exportFeeds() {
    await saveFile(`${app.baby.name.toLowerCase()}-feeds-${today}.csv`, feedsCsv(app.feeds, tz));
  }
</script>

<section class="card">
  <h3>{app.baby.name}'s last two weeks</h3>
  <p class="muted" style="margin: 4px 0 8px">Tap a bar for its times. Paler bars were filled in because nothing was logged.</p>
  <SleepChart {rows} />
</section>

{#each days as d (d.date)}
  {#if d.items.length}
    <section class="card">
      <details open={d.date === today}>
        <summary>
          <b>{keyLabel(d.date)}</b>
          <span class="muted">
            · {d.napCount} {d.napCount === 1 ? 'nap' : 'naps'}, {dur(d.dayMin)}
            {#if d.night}· night {dur(netSleepMinutes(d.night, app.now))}{/if}
            · {d.feedCount} {d.feedCount === 1 ? 'feed' : 'feeds'}{d.bottleMl ? `, ${d.bottleMl} mL` : ''}{d.nurseMin ? `, nursing ${dur(d.nurseMin)}` : ''}
            {#if d.tummyMin}· tummy {dur(d.tummyMin)}{/if}
            {#if d.fussy}· fussy {d.fussy}×{/if}
          </span>
        </summary>
        <ul class="sleeps" style="margin-top: 6px">
          {#each d.items as item (item.row.id)}
            <li>
              {#if item.type === 'sleep'}
                <span class="key {item.row.kind} {item.row.guess ? 'guess' : ''}" aria-hidden="true"></span>
                <span class="what"><span>{tidy(sleepLine(item.row))}</span></span>
                <button class="ghost" onclick={() => ui.fixBabySleep(item.row as BabySleep)}>{item.row.guess?.made ? 'Fix' : 'Edit'}</button>
              {:else if item.type === 'feed'}
                <span class="key feed {item.row.guess ? 'guess' : ''}" aria-hidden="true"></span>
                <span class="what"><span>{at(item.row.start_at)} · {feedLine(item.row)}</span></span>
                <button class="ghost" onclick={() => (ui.feed = { id: item.row.id, method: (item.row as Feed).method })}>Edit</button>
              {:else}
                <span class="key {item.type} {item.row.guess ? 'guess' : ''}" aria-hidden="true"></span>
                <span class="what">
                  <span>
                    {at(item.row.start_at)} ·
                    {#if item.type === 'tummy'}
                      Tummy time{item.row.end_at
                        ? `, ${dur((Date.parse(item.row.end_at) - Date.parse(item.row.start_at)) / 60_000)}`
                        : ', going now'}{item.row.guess ? ' (end assumed)' : ''}
                    {:else}
                      Fussy{item.row.note ? `: ${item.row.note}` : ''}
                    {/if}
                  </span>
                </span>
                <button class="ghost" onclick={() => (ui.habit = { id: item.row.id, kind: item.type as 'fussy' | 'tummy' })}>Edit</button>
              {/if}
            </li>
          {/each}
        </ul>
      </details>
    </section>
  {/if}
{/each}

{#if days.every((d) => !d.items.length)}
  <section class="card"><p class="muted">Nothing logged for {app.baby.name} in the last two weeks yet.</p></section>
{/if}

<section class="card">
  <h3>Export</h3>
  <p class="muted" style="margin: 4px 0 8px">Spreadsheet files for a doctor's visit: every sleep, and every feed.</p>
  <div class="row">
    <button style="flex: 1" onclick={exportSleeps}>Sleeps (CSV)</button>
    <button style="flex: 1" onclick={exportFeeds}>Feeds (CSV)</button>
  </div>
</section>
