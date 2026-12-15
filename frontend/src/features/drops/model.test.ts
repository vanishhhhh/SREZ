import { expect, test, vi } from 'vitest';
import { instant, moments, utcOffset, localTime, countdown, label } from './model';
test('local release minute survives timezone conversion', () => {
  const local = '2030-07-14T18:45';
  expect(localTime(new Date(instant(local)!))).toBe(local);
  expect(instant('2030-02-30T12:00')).toBeUndefined();
  expect(instant('')).toBeUndefined();
});
test('countdown never asserts a release and diagnostics do not echo unknown categories', () => {
  const time = '2030-06-01T00:00:00Z';
  expect(countdown(time, Date.parse(time) - 1)).toBe('0 дн. 00:00:01');
  expect(countdown(time, Date.parse(time))).toBe('Время релиза наступило');
  expect(label({}, 'SQL failure', 'Сбой')).toBe('Сбой');
});
test('Amsterdam requires an explicit autumn offset and rejects the spring gap', () => {
  vi.stubEnv('TZ', 'Europe/Amsterdam');
  try {
    const value = '2027-10-31T02:30';
    const choices = moments(value);
    expect(choices).toEqual(['2027-10-31T00:30:00.000Z', '2027-10-31T01:30:00.000Z']);
    expect(instant(value)).toBeUndefined();
    expect(choices.map((i) => instant(value, i))).toEqual(choices);
    expect(choices.map((i) => utcOffset(new Date(i)))).toEqual(['UTC+02:00', 'UTC+01:00']);
    expect(instant('2027-03-28T02:30')).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
  }
});
