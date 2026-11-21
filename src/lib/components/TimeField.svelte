<script lang="ts">
  // A time that is quick to nudge with a thumb: big buttons to move it by 5 or
  // 15 minutes or an hour, a day back or forward, or to now. The phone's own
  // picker is still there under "Type it". The value is a datetime-local
  // string in the household zone ('' for none), the same as the input it replaces.
  import { app } from '../state.svelte';
  import { clock12, keyLabel, toLocalInput } from '../format';

  let {
    id,
    value = $bindable(''),
    onchange,
    fallback = ''
  }: {
    id: string;
    value?: string;
    onchange?: () => void;
    /** what "Set" fills in when empty; now if not given */
    fallback?: string;
  } = $props();

  let typing = $state(false);

  // A time alone ('HH:MM', as a type="time" input holds it) has no day to move.
  const timeOnly = $derived(/^\d{2}:\d{2}$/.test(value) || (!value && !fallback.includes('T') && fallback !== ''));
  const parts = $derived(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value) ?? /^()()()(\d{2}):(\d{2})$/.exec(value)
  );
  const dayText = $derived(parts && parts[1] ? keyLabel(`${parts[1]}-${parts[2]}-${parts[3]}`) : '');
  const timeText = $derived(parts ? clock12(Number(parts[4]) * 60 + Number(parts[5])) : '');

  const now = () => {
    const full = toLocalInput(new Date().toISOString(), app.settings.time_zone);
    return timeOnly ? full.slice(11) : full;
  };

  function set(next: string) {
    value = next;
    onchange?.();
  }

  const pad = (n: number) => String(n).padStart(2, '0');

  /** Wall-clock arithmetic: the value has no zone, so plain UTC sums are exact. */
  function shift(minutes: number) {
    if (!parts) return;
    if (!parts[1]) {
      const m = (((Number(parts[4]) * 60 + Number(parts[5]) + minutes) % 1440) + 1440) % 1440;
      return set(`${pad(Math.floor(m / 60))}:${pad(m % 60)}`);
    }
    const [, y, m, d, hh, mm] = parts.map(Number);
    const t = new Date(Date.UTC(y, m - 1, d, hh, mm) + minutes * 60_000);
    set(`${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}T${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`);
  }
</script>

<div class="timefield" {id}>
  {#if parts}
    <div class="spread">
      <span class="when"><span class="muted">{dayText}</span> <b>{timeText}</b></span>
      <span>
        <button class="ghost" onclick={() => (typing = !typing)}>{typing ? 'Done' : 'Type it'}</button>
        <button class="ghost" onclick={() => set('')}>Clear</button>
      </span>
    </div>
    <div class="steps" role="group" aria-label="Move the time">
      <button onclick={() => shift(-60)}>−1 h</button>
      <button onclick={() => shift(-15)}>−15</button>
      <button onclick={() => shift(-5)}>−5</button>
      <button onclick={() => shift(5)}>+5</button>
      <button onclick={() => shift(15)}>+15</button>
      <button onclick={() => shift(60)}>+1 h</button>
    </div>
    <div class="steps" role="group" aria-label="Move the day">
      {#if parts[1]}<button onclick={() => shift(-24 * 60)}>Day before</button>{/if}
      <button onclick={() => set(now())}>Now</button>
      {#if parts[1]}<button onclick={() => shift(24 * 60)}>Day after</button>{/if}
    </div>
    {#if typing}
      {#if parts[1]}
        <input type="datetime-local" bind:value oninput={() => onchange?.()} />
      {:else}
        <input type="time" bind:value oninput={() => onchange?.()} />
      {/if}
    {/if}
  {:else}
    <div class="spread">
      <span class="muted">Not set</span>
      <span>
        <button onclick={() => set(now())}>Now</button>
        {#if fallback}<button onclick={() => set(fallback)}>Set a time</button>{/if}
      </span>
    </div>
  {/if}
</div>

<style>
  .timefield {
    border: 1px solid var(--line, #ccc);
    border-radius: 12px;
    padding: 8px 10px;
  }
  .when {
    white-space: nowrap;
  }
  .when b {
    font-size: 1.5rem;
  }
  .spread > span:last-child {
    white-space: nowrap;
  }
  .spread > span:last-child button {
    min-height: 36px;
    padding: 0 8px;
  }
  .steps {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(0, 1fr));
    grid-auto-flow: column;
    gap: 6px;
    margin-top: 8px;
  }
  .steps button {
    min-height: 44px;
    padding: 0 4px;
  }
  input {
    margin-top: 8px;
    width: 100%;
  }
</style>
