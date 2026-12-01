// The CSV export: every sleep, one row each, times in the household zone.
import { dayOf, netSleepMinutes, wakingMinutes } from './engine';
import { toLocalInput } from './format';
import { ACTIVITY_LABEL, type Feed, type Sleep } from './model';

const COLUMNS = [
  'date',
  'kind',
  'in_bed',
  'asleep',
  'woke',
  'minutes_asleep',
  'night_wakings',
  'minutes_awake_in_night',
  'place',
  'mood',
  'before_sleep',
  'with_soother',
  'soother_put_back_in',
  'note',
  'deleted'
];

function cell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function sleepsCsv(sleeps: Sleep[], timeZone: string, now = Date.now()): string {
  const local = (iso: string | null) => (iso ? toLocalInput(iso, timeZone).replace('T', ' ') : '');
  const rows = sleeps
    .filter((s) => s.asleep_at || s.in_bed_at)
    .sort((a, b) => Date.parse(a.asleep_at ?? a.in_bed_at!) - Date.parse(b.asleep_at ?? b.in_bed_at!))
    .map((s) => [
      dayOf(s, timeZone),
      s.kind,
      local(s.in_bed_at),
      local(s.asleep_at),
      local(s.woke_at),
      s.asleep_at ? Math.round(netSleepMinutes(s, now)) : '',
      s.wakings.length,
      Math.round(wakingMinutes(s, s.woke_at ? Date.parse(s.woke_at) : now)),
      s.place,
      s.mood,
      (s.activities ?? []).map((a) => ACTIVITY_LABEL[a]).join('; '),
      s.soother === true ? 'yes' : s.soother === false ? 'no' : '',
      s.wakings.filter((w) => w.soother).length || '',
      s.note,
      s.deleted_at ? 'yes' : ''
    ]);
  return [COLUMNS, ...rows].map((r) => r.map(cell).join(',')).join('\n') + '\n';
}

/** Share sheet where the phone has one (iPhone home-screen app), else a download. */
export async function saveFile(name: string, text: string, type = 'text/csv') {
  const file = new File([text], name, { type });
  const nav = navigator as Navigator & { canShare?: (data: { files: File[] }) => boolean };
  if (nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: name });
      return;
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const FEED_COLUMNS = ['date', 'start', 'end', 'method', 'left_min', 'right_min', 'bottle_ml', 'milk', 'note', 'deleted'];

/** Every feed, one row each, times in the household zone. */
export function feedsCsv(feeds: Feed[], timeZone: string): string {
  const local = (iso: string | null) => (iso ? toLocalInput(iso, timeZone).replace('T', ' ') : '');
  const rows = [...feeds]
    .sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at))
    .map((f) => [
      local(f.start_at).slice(0, 10),
      local(f.start_at),
      local(f.end_at),
      f.method,
      f.method === 'breast' ? Math.round((f.left_sec ?? 0) / 60) : '',
      f.method === 'breast' ? Math.round((f.right_sec ?? 0) / 60) : '',
      f.bottle_ml ?? '',
      f.milk ?? '',
      f.note,
      f.deleted_at ? 'yes' : ''
    ]);
  return [FEED_COLUMNS, ...rows].map((r) => r.map(cell).join(',')).join('\n') + '\n';
}
