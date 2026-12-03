<script lang="ts">
  // The feed at a glance on his Sleep tab, so the two things done most sit on
  // one screen: since the last feed, the next one due, and one tap to start
  // nursing or give his usual bottle. The Feed tab has the rest.
  import { app } from '../state.svelte';
  import { ui } from '../ui.svelte';
  import { clockAt, since, tidy } from '../format';
  import { SIDE_LABEL } from '../model';

  const tz = $derived(app.settings.time_zone);
  const f = $derived(app.feed);
  const lastBottle = $derived([...app.feeds].reverse().find((x) => x.method === 'bottle' && !x.deleted_at) ?? null);

  const line = $derived.by(() => {
    if (f.status === 'none') return 'No feeds logged yet.';
    if (f.status === 'feeding') return `Nursing since ${clockAt(f.last!.start, tz)}.`;
    const ago = `Last fed ${since(app.now - f.last!.start)} ago`;
    if (f.status === 'stale') return `No feed logged since ${clockAt(f.last!.start, tz)}.`;
    if (f.status === 'night' || !f.nextAt) return `${ago}.`;
    if (f.status === 'due' || f.status === 'overdue') return `${ago}: next was due ${clockAt(f.nextAt, tz)}.`;
    return `${ago}. Next about ${clockAt(f.nextAt, tz)}.`;
  });
</script>

<section class="card feedstrip">
  <div class="spread">
    <p class="{f.status === 'due' || f.status === 'overdue' ? 'flag' : ''}" style="margin: 0">
      {tidy(line)}{f.nextSide && !f.running ? ` Start on the ${f.nextSide}.` : ''}
    </p>
    <button class="ghost" onclick={() => ui.showKid('baby', 'feed')}>Feeds</button>
  </div>
  <div class="row" style="margin-top: 8px">
    {#if f.running}
      <button class="primary" style="flex: 1" onclick={() => app.finishNursing()}>Done nursing</button>
    {:else}
      {#each ['left', 'right'] as const as side}
        <button style="flex: 1" class={f.nextSide === side ? 'next-side' : ''} onclick={() => app.nurse(side)}>
          {SIDE_LABEL[side]}
        </button>
      {/each}
      {#if lastBottle?.bottle_ml && lastBottle.milk}
        <button style="flex: 1.5" onclick={() => app.bottle(lastBottle.bottle_ml!, lastBottle.milk!)}>
          {lastBottle.bottle_ml} mL bottle
        </button>
      {:else}
        <button style="flex: 1" onclick={() => (ui.feed = { id: null, method: 'bottle' })}>Bottle</button>
      {/if}
    {/if}
  </div>
  {#if app.topUp && !f.running}
    <button
      style="width: 100%; margin-top: 8px"
      onclick={() => (ui.feed = { id: null, method: 'bottle', ml: app.topUp!.offerMl[0], topUp: true })}
    >
      Top-up bottle
    </button>
  {/if}
</section>
