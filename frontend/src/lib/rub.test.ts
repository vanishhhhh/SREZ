import { expect, it } from 'vitest';
import { rub } from './pricing';

it('форматирует целые копейки с единственным знаком и без потери точности', () => {
  for (const [value, result] of Object.entries({
    '0': '0',
    '1': '0,01',
    '99': '0,99',
    '100': '1',
    '150': '1,50',
    '9007199254740993123': '90 071 992 547 409 931,23',
  })) {
    expect(rub(value).replaceAll('\u00a0', ' ')).toBe(result + ' ₽');
    expect(rub('-' + value).replaceAll('\u00a0', ' ')).toBe(
      (value === '0' ? '' : '−') + result + ' ₽',
    );
  }
  expect(rub(-150)).toBe('−1,50 ₽');
});
