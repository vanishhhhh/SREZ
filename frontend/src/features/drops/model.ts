export const statuses = {
  draft: 'Черновик',
  scheduled: 'Запланирован',
  released: 'Выпущен',
  cancelled: 'Отменён',
  archived: 'В архиве',
};
export type Member = { id: number; name: string; status: string; publication_ready?: boolean };
export type Candidate = Member & { eligible: boolean; unavailable_reason?: string };
export type Drop = {
  id: number;
  title: string;
  slug: string;
  description: string;
  use_banner: boolean;
  release_at: string;
  released_at?: string;
  version: number;
  status: keyof typeof statuses;
  cover_media_id?: number;
  product_ids: number[];
  attempt_count: number;
  last_error?: string;
  next_attempt_at?: string;
};
export type Detail = Drop & {
  products: Member[];
  publication_ready: boolean;
  brand_active: boolean;
};
export function localTime(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
export function utcOffset(date: Date) {
  const minutes = -date.getTimezoneOffset();
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    'UTC' +
    (minutes < 0 ? '-' : '+') +
    pad(Math.floor(Math.abs(minutes) / 60)) +
    ':' +
    pad(Math.abs(minutes) % 60)
  );
}
// Test both sides of a clock change, including non-hour DST transitions.
export function moments(value: string) {
  const wall = Date.parse(value + 'Z');
  if (!Number.isFinite(wall)) return [];
  const offsets = new Set(
    [-1, 0, 1].map((day) => new Date(wall + day * 86400000).getTimezoneOffset()),
  );
  return [...offsets]
    .map((offset) => new Date(wall + offset * 60000))
    .filter((date) => localTime(date) === value)
    .map((date) => date.toISOString())
    .sort();
}
export function instant(value: string, choice = '') {
  const choices = moments(value);
  return choices.length === 1 ? choices[0] : choices.includes(choice) ? choice : undefined;
}
export function form(d?: Detail) {
  return {
    title: d?.title ?? '',
    description: d?.description ?? '',
    slug: d?.slug ?? '',
    use_banner: d?.use_banner ?? false,
    time: d ? localTime(new Date(d.release_at)) : '',
    choice: d ? new Date(Math.floor(Date.parse(d.release_at) / 60000) * 60000).toISOString() : '',
    products: d?.products ?? [],
  };
}
export const actions = {
  schedule: ['Опубликовать анонс', 'Состав и снимок товаров будут зафиксированы.'],
  reschedule: ['Перенести релиз', 'Дата изменится. Снимок анонса останется прежним.'],
  cancel: ['Отменить дроп', 'Резерв будет снят. Товары останутся в черновиках.'],
  archive: ['Архивировать', 'Опубликованные товары продолжат продаваться.'],
  cover: ['Удалить обложку', 'Индивидуальная обложка будет снята.'],
  reload: ['Перечитать дроп', 'Несохранённые изменения будут потеряны.'],
};
export function countdown(time: string, now: number) {
  const s = Math.ceil((Date.parse(time) - now) / 1000);
  if (s <= 0) return 'Время релиза наступило';
  return (
    Math.floor(s / 86400) +
    ' дн. ' +
    [Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60, s % 60]
      .map((n) => String(n).padStart(2, '0'))
      .join(':')
  );
}
export function label(map: Record<string, string>, key: string, fallback: string) {
  return Object.hasOwn(map, key) ? map[key] : fallback;
}

export function reconcile(base: Detail, local: ReturnType<typeof form>, latest: Detail) {
  const before = form(base),
    remote = form(latest);
  const changedTime = local.time !== before.time || local.choice !== before.choice;
  return {
    title: local.title === before.title ? remote.title : local.title,
    slug: local.slug === before.slug ? remote.slug : local.slug,
    description: local.description === before.description ? remote.description : local.description,
    use_banner: local.use_banner === before.use_banner ? remote.use_banner : local.use_banner,
    time: changedTime ? local.time : remote.time,
    choice: changedTime ? local.choice : remote.choice,
    products:
      local.products.map((p) => p.id).join() === before.products.map((p) => p.id).join()
        ? remote.products
        : local.products,
  };
}
