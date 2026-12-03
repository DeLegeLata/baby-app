<script lang="ts">
  // A bottle, or a feed entered after the fact, or one to correct: when it
  // started, and the millilitres or the minutes on each side.
  import { untrack } from 'svelte';
  import { app } from '../state.svelte';
  import { ui } from '../ui.svelte';
  import { fromLocalInput, toLocalInput } from '../format';
  import { MILK_LABEL, SIDE_LABEL, type FeedMethod, type Milk, type Side } from '../model';
  import { NURSE_ML_PER_MIN, NURSE_SIDE_CAP_MIN, nursingSeconds, type TopUp } from '../baby';
  import TimeField from './TimeField.svelte';

  let dialog = $state<HTMLDialogElement | null>(null);
  let method = $state<FeedMethod>('bottle');
  let start = $state('');
  let ml = $state(120);
  let milk = $state<Milk>('formula');
  let leftMin = $state(0);
  let rightMin = $state(0);
  let lastSide = $state<Side | null>(null);
  let note = $state('');
  let error = $state('');
  let confirming = $state(false);
  /** the top-up suggestion, fixed when the sheet opens so it does not shift while she types */
  let advice = $state<TopUp | null>(null);

  const tz = $derived(app.settings.time_zone);
  const editing = $derived(ui.feed?.id ? (app.feeds.find((f) => f.id === ui.feed!.id) ?? null) : null);

  const kg = (x: number) => `${x.toFixed(2).replace(/0$/, '')} kg`;
  const range = (a: number, b: number) => (b > a ? `${a} to ${b}` : `${a}`);

  // What this feed gave him so far, what he needs, and the bottle to offer.
  const adviceLines = $derived.by(() => {
    const a = advice;
    if (!a) return null;
    const secs = a.session.feeds
      .filter((f) => f.method === 'breast')
      .map((f) => nursingSeconds(f, app.now))
      .reduce((x, y) => ({ left: x.left + y.left, right: x.right + y.right }), { left: 0, right: 0 });
    const L = Math.round(secs.left / 60);
    const R = Math.round(secs.right / 60);
    const nursed = a.nurseMl ? `nursed ${L + R} min (left ${L}, right ${R}), about ${a.nurseMl[1]} mL` : '';
    const bottle = a.bottleMl ? `a ${a.bottleMl} mL bottle` : '';
    const got = nursed && bottle ? `${bottle}, and ${nursed}` : nursed || bottle;
    const w = a.weight;
    const at = w.source === 'typical' ? `At about ${kg(w.kg)} (typical for his age: no weight logged)` : `At ${kg(w.kg)}`;
    const need = `${at} he needs about ${range(a.needMl[0], a.needMl[1])} mL a feed.`;
    const offer = range(a.offerMl[0], a.offerMl[1]);
    const ask =
      a.verdict === 'enough'
        ? `That looks like enough. If he still roots or sucks his hands, offer about ${offer} mL.`
        : a.verdict === 'maybe'
          ? `He may have had enough. If he still seems hungry, offer about ${offer} mL.`
          : `Offer about ${offer} mL.`;
    return {
      got: `This feed so far: ${got}.`,
      need,
      ask,
      note: a.nurseMl
        ? `A rough guess: nursing counts as about ${NURSE_ML_PER_MIN[1]} mL a minute, up to ${NURSE_SIDE_CAP_MIN} minutes a side.`
        : ''
    };
  });

  $effect(() => {
    const draft = ui.feed;
    if (!draft) {
      dialog?.close();
      return;
    }
    untrack(load);
    if (!dialog?.open) dialog?.showModal();
  });

  function load() {
    const f = editing;
    const lastBottle = [...app.feeds].reverse().find((x) => x.method === 'bottle');
    method = f?.method ?? ui.feed?.method ?? 'bottle';
    start = toLocalInput(f?.start_at ?? new Date().toISOString(), tz);
    ml = f?.bottle_ml ?? ui.feed?.ml ?? lastBottle?.bottle_ml ?? app.babyNorms.bottleMl[0];
    milk = f?.milk ?? lastBottle?.milk ?? 'formula';
    const secs = f ? nursingSeconds(f, Date.now()) : { left: 0, right: 0 };
    leftMin = Math.round(secs.left / 60);
    rightMin = Math.round(secs.right / 60);
    lastSide = f?.last_side ?? null;
    note = f?.note ?? '';
    error = '';
    confirming = false;
    advice = !f && ui.feed?.topUp ? app.topUp : null;
  }

  function close() {
    ui.feed = null;
  }

  async function save() {
    const startAt = fromLocalInput(start, tz);
    if (!startAt) return void (error = 'Give the time it started.');
    if (Date.parse(startAt) > Date.now() + 60_000) return void (error = 'That time is still to come.');
    let fields;
    if (method === 'bottle') {
      if (!(ml > 0 && ml <= 400)) return void (error = 'Give the millilitres, 1 to 400.');
      fields = {
        method,
        start_at: startAt,
        end_at: startAt,
        bottle_ml: Math.round(ml),
        milk,
        left_sec: 0,
        right_sec: 0,
        side: null,
        side_since: null,
        last_side: null,
        note: note.trim() || null
      };
    } else {
      if (leftMin < 0 || rightMin < 0 || leftMin + rightMin > 180) return void (error = 'Give the minutes on each side.');
      const total = (leftMin + rightMin) * 60_000;
      const side = lastSide ?? (rightMin > 0 ? 'right' : leftMin > 0 ? 'left' : null);
      fields = {
        method,
        start_at: startAt,
        end_at: new Date(Date.parse(startAt) + total).toISOString(),
        left_sec: Math.round(leftMin * 60),
        right_sec: Math.round(rightMin * 60),
        side: null,
        side_since: null,
        last_side: side,
        bottle_ml: null,
        milk: null,
        note: note.trim() || null
      };
    }
    if (editing) await app.saveFeed(editing.id, fields);
    else await app.addFeed(fields);
    close();
  }

  async function remove() {
    if (!editing) return;
    await app.removeFeed(editing.id);
    close();
  }
