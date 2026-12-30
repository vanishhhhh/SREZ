import { type Surface, validSurface } from './brand-surface';
export type Kind = 'heading' | 'text' | 'button' | 'product';
export type Part = { id: number; kind: Kind; value: string; productID?: number };
export type Slot = {
  id: number;
  image: boolean;
  text: string;
  photo?: number;
  photo_surface?: Surface;
};
export const orders = ['123', '132', '213', '231', '312', '321'];
export const settings = {
  layout: ['50/50', '70/30', 'Во всю ширину', 'Три колонки'],
  align: ['Слева', 'По центру', 'Справа'],
  space: ['Компактные', 'Обычные', 'Большие'],
  surface: ['Песок', 'Белый', 'Графит'],
  mobile: ['Фото первым', 'Текст первым'],
};
export function emptySection(photo?: number) {
  return {
    photo,
    photo_surface: undefined as Surface | undefined,
    slots: [1, 2, 3].map((id): Slot => ({ id, image: false, text: '' })),
    phoneOrder: orders[0],
    right: false,
    layout: '70/30',
    overlay: true,
    align: 'Слева',
    space: 'Обычные',
    surface: 'Песок',
    mobile: 'Фото первым',
    parts: [] as Part[],
  };
}
export type Section = ReturnType<typeof emptySection>;
const id = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const text = (v: unknown, max: number) => typeof v === 'string' && [...v].length <= max;
export function validSection(value: unknown): value is Section {
  if (!value || typeof value !== 'object') return false;
  const s = value as Section;
  const limits = { heading: 90, text: 500, button: 40, product: 0 };
  return (
    Object.entries(settings).every(([key, options]) =>
      options.includes(s[key as keyof typeof settings]),
    ) &&
    orders.includes(s.phoneOrder) &&
    typeof s.right === 'boolean' &&
    typeof s.overlay === 'boolean' &&
    validSurface(s.photo_surface) &&
    (s.photo === undefined || id(s.photo)) &&
    Array.isArray(s.slots) &&
    s.slots.length === 3 &&
    s.slots.every(
      (slot, i) =>
        slot?.id === i + 1 &&
        typeof slot.image === 'boolean' &&
        text(slot.text, 240) &&
        validSurface(slot.photo_surface) &&
        (slot.photo === undefined || id(slot.photo)),
    ) &&
    Array.isArray(s.parts) &&
    s.parts.length <= 12 &&
    s.parts.every(
      (part) =>
        id(part?.id) &&
        Object.hasOwn(limits, part.kind) &&
        text(part.value, limits[part.kind]) &&
        (part.kind === 'product' ? id(part.productID) : part.productID === undefined),
    ) &&
    new Set(s.parts.map((part) => part.id)).size === s.parts.length
  );
}
