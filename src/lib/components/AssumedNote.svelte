<script lang="ts">
  // A note about a time the app assumed, with "Set the real time". Swipe it
  // sideways or tap × to put it away and let the assumed time stand.
  import type { Snippet } from 'svelte';
  import { ui } from '../ui.svelte';

  let {
    key,
    label = 'Set the real time',
    onfix,
    banner = false,
    card = false,
    closeLabel = 'Dismiss, keep the assumed time',
    children
  }: {
    key: string;
    label?: string;
    onfix?: () => void;
    banner?: boolean;
    card?: boolean;
    closeLabel?: string;
    children: Snippet;
  } = $props();

  let dx = $state(0);
  let startX: number | null = null;
  let startY = 0;
  let sliding = false;

  function down(e: PointerEvent) {
    if ((e.target as HTMLElement).closest('button')) return;
    startX = e.clientX;
    startY = e.clientY;
    sliding = false;
  }

  function move(e: PointerEvent) {
    if (startX === null) return;
    const x = e.clientX - startX;
    // Only a sideways drag slides it; an up-and-down one is the page scrolling.
    if (!sliding && Math.abs(x) > 10 && Math.abs(x) > Math.abs(e.clientY - startY)) {
      sliding = true;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    }
    if (sliding) dx = x;
  }

  function up() {
    if (sliding && Math.abs(dx) > 90) ui.dismiss(key);
    startX = null;
    sliding = false;
    dx = 0;
  }
</script>

{#if !ui.isDismissed(key)}
  <div
    class="note"
    class:banner
    class:card
    style:transform="translateX({dx}px)"
    style:opacity={1 - Math.min(Math.abs(dx) / 200, 0.7)}
    style:transition={dx === 0 ? 'transform 0.2s, opacity 0.2s' : 'none'}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
    role="group"
  >
    <div class="spread">
      <div class="text">{@render children()}</div>
      <button class="ghost close" aria-label={closeLabel} onclick={() => ui.dismiss(key)}>×</button>
    </div>
    {#if onfix}<button onclick={onfix}>{label}</button>{/if}
  </div>
{/if}

<style>
  .note {
    touch-action: pan-y;
    margin: 6px 0;
  }
  .spread {
    align-items: flex-start;
  }
  .close {
    font-size: 1.4rem;
    line-height: 1;
    min-height: 36px;
    min-width: 36px;
    padding: 0;
  }
</style>
