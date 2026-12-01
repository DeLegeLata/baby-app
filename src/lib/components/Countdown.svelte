<script lang="ts">
  // A big clock for a daily allowance or goal: it counts down what is left of
  // the day's minutes while the thing runs, then flips and counts up past it.
  // `limit` (screens): the time left, then "over" in red. `goal` (tummy time):
  // the time to go, then "past the goal" in green.
  import { app } from '../state.svelte';

  let {
    used,
    goal,
    running,
    mode
  }: {
    /** minutes so far today, counting a running one up to `now` */
    used: (now: number) => number;
    goal: number;
    running: boolean;
    mode: 'limit' | 'goal';
  } = $props();

  let tick = $state(Date.now());
  $effect(() => {
    if (!running) return;
    tick = Date.now();
    const id = setInterval(() => (tick = Date.now()), 1000);
    return () => clearInterval(id);
  });

  const usedSec = $derived(Math.max(0, Math.round(used(running ? tick : app.now) * 60)));
  const leftSec = $derived(goal * 60 - usedSec);
  const past = $derived(leftSec <= 0);

  function clock(sec: number): string {
    const s = Math.abs(sec);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  }

  const caption = $derived(
    mode === 'limit' ? (past ? 'over the hour today' : 'left today') : past ? 'past the goal today' : 'to go today'
  );
  const share = $derived(Math.min(1, usedSec / (goal * 60)));
</script>

<div class="countdown {mode} {past ? 'past' : ''} {running ? 'running' : ''}" aria-live="off">
  <p class="countdown-time">{past && usedSec > goal * 60 ? '+' : ''}{clock(past ? usedSec - goal * 60 : leftSec)}</p>
  <p class="countdown-caption">{caption}</p>
  <div class="countdown-bar" aria-hidden="true"><i style="width: {share * 100}%"></i></div>
</div>
