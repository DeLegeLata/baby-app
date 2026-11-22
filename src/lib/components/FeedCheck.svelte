<script lang="ts">
  // After a feed: was that enough for his weight? A rough guess the parents asked
  // for: bottles count as logged, nursing is estimated from the minutes. Swipe it
  // away or tap × once read; a top-up brings it back with the new total.
  import { app } from '../state.svelte';
  import { ui } from '../ui.svelte';
  import { keyLabel, tidy } from '../format';
  import { percentileLabel } from '../growth';
  import AssumedNote from './AssumedNote.svelte';

  const c = $derived(app.feedCheck);
  const norms = $derived(app.babyNorms);
  const kg = (x: number) => `${x.toFixed(2).replace(/0$/, '')} kg`;

  const head = $derived.by(() => {
    if (!c) return '';
    if (c.verdict === 'enough') return 'Looks like enough';
    if (c.verdict === 'maybe') return 'Might be a little short';
    return `Looks short by about ${c.topUpMl![0]} mL`;
  });

  const got = $derived.by(() => {
    if (!c) return '';
    const n = c.nurseMl;
    if (!n) return `This feed: a ${c.bottleMl} mL bottle.`;
    const nursing = `about ${n[1]} mL from nursing (${n[0]} to ${n[2]})`;
    if (!c.bottleMl) return `This feed: ${nursing}.`;
    return `This feed: about ${c.gotMl[1]} mL, a ${c.bottleMl} mL bottle plus ${nursing}.`;
  });

  const need = $derived(
    c
      ? `At ${kg(c.weight.kg)} he needs about ${c.needMl[0]} to ${c.needMl[1]} mL a feed: 150 to 200 mL per kg a day, over ${c.feedsPerDay} feeds (${c.ownFeeds ? 'his last 2 days' : `usual at ${norms.label}`}).`
      : ''
  );

  const weight = $derived.by(() => {
    if (!c) return '';
    const w = c.weight;
    const p = w.percentile === null ? '' : ` (${percentileLabel(w.percentile)} percentile)`;
    if (w.source === 'logged') return `Weight ${kg(w.kg)}, weighed ${keyLabel(w.on!)}${p}.`;
    if (w.source === 'projected')
      return `Weight about ${kg(w.kg)}: ${kg(w.fromKg!)} on ${keyLabel(w.on!)}, carried forward along his ${w.percentile === null ? 'line' : `${percentileLabel(w.percentile)} percentile`}.`;
    return `No weight logged yet, so this uses a typical ${kg(w.kg)} for his age. Add his weight on the Growth tab.`;
  });

  const gain = $derived.by(() => {
    const g = c?.gain;
    if (!g) return '';
    let line = `Gaining ${g.gPerDay} g a day since ${keyLabel(g.since)}; staying on his line would be about ${g.holdLine} g a day (${percentileLabel(g.fromP)} to ${percentileLabel(g.toP)} percentile).`;
    if (g.falling) line += ' He has dropped across a percentile line: worth raising with his doctor.';
    return line;
  });
</script>

{#if c}
  <AssumedNote
    key={c.key}
    card
    closeLabel="Dismiss this feed check"
    label={c.verdict === 'enough' ? '' : `Log a top-up bottle`}
    onfix={c.verdict === 'enough' ? undefined : () => (ui.feed = { id: null, method: 'bottle', ml: c.topUpMl![0] })}
  >
    <h3 class="check {c.verdict}">{head}</h3>
    <p>{tidy(got)}</p>
    {#if c.topUpMl}
      <p>
        {tidy(
          `If he still shows hunger cues (rooting, sucking his hands, fussing), offer a ${c.topUpMl[0]}${c.topUpMl[1] > c.topUpMl[0] ? ` to ${c.topUpMl[1]}` : ''} mL top-up.`
        )}
      </p>
    {/if}
    <p class="muted">{tidy(need)}</p>
    <p class="muted">{tidy(weight)}</p>
    {#if gain}<p class={c.gain?.falling ? 'flag' : 'muted'}>{tidy(gain)}</p>{/if}
    <p class="muted">
      A rough guess: nursing minutes say little about how much he drank. Steady weight gain and 6 or more wet diapers a
      day are the real checks.
    </p>
  </AssumedNote>
{/if}

<style>
  .check {
    margin: 0 0 4px;
  }
  .check.maybe {
    color: var(--warn);
  }
  .check.short {
    color: var(--alarm);
  }
  p {
    margin: 4px 0;
  }
</style>
