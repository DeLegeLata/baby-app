<script lang="ts">
  // The screens, at the foot where a thumb reaches them: the toddler's five, the
  // baby's four (Growth beside Feed, since his weight sets the feed check). A dot marks a tab that needs a look: a screen on or the soother
  // in, a bath due; for the baby, a feed due or running, or his nap window open.
  import { app } from '../state.svelte';
  import { TABS, ui, type Tab } from '../ui.svelte';

  const all: { id: Tab; label: string; icon: string }[] = [
    { id: 'sleep', label: 'Sleep', icon: 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z' },
    { id: 'habits', label: 'Habits', icon: 'M3 5h18v11H3z M8 20h8 M12 16v4' },
    { id: 'bath', label: 'Bath', icon: 'M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z' },
    { id: 'feed', label: 'Feed', icon: 'M10 2h4 M9 5h6 M9.5 5 8 8v12a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2V8l-1.5-3 M8 12h8' },
    { id: 'growth', label: 'Growth', icon: 'M3 16 16 3l5 5L8 21z M7 12l2 2 M10 9l2 2 M13 6l2 2' },
    { id: 'history', label: 'History', icon: 'M4 20V11 M10 20V5 M16 20v-6 M21 20H3' }
  ];

  const tabs = $derived(TABS[ui.kid].map((id) => all.find((t) => t.id === id)!));

  const dot = $derived<Record<Tab, boolean>>(
    ui.kid === 'baby'
      ? {
          sleep: app.babyNext?.status === 'now' || app.babyNext?.status === 'past',
          feed: ['feeding', 'due', 'overdue'].includes(app.feed.status),
          habits: false,
          bath: false,
          growth: false,
          history: false
        }
      : {
          sleep: false,
          habits: Boolean(app.screen.running || app.soother.running),
          bath: app.bath.due,
          feed: false,
          growth: false,
          history: false
        }
  );

  function open(tab: Tab) {
    ui.tab = tab;
    window.scrollTo(0, 0);
  }
</script>

<nav class="tabbar" aria-label="Screens" style="grid-template-columns: repeat({tabs.length}, 1fr)">
  {#each tabs as tab (tab.id)}
    <button aria-current={ui.tab === tab.id ? 'page' : undefined} onclick={() => open(tab.id)}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d={tab.icon} />
      </svg>
      <span>{tab.label}</span>
      {#if dot[tab.id]}<i class="dot" aria-label="needs a look"></i>{/if}
    </button>
  {/each}
</nav>
