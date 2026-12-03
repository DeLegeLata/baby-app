<script lang="ts">
  // The baby's feeds, after Huckleberry's feed tile: how long since the last
  // feed began, when the next is due, a stopwatch per breast, and a bottle.
  import { app } from '../state.svelte';
  import { ui } from '../ui.svelte';
  import { clockAt, dur, since, tidy } from '../format';
  import { MILK_LABEL, SIDE_LABEL, type Feed, type Side } from '../model';
  import { nursingSeconds, type FeedLike } from '../baby';

  const tz = $derived(app.settings.time_zone);
  const at = (ms: number) => clockAt(ms, tz);
  const f = $derived(app.feed);
  const norms = $derived(app.babyNorms);

  // The stopwatch ticks every second while a feed runs; the rest of the app moves by the minute.
  let tick = $state(Date.now());
  $effect(() => {
    if (!f.running) return;
    tick = Date.now();
    const id = setInterval(() => (tick = Date.now()), 1000);
    return () => clearInterval(id);
  });
  const running = $derived(f.running as Feed | null);
  const secs = $derived(running ? nursingSeconds(running, tick) : null);
  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

  // The ring fills from the last feed's start toward the next one due.
  const R = 46;
  const C = 2 * Math.PI * R;
  const elapsed = $derived(f.last ? app.now - f.last.start : 0);
  const share = $derived(f.last ? Math.min(1, elapsed / (f.gapMin * 60_000)) : 0);
  const big = $derived.by(() => {
    if (!f.last) return '--';
    const m = Math.floor(elapsed / 60_000);
    return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}` : `${m}m`;
  });

  const dueLine = $derived.by(() => {
    if (f.status === 'none') return 'No feeds logged yet.';
    if (f.status === 'feeding') return 'Feeding now.';
    if (f.status === 'night') return 'Night: feed him when he wakes. No due time or nudges until 7 a.m.';
    if (f.status === 'stale' && f.last)
      return `No feed logged since ${at(f.last.start)}. Log the next one here.`;
    if (!f.nextAt) return '';
    const when = at(f.nextAt);
    if (f.status === 'overdue') return `Next feed was due at ${when}, ${since(app.now - f.nextAt)} ago.`;
    if (f.status === 'due') return `Next feed due now (${when}).`;
    return `Next feed about ${when}, in ${since(f.nextAt - app.now)}.`;
  });

  function describe(x: FeedLike): string {
    if (x.method === 'bottle') return `Bottle ${x.bottle_ml ?? '?'} mL${x.milk ? `, ${MILK_LABEL[x.milk].toLowerCase()}` : ''}`;
    const s = nursingSeconds(x, app.now);
    const parts = [s.left ? `L ${Math.round(s.left / 60)} min` : '', s.right ? `R ${Math.round(s.right / 60)} min` : ''].filter(Boolean);
    return `Nursed ${parts.join(' · ') || 'under a minute'}`;
  }

  // While nursing, the feed running is the last one: say when it began, not "Last:".
  const lastLine = $derived(
    !f.last
      ? ''
      : f.status === 'feeding'
        ? tidy(`This feed started at ${at(f.last.start)}. The clock counts from there.`)
        : tidy(`Last: ${f.last.feeds.map(describe).join(' + ')}, started ${at(f.last.start)}.`)
  );

  const today = $derived(
    app.babyShownFeeds
      .filter((x) => !x.deleted_at && Date.parse(x.start_at) >= app.now - 24 * 3_600_000)
      .sort((a, b) => Date.parse(b.start_at) - Date.parse(a.start_at))
  );

  const lastBottle = $derived([...app.feeds].reverse().find((x) => x.method === 'bottle') ?? null);

  function sideLabel(side: Side): string {
    if (!secs) return `Start ${SIDE_LABEL[side].toLowerCase()}`;
    return SIDE_LABEL[side];
  }
</script>

<section class="card status">
  <div class="feedclock">
    <svg viewBox="0 0 112 112" role="img" aria-label="Time since the last feed began">
      <circle class="track" cx="56" cy="56" r={R} />
      {#if f.last}
        <circle
          class="fill {f.status}"
          cx="56"
          cy="56"
          r={R}
          stroke-dasharray={C}
          stroke-dashoffset={C * (1 - share)}
        />
      {/if}
      <text x="56" y="58" text-anchor="middle" font-size="22" font-weight="650">{big}</text>
      <text x="56" y="78" text-anchor="middle" font-size="11" style="fill: var(--muted)">since last feed</text>
    </svg>
    <div>
      <p class="next" style="margin-top: 0">{tidy(dueLine)}</p>
      {#if lastLine}<p class="muted">{lastLine}</p>{/if}
      {#if f.status !== 'none'}
        <p class="muted">
          Every {dur(f.gapMin)} or so by day, start to start{f.ownGapMin !== null ? ', from his last 4 days' : ` (usual at ${norms.label})`}.
        </p>
      {/if}
    </div>
  </div>

  <div class="sides" role="group" aria-label="Nursing">
    {#each ['left', 'right'] as const as side}
      <button aria-pressed={running?.side === side} onclick={() => app.nurse(side)}>
        <span>{sideLabel(side)}</span>
        {#if secs}<span class="secs">{mmss(secs[side])}</span>{/if}
        {#if !secs && f.nextSide === side}<span class="muted">start here</span>{/if}
      </button>
    {/each}
  </div>
  {#if running}
    <p class="muted" style="text-align: center">
      {running.side ? `On the ${running.side}. Tap it to pause, the other side to switch.` : 'Paused. Tap a side to carry on.'}
    </p>
    <div class="row">
      <button class="primary" style="flex: 1" onclick={() => app.finishNursing()}>Done nursing</button>
      <button class="ghost" onclick={() => app.removeFeed(running.id)}>Discard</button>
    </div>
  {:else if f.lastNurse}
    <p class="muted" style="text-align: center">
      Last nursing: left {Math.round(f.lastNurse.left / 60)} min, right {Math.round(f.lastNurse.right / 60)} min{f.nextSide
        ? `. Start on the ${f.nextSide}, which got less.`
        : '.'}
    </p>
  {/if}

  {#if app.topUp && !running}
    <button
      style="width: 100%; margin-top: 10px"
      onclick={() => (ui.feed = { id: null, method: 'bottle', ml: app.topUp!.offerMl[0], topUp: true })}
    >
      Top-up bottle
    </button>
  {/if}

  <div class="row" style="margin-top: 10px">
    {#if lastBottle?.bottle_ml && lastBottle.milk}
      <button style="flex: 1" onclick={() => app.bottle(lastBottle.bottle_ml!, lastBottle.milk!)}>
        Bottle {lastBottle.bottle_ml} mL {lastBottle.milk === 'formula' ? 'formula' : 'breast milk'}
      </button>
    {/if}
    <button style="flex: 1" onclick={() => (ui.feed = { id: null, method: 'bottle' })}>
      {lastBottle ? 'Other bottle' : 'Bottle'}
    </button>
  </div>
  <button class="link" style="margin-top: 8px" onclick={() => (ui.feed = { id: null, method: 'breast' })}>Add a feed from earlier</button>
</section>

<section class="card">
  <div class="spread">
    <h3>Feeds, last 24 hours</h3>
    <span class="tag">{f.today.sessions} today</span>
  </div>
  <p class="muted" style="margin: 4px 0 0">
    Today since midnight:
    {#if f.today.bottleMl}Bottles {f.today.bottleMl} mL ({f.today.formulaMl} formula, {f.today.breastMilkMl} breast milk).{/if}
    {#if f.today.nurseMin}Nursing {dur(f.today.nurseMin)}.{/if}
    {#if !f.today.bottleMl && !f.today.nurseMin}None yet since he got up.{/if}
    A usual bottle at {norms.label} is {norms.bottleMl[0]} to {norms.bottleMl[1]} mL.
  </p>
  {#if today.length}
    <ul class="sleeps" style="margin-top: 6px">
      {#each today as x (x.id)}
        <li>
          <span class="key feed {x.guess ? 'guess' : ''}" aria-hidden="true"></span>
          <span class="what">
            <b>{tidy(at(Date.parse(x.start_at)))}</b>
            <span class="muted">{describe(x)}{!x.end_at && x.method === 'breast' ? ' (running)' : ''}{x.guess ? ' (end assumed: timer left on)' : ''}</span>
          </span>
          <button class="ghost" onclick={() => (ui.feed = { id: x.id, method: x.method })}>Edit</button>
        </li>
      {/each}
    </ul>
  {/if}
</section>
