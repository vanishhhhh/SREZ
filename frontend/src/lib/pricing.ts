export type Pricing = {
  gross_kopecks: string;
  discount_kopecks: string;
  net_kopecks: string;
  code?: string;
  name?: string;
};
export function rub(value: string | number) {
  const amount = BigInt(value);
  const n = amount < 0n ? -amount : amount;
  const fraction = n % 100n;
  return (
    (amount < 0n ? '−' : '') +
    (n / 100n).toLocaleString('ru-RU') +
    (fraction ? ',' + String(fraction).padStart(2, '0') : '') +
    ' ₽'
  );
}
export function decimal(v: unknown): v is string {
  return typeof v === 'string' && /^(0|[1-9]\d{0,18})$/.test(v);
}
export function validPrice(v: unknown): v is Pricing & Record<string, unknown> {
  const p = v as Pricing;
  return (
    !!p &&
    decimal(p.gross_kopecks) &&
    decimal(p.discount_kopecks) &&
    decimal(p.net_kopecks) &&
    BigInt(p.gross_kopecks) === BigInt(p.discount_kopecks) + BigInt(p.net_kopecks)
  );
}
