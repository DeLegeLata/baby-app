<script lang="ts">
  // The baby's last week, a day at a time: sleep, feeds and fussy spells, with
  // every entry a tap away from being corrected.
  import { app } from '../state.svelte';
  import { ui } from '../ui.svelte';
  import { clockAt, dur, keyLabel, tidy } from '../format';
  import { KIND_LABEL, MILK_LABEL, type Feed, type Habit, type Sleep } from '../model';
  import { dayOf, netSleepMinutes } from '../engine';
  import { nursingSeconds } from '../baby';
  import { addDays, dateKey } from '../time';

  const tz = $derived(app.settings.time_zone);
  const at = (iso: string) => tidy(clockAt(Date.parse(iso), tz));

  type Item =
    | { type: 'sleep'; at: number; row: Sleep }
    | { type: 'feed'; at: number; row: Feed }
    | { type: 'fussy'; at: number; row: Habit };

  const days = $derived.by(() => {
    const today = dateKey(app.now, tz);
    return Array.from({ length: 7 }, (_, i) => addDays(today, -i)).map((date) => {
      const sleeps = app.babySleeps.filter((s) => (s.asleep_at || s.in_bed_at) && dayOf(s, tz) === date);
      const feeds = app.feeds.filter((f) => dateKey(f.start_at, tz) === date);
      const fussy = app.babyHabits.filter((h) => h.kind === 'fussy' && dateKey(h.start_at, tz) === date);
      const naps = sleeps.filter((s) => s.kind !== 'night');
      const night = sleeps.find((s) => s.kind === 'night') ?? null;
      const bottles = feeds.filter((f) => f.method === 'bottle');
      const nurseMin = Math.round(
        feeds.filter((f) => f.method === 'breast').reduce((sum, f) => {
          const s = nursingSeconds(f, app.now);
          return sum + (s.left + s.right) / 60;
        }, 0)
      );
      const items: Item[] = [
        ...sleeps.map((row) => ({ type: 'sleep' as const, at: Date.parse(row.asleep_at ?? row.in_bed_at!), row })),
        ...feeds.map((row) => ({ type: 'feed' as const, at: Date.parse(row.start_at), row })),
        ...fussy.map((row) => ({ type: 'fussy' as const, at: Date.parse(row.start_at), row }))
      ].sort((a, b) => a.at - b.at);
      return {
        date,
        napCount: naps.length,
        dayMin: Math.round(naps.reduce((sum, s) => sum + netSleepMinutes(s, app.now), 0)),
        night,
        feedCount: feeds.length,
        bottleMl: bottles.reduce((sum, f) => sum + (f.bottle_ml ?? 0), 0),
        nurseMin,
        fussy: fussy.length,
        items
      };
    });
  });

  function sleepLine(s: Sleep): string {
    const start = s.asleep_at ?? s.in_bed_at!;
    const span = s.woke_at ? `${at(start)} to ${at(s.woke_at)}` : `${at(start)}, not ended`;
    return `${KIND_LABEL[s.kind]} ${span}${s.asleep_at ? `, ${dur(netSleepMinutes(s, app.now))}` : ''}`;
  }

  function feedLine(f: Feed): string {
    if (f.method === 'bottle') return `Bottle ${f.bottle_ml ?? '?'} mL${f.milk ? ` ${MILK_LABEL[f.milk].toLowerCase()}` : ''}`;
    const s = nursingSeconds(f, app.now);
    return `Nursed L ${Math.round(s.left / 60)} · R ${Math.round(s.right / 60)} min`;
  }
</script>

<section class="card">
  <h3>{app.baby.name}'s week</h3>
  <p class="muted">Tap a day for every entry. Nights count on the evening they began.</p>
</section>

{#each days as d (d.date)}
  {#if d.items.length}
    <section class="card">
      <details>
        <summary>
          <b>{keyLabel(d.date)}</b>
          <span class="muted">
            · {d.napCount} {d.napCount === 1 ? 'nap' : 'naps'}, {dur(d.dayMin)}
            {#if d.night}· night {dur(netSleepMinutes(d.night, app.now))}{/if}
            · {d.feedCount} {d.feedCount === 1 ? 'feed' : 'feeds'}{d.bottleMl ? `, ${d.bottleMl} mL` : ''}{d.nurseMin ? `, nursing ${dur(d.nurseMin)}` : ''}
            {#if d.fussy}· fussy {d.fussy}×{/if}
          </span>
        </summary>
        <ul class="sleeps" style="margin-top: 6px">
          {#each d.items as item (item.row.id)}
            <li>
              {#if item.type === 'sleep'}
                <span class="key {item.row.kind}" aria-hidden="true"></span>
                <span class="what"><span>{tidy(sleepLine(item.row))}</span></span>
                <button class="ghost" onclick={() => ui.editSleep(item.row.id, {}, true)}>Edit</button>
              {:else if item.type === 'feed'}
                <span class="key feed" aria-hidden="true"></span>
                <span class="what"><span>{at(item.row.start_at)} · {feedLine(item.row)}</span></span>
                <button class="ghost" onclick={() => (ui.feed = { id: item.row.id, method: (item.row as Feed).method })}>Edit</button>
              {:else}
                <span class="key fussy" aria-hidden="true"></span>
                <span class="what"><span>{at(item.row.start_at)} · Fussy</span></span>
                <button class="ghost" onclick={() => app.removeHabit(item.row.id)}>Remove</button>
              {/if}
            </li>
          {/each}
        </ul>
      </details>
    </section>
  {/if}
{/each}

{#if days.every((d) => !d.items.length)}
  <section class="card"><p class="muted">Nothing logged for {app.baby.name} in the last week yet.</p></section>
{/if}
