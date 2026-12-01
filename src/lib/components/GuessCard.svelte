<script lang="ts">
  // What the app filled in for the baby in the last day because nothing was
  // logged: each with "Fix", and "Looks right" to keep them all as logged.
  // × puts the card away on this phone; the guesses still stand.
  import { app } from '../state.svelte';
  import { ui } from '../ui.svelte';
  import { clockAt, dur, tidy } from '../format';
  import { KIND_LABEL } from '../model';
  import { nursingSeconds, type BabyFeed, type BabySleep } from '../baby';

  const tz = $derived(app.settings.time_zone);
  const at = (iso: string) => clockAt(Date.parse(iso), tz);
  const g = $derived(app.babyGuesses);
  const key = $derived(`guess:${[...g.sleeps.map((s) => `${s.id}:${s.woke_at}`), ...g.feeds.map((f) => f.id)].join('|')}`);
  const shown = $derived((g.sleeps.length || g.feeds.length) && !ui.isDismissed(key));
  let saving = $state(false);

  function sleepLine(s: BabySleep): string {
    const kind = KIND_LABEL[s.kind];
    const start = s.asleep_at ?? s.in_bed_at!;
    if (s.guess?.made) return `${kind}, ${at(start)}${s.woke_at ? ` to ${at(s.woke_at)}` : ' on'} (nothing logged then)`;
    const parts: string[] = [];
    if (s.guess?.asleep) parts.push(`asleep about ${at(s.asleep_at!)}`);
    if (s.guess?.wakings) parts.push('back asleep after a night waking');
    if (s.guess?.end && s.woke_at) parts.push(`woke about ${at(s.woke_at)}`);
    return `${kind} from ${at(start)}, ${parts.join(', ')} (not marked)`;
  }

  function feedLine(f: BabyFeed): string {
    const s = nursingSeconds(f, app.now);
    const sides = [s.left ? `${Math.round(s.left / 60)} min on the left` : '', s.right ? `${Math.round(s.right / 60)} min on the right` : '']
      .filter(Boolean)
      .join(' and ');
    return `Nursing from ${at(f.start_at)}, timer left on: taken as ${sides || 'under a minute'}`;
  }

  async function confirm() {
    saving = true;
    try {
      await app.confirmBabyGuesses();
    } finally {
      saving = false;
    }
  }
</script>

{#if shown}
  <section class="card guesses">
    <div class="spread">
      <h3>Filled in for you</h3>
      <button class="ghost" aria-label="Put this away; the guesses stand" onclick={() => ui.dismiss(key)}>×</button>
    </div>
    <p class="muted" style="margin: 4px 0 0">Nothing was logged for these, so the app went by his usual day. Fix any that are wrong.</p>
    <ul class="sleeps" style="margin-top: 6px">
      {#each g.sleeps as s (s.id)}
        <li>
          <span class="key {s.kind} guess" aria-hidden="true"></span>
          <span class="what"><span>{tidy(sleepLine(s))}</span></span>
          <button class="ghost" onclick={() => ui.fixBabySleep(s)}>Fix</button>
        </li>
      {/each}
      {#each g.feeds as f (f.id)}
        <li>
          <span class="key feed guess" aria-hidden="true"></span>
          <span class="what"><span>{tidy(feedLine(f))}</span></span>
          <button class="ghost" onclick={() => (ui.feed = { id: f.id, method: f.method })}>Fix</button>
        </li>
      {/each}
    </ul>
    <button class="primary" style="width: 100%; margin-top: 8px" disabled={saving} onclick={confirm}>Looks right</button>
  </section>
{/if}
