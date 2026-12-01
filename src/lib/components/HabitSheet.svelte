<script lang="ts">
  // Log a screen, a daytime soother or a tummy-time spell from earlier, or
  // correct or remove one; for the baby, also a fussy tap's time and note.
  import { untrack } from 'svelte';
  import { app } from '../state.svelte';
  import { ui } from '../ui.svelte';
  import { fromLocalInput, toLocalInput } from '../format';
  import TimeField from './TimeField.svelte';

  let dialog = $state<HTMLDialogElement | null>(null);
  let start = $state('');
  let end = $state('');
  let note = $state('');
  let error = $state('');
  let confirming = $state(false);
  let guessed = $state(false);

  const tz = $derived(app.settings.time_zone);
  const kind = $derived(ui.habit?.kind ?? 'screen');
  const forBaby = $derived(kind === 'tummy' || kind === 'fussy');
  const WORDS = {
    screen: { noun: 'screen', earlier: 'An earlier screen', on: 'Screen on', off: 'Screen off', still: 'on' },
    soother: { noun: 'soother', earlier: 'An earlier soother', on: 'Soother in', off: 'Soother out', still: 'in' },
    tummy: { noun: 'tummy time', earlier: 'Earlier tummy time', on: 'Started', off: 'Ended', still: 'going' },
    fussy: { noun: 'fussy spell', earlier: 'An earlier fussy spell', on: 'When', off: '', still: '' }
  } as const;
  const words = $derived(WORDS[kind]);

  $effect(() => {
    const draft = ui.habit;
    if (!draft) {
      dialog?.close();
      return;
    }
    untrack(() => {
      const list = draft.kind === 'tummy' || draft.kind === 'fussy' ? app.babyHabits : app.habits;
      const existing = draft.id ? (list.find((h) => h.id === draft.id) as (typeof list)[number] & { guess?: boolean }) : null;
      const back = draft.kind === 'tummy' ? 5 : draft.kind === 'fussy' ? 0 : 30;
      start = toLocalInput(existing?.start_at ?? new Date(Date.now() - back * 60_000).toISOString(), tz);
      end = existing ? (existing.end_at ? toLocalInput(existing.end_at, tz) : '') : toLocalInput(new Date().toISOString(), tz);
      note = existing?.note ?? '';
      guessed = Boolean(existing?.guess);
      error = '';
      confirming = false;
    });
    if (!dialog?.open) dialog?.showModal();
  });

  function close() {
    ui.habit = null;
  }

  async function save() {
    const draft = ui.habit;
    if (!draft) return;
    const startAt = fromLocalInput(start, tz);
    const endAt = draft.kind === 'fussy' ? startAt : fromLocalInput(end, tz);
    if (!startAt) return void (error = 'Give the day and time it started.');
    if (Date.parse(startAt) > Date.now() + 60_000) return void (error = 'That time is still to come.');
    if (endAt && Date.parse(endAt) < Date.parse(startAt)) return void (error = 'It has to end after it starts.');
    if (endAt && Date.parse(endAt) > Date.now() + 60_000) return void (error = 'The end is still to come.');
    const text = note.trim() || null;
    if (draft.kind === 'tummy' || draft.kind === 'fussy') await app.saveBabyHabit(draft.id, draft.kind, startAt, endAt, text);
    else await app.saveHabit(draft.id, draft.kind, startAt, endAt, text);
    close();
  }

  /** "It lasted 5 minutes": the end follows the start. */
  function lasted(min: number) {
    const from = fromLocalInput(start, tz);
    if (!from) return;
    end = toLocalInput(new Date(Date.parse(from) + min * 60_000).toISOString(), tz);
  }

  async function remove() {
    const id = ui.habit?.id;
    if (!id) return;
    await app.removeHabit(id);
    close();
  }
</script>

<dialog bind:this={dialog} onclose={close}>
  <div class="spread">
    <h3>{ui.habit?.id ? `Edit ${words.noun}` : words.earlier}</h3>
    <button class="ghost" onclick={close}>Close</button>
  </div>

  {#if guessed}
    <p class="muted">Nobody marked the end, so the app assumed it. Set the real time, or Save to keep it.</p>
  {/if}

  <label for="habit-start">{words.on}</label>
  <TimeField id="habit-start" bind:value={start} />
  {#if kind !== 'fussy'}
    <label for="habit-end">{words.off} (empty if still {words.still})</label>
    <TimeField id="habit-end" bind:value={end} fallback={start} />
    {#if kind === 'tummy'}
      <div class="chips" role="group" aria-label="How long it lasted">
        {#each [2, 5, 10, 15] as min}
          <button onclick={() => lasted(min)}>{min} min</button>
        {/each}
      </div>
    {/if}
  {/if}

  <label for="habit-note">Note (optional)</label>
  <input id="habit-note" bind:value={note} maxlength="200" />

  {#if error}<p class="flag">{error}</p>{/if}
  <button class="primary" style="width: 100%; margin-top: 12px" onclick={save}>Save</button>

  {#if ui.habit?.id}
    <div class="row" style="margin-top: 8px">
      {#if confirming}
        <button style="color: var(--alarm)" onclick={remove}>Really remove</button>
        <button class="ghost" onclick={() => (confirming = false)}>Keep</button>
      {:else}
        <button class="ghost" onclick={() => (confirming = true)}>Remove</button>
      {/if}
    </div>
  {/if}
</dialog>
