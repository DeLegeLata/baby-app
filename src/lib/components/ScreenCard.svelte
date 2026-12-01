<script lang="ts">
  // Today's screens against the Canadian Paediatric Society guide: under 1 hour
  // a day, and none in the hour before bed (research/10). The clock counts down
  // what is left of the hour while a screen is on, then counts up past it. After
  // 30 minutes it asks "Still on?"; with no answer the screen counts as off at
  // the 30-minute mark (habits.ts, guessHabits).
  import { app } from '../state.svelte';
  import { ui } from '../ui.svelte';
  import { clockAt, dayLabel, dur, tidy } from '../format';
  import { CHECK_GRACE_MIN, CHECK_MIN, SCREEN_LIMIT_MIN, asking, checkFrom, minutesOn, sessions } from '../habits';
  import { dateKey } from '../time';
  import Countdown from './Countdown.svelte';

  const tz = $derived(app.settings.time_zone);
  const at = (iso: string | number) => tidy(clockAt(typeof iso === 'number' ? iso : Date.parse(iso), tz));
  const screen = $derived(app.screen);
  const all = $derived(sessions(app.habits, 'screen').reverse());
  const today = $derived(all.filter((s) => dateKey(s.start_at, tz) === app.today || !s.end_at));
  const earlier = $derived(all.filter((s) => !today.includes(s)).slice(0, 8));
  const length = (start: string, end: string | null) => dur(((end ? Date.parse(end) : app.now) - Date.parse(start)) / 60_000);
  const ask = $derived(asking(screen.running, app.now));
  /** the latest screen, when the app took it as off in the last two hours */
  const taken = $derived(today.find((s) => s.guess && app.now - Date.parse(s.end_at!) < 2 * 3_600_000) ?? null);
</script>

<section class="card">
  <div class="spread">
    <h3>Screens</h3>
    {#if screen.running}<span class="tag">On</span>{:else if screen.over}<span class="tag">Over 1 h</span>{/if}
  </div>

  <Countdown mode="limit" goal={SCREEN_LIMIT_MIN} running={Boolean(screen.running)} used={(now) => minutesOn(app.habits, 'screen', app.today, tz, now)} />

  {#if screen.running && ask}
    <p class="ask">Is the TV still on?</p>
    <div class="row">
      <button class="primary" style="flex: 1" onclick={() => app.screenStillOn()}>Still on</button>
      <button style="flex: 1" onclick={() => app.stopHabit('screen')}>It's off</button>
    </div>
    <p class="muted center">
      No answer by {at(checkFrom(screen.running) + (CHECK_MIN + CHECK_GRACE_MIN) * 60_000)} and it counts as off at
      {at(checkFrom(screen.running) + CHECK_MIN * 60_000)}.
    </p>
  {:else if screen.running}
    <button class="primary big-button" onclick={() => app.stopHabit('screen')}>Screen off</button>
    <p class="muted center">Asks at {at(checkFrom(screen.running) + CHECK_MIN * 60_000)} if it is still on.</p>
  {:else}
    <button class="big-button" onclick={() => app.startHabit('screen')}>Screen on</button>
  {/if}

  {#if taken && !screen.running}
    <div class="note">
      <p style="margin: 0">
        Nobody said the screen from {at(taken.start_at)} was still on, so it counts as off at {at(taken.end_at!)}.
      </p>
      <div class="row" style="margin-top: 6px">
        <button onclick={() => app.screenStillOn()}>It's still on</button>
        <button onclick={() => app.confirmHabit(taken.id)}>Looks right</button>
        <button class="ghost" onclick={() => (ui.habit = { id: taken.id, kind: 'screen' })}>Set the time</button>
      </div>
    </div>
  {/if}

  {#if screen.lines.length > 1}
    <ul class="reasons">
      {#each screen.lines.slice(1) as line}<li>{line}</li>{/each}
    </ul>
  {/if}

  {#if today.length}
    <ul class="sleeps" style="margin-top: 8px">
      {#each today as s (s.id)}
        <li>
          <span class="what">
            <b>{at(s.start_at)}{s.end_at ? ` to ${at(s.end_at)}` : ', still on'}</b>
            <span class="muted"> · {length(s.start_at, s.end_at)}{s.guess ? ' (off assumed)' : ''}</span>
          </span>
          <button class="ghost" onclick={() => (ui.habit = { id: s.id, kind: 'screen' })}>Edit</button>
        </li>
      {/each}
    </ul>
  {/if}
  <button class="link" style="margin-top: 8px" onclick={() => (ui.habit = { id: null, kind: 'screen' })}>Add a screen from earlier</button>

  {#if earlier.length}
    <details>
      <summary>Earlier days</summary>
      <ul class="sleeps">
        {#each earlier as s (s.id)}
          <li>
            <span class="what">
              {dayLabel(s.start_at, tz)}, {at(s.start_at)}{s.end_at ? ` to ${at(s.end_at)}` : ', still on'}
              <span class="muted"> · {length(s.start_at, s.end_at)}{s.guess ? ' (off assumed)' : ''}</span>
            </span>
            <button class="ghost" onclick={() => (ui.habit = { id: s.id, kind: 'screen' })}>Edit</button>
          </li>
        {/each}
      </ul>
    </details>
  {/if}

  <p class="muted" style="margin: 8px 0 0">
    The Canadian Paediatric Society suggests under 1 hour a day for ages 2 to 5, and none in the hour before bed. A
    screen still on when he goes to bed stops then.
  </p>
</section>
