export const dayMs = 86400000;
export function shiftDay(day: string, offset: number) {
  return new Date(Date.parse(day) + offset * dayMs).toISOString().slice(0, 10);
}
export function recentRange(today: string, days: number) {
  return { from: shiftDay(today, 1 - days), until: shiftDay(today, 1) };
}

const formatter = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
export function displayDay(day: string) {
  return formatter.format(Date.parse(day));
}
export function inclusiveEnd(until: string) {
  return Number.isFinite(Date.parse(until)) ? shiftDay(until, -1) : '';
}
export function apiPeriod(from: string, end: string) {
  return { from, until: shiftDay(end, 1) };
}

export function presetRange(days: number, fixedDay?: string) {
  return recentRange(fixedDay ?? new Date().toISOString().slice(0, 10), days);
}