</script>

<dialog bind:this={dialog} onclose={close}>
  <div class="spread">
    <h3>{editing ? 'Edit feed' : advice ? 'Top-up bottle' : method === 'bottle' ? 'Bottle' : 'Add a feed'}</h3>
    <button class="ghost" onclick={close}>Close</button>
  </div>

  {#if adviceLines}
    <div class="topup">
      <p>{adviceLines.got}</p>
      <p class="muted">{adviceLines.need}</p>
      <p><b>{adviceLines.ask}</b></p>
      {#if adviceLines.note}<p class="muted">{adviceLines.note}</p>{/if}
    </div>
  {:else}
    <div class="chips" role="group" aria-label="Kind of feed">
      <button aria-pressed={method === 'breast'} onclick={() => (method = 'breast')}>Nursing</button>
      <button aria-pressed={method === 'bottle'} onclick={() => (method = 'bottle')}>Bottle</button>
    </div>
  {/if}

  <label for="feed-start">Started</label>
  <TimeField id="feed-start" bind:value={start} />

  {#if method === 'bottle'}
    <label for="feed-ml">Amount</label>
    <div class="stepper" id="feed-ml">
      <button aria-label="10 mL less" onclick={() => (ml = Math.max(10, ml - 10))}>−</button>
      <output>{ml} mL</output>
      <button aria-label="10 mL more" onclick={() => (ml = Math.min(400, ml + 10))}>+</button>
    </div>
    <div class="chips" style="margin-top: 8px" role="group" aria-label="Usual amounts">
      {#each [60, 90, 120, 150, 180] as v}
        <button aria-pressed={ml === v} onclick={() => (ml = v)}>{v}</button>
      {/each}
    </div>
    <label for="feed-milk">Milk</label>
    <div class="chips" id="feed-milk" role="group">
      {#each ['breast', 'formula'] as const as m}
        <button aria-pressed={milk === m} onclick={() => (milk = m)}>{MILK_LABEL[m]}</button>
      {/each}
    </div>
  {:else}
    <div class="grid2">
      <div>
        <label for="feed-left">Left, minutes</label>
        <input id="feed-left" type="number" inputmode="numeric" min="0" max="90" bind:value={leftMin} />
      </div>
      <div>
        <label for="feed-right">Right, minutes</label>
        <input id="feed-right" type="number" inputmode="numeric" min="0" max="90" bind:value={rightMin} />
      </div>
    </div>
    <label for="feed-side">Ended on</label>
    <div class="chips" id="feed-side" role="group">
      {#each ['left', 'right'] as const as s}
        <button aria-pressed={lastSide === s} onclick={() => (lastSide = lastSide === s ? null : s)}>{SIDE_LABEL[s]}</button>
      {/each}
    </div>
  {/if}

  <label for="feed-note">Note</label>
  <textarea id="feed-note" bind:value={note} maxlength="300"></textarea>

  {#if error}<p class="flag">{error}</p>{/if}
  <button class="primary" style="width: 100%; margin-top: 12px" onclick={save}>Save</button>

  {#if editing}
    <div class="row" style="margin-top: 8px">
      {#if confirming}
        <button style="color: var(--alarm)" onclick={remove}>Really delete</button>
        <button class="ghost" onclick={() => (confirming = false)}>Keep</button>
      {:else}
        <button class="ghost" onclick={() => (confirming = true)}>Delete</button>
      {/if}
    </div>
    <p class="muted">Deleting removes it from both phones.</p>
  {/if}
</dialog>

<style>
  .topup {
    background: var(--accent-soft);
    border-radius: 10px;
    padding: 8px 12px;
    margin: 4px 0 8px;
  }
  .topup p {
    margin: 4px 0;
  }
</style>
