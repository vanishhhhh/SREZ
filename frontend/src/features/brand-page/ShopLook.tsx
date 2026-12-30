import { SurfaceControl } from './SurfaceControl';
import type { Surface } from '../../lib/brand-surface';
import { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Field, Media } from '../../components/ui';
import type { ShopLook } from '../../lib/brand-page';
import { money } from '../../lib/format';
import type { ProductCard } from '../../lib/types';
import { SelectionControls, useSelectionProducts } from './LocalCollection';
import { StudioMediaPicker } from './StudioMediaPicker';
import { StudioDialog } from './StudioDialog';
import { PinEditor, project } from './LookPins';
import lookCSS from './local-look.css?inline';
import pinsCSS from './look-pins.css?inline';
import css from './shop-look.css?inline';

type Change = (look: ShopLook) => void;
export const lookIDs = (look?: ShopLook) => look?.pins.map((pin) => pin.product_id) ?? [];
export function LookControls({
  blockSurface,
  value,
  change,
  remove,
  brandID,
  library,
  onStart,
  onUpload,
}: {
  blockSurface?: import('../../lib/brand-surface').Surface;
  value: ShopLook;
  change: Change;
  remove: () => void;
  brandID: number;
  library: number[];
  onStart: () => null | (() => void);
  onUpload: (id: number) => void;
}) {
  const [pending, setPending] = useState<{ product: ProductCard; index: number }>();
  return (
    <>
      {pending && (
        <StudioDialog title={pending.product.name} close={() => setPending(undefined)}>
          {value.photo ? (
            <PinEditor
              expanded
              photo={value.photo}
              items={[pending.product]}
              pins={{}}
              change={(points) => {
                const product_id = pending.product.id;
                const point = points[product_id];
                if (!point) return;
                const pins = value.pins.slice();
                pins[pending.index] = { product_id, ...point };
                change({ ...value, pins });
                setPending(undefined);
              }}
            />
          ) : (
            <p>Сначала выберите фото образа.</p>
          )}
        </StudioDialog>
      )}
      <SelectionControls
        placePin={(product, index) => setPending({ product, index })}
        brandID={brandID}
        value={{ ids: lookIDs(value), heading: '' }}
        remove={remove}
        change={({ ids }) =>
          change({
            ...value,
            pins: ids.map((id) => value.pins.find((pin) => pin.product_id === id)!),
          })
        }
        photoPicker={
          <>
            <h4 className="studio-setting-title">Фото образа</h4>
            <StudioMediaPicker
              brandID={brandID}
              library={library}
              current={value.photo}
              label={value.photo ? 'Заменить фото' : 'Выбрать фото'}
              disabled={false}
              uploadLabel="Загрузить фото образа"
              onStart={onStart}
              onUpload={onUpload}
              choose={(photo) => {
                if (photo !== value.photo) change({ ...value, photo, pins: [] });
              }}
            />
            {value.photo && (
              <SurfaceControl
                photo
                inherited={blockSurface}
                label="Стиль фото образа"
                value={value.photo_surface}
                change={(photo_surface) => change({ ...value, photo_surface })}
              />
            )}
            {!!value.pins.length && (
              <p className="field__hint">
                Перетаскивайте метки или двигайте их стрелками. За краем кадра метки скрыты. При
                замене фото их нужно расставить заново.
              </p>
            )}
            <div className="look-phone">
              <Field label="Кадр на телефоне">
                <select
                  value={value.ratio}
                  onChange={(e) => change({ ...value, ratio: e.target.value })}
                >
                  <option>4:5</option>
                  <option>1:1</option>
                  <option>3:2</option>
                </select>
              </Field>
              <Field label="Выравнивание на телефоне">
                <select
                  value={value.align}
                  onChange={(e) => change({ ...value, align: e.target.value })}
                >
                  <option value="top">Сверху</option>
                  <option value="center">По центру</option>
                  <option value="bottom">Снизу</option>
                </select>
              </Field>
            </div>
          </>
        }
      />
    </>
  );
}

type Display = { look: ShopLook; products: ProductCard[] };
const clamp = (n: number) => Math.max(0, Math.min(1, n));
function ordered({ look, products }: Display) {
  return look.pins.flatMap((pin) => products.find((p) => p.id === pin.product_id) ?? []);
}

// The Studio layer sits outside the sandboxed iframe. Storefront pins sit on the image.
export function LookLayer({
  surface,
  doc,
  scale = 1,
  look,
  products,
  change,
  select,
  selected,
}: Display & {
  surface?: Surface;
  doc?: Document;
  scale?: number;
  change?: Change;
  select?: (id: number) => void;
  selected?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);

  const drag = useRef<{ pointer: number; left: number; top: number; w: number; h: number } | null>(
    null,
  );
  const items = ordered({ look, products });
  const active = selected;
  function activate(id: number) {
    select?.(id);
  }
  useLayoutEffect(() => {
    const layer = ref.current!;
    const root = doc ?? layer.parentElement!;
    let frame = 0;
    function place() {
      const img = root.querySelector<HTMLImageElement>('.look-photo img');
      const rect = img?.getBoundingClientRect();
      const box = layer.getBoundingClientRect();
      const top = doc?.querySelector('.header')?.getBoundingClientRect().bottom ?? 0;
      const vertical = img
        ? parseFloat(getComputedStyle(img).objectPosition.split(' ')[1]) / 100
        : 0.5;
      for (const button of layer.querySelectorAll<HTMLButtonElement>('button[data-pin]')) {
        const pin = look.pins.find((p) => p.product_id === Number(button.dataset.pin));
        const pos =
          pin && img?.naturalWidth && rect?.width ? project(pin, img, rect, vertical) : undefined;
        if (!pos || (doc && (pos.y < top || pos.y > doc.documentElement.clientHeight))) {
          if (!button.hidden) button.hidden = true;
          continue;
        }
        if (button.hidden) button.hidden = false;
        const x = doc ? pos.x * scale : pos.x - box.left;
        const y = doc ? pos.y * scale : pos.y - box.top;
        const left = Math.round(x) + 'px',
          topPx = Math.round(y) + 'px';
        if (button.style.left !== left) button.style.left = left;
        if (button.style.top !== topPx) button.style.top = topPx;
        const tip = button.querySelector<HTMLElement>('span');
        if (tip) {
          tip.style.left =
            Math.max(0, Math.min(x - tip.offsetWidth / 2, box.width - tip.offsetWidth)) -
            x +
            button.offsetWidth / 2 +
            'px';
          tip.style.top =
            y > tip.offsetHeight + 32 ? -tip.offsetHeight - 8 + 'px' : 'calc(100% + 8px)';
        }
      }
      if (doc) frame = requestAnimationFrame(place);
    }
    // WebKit can suppress load and scroll callbacks inside the sandbox.
    const resize = new ResizeObserver(place);
    if (!doc) {
      resize.observe(layer);
      root.addEventListener('load', place, true);
      window.addEventListener('resize', place);
    }
    place();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      root.removeEventListener('load', place, true);
      window.removeEventListener('resize', place);
    };
  }, [doc, scale, look, products, active]);
  function move(id: number, x: number, y: number) {
    change?.({
      ...look,
      pins: look.pins.map((p) => (p.product_id === id ? { ...p, x: clamp(x), y: clamp(y) } : p)),
    });
  }
  return (
    <div
      ref={ref}
      className="preview-pins shop-pins"
      data-block-surface={surface}
      data-edit={!!change}
    >
      <style>{pinsCSS + css}</style>
      {items.map((item, i) => {
        const pin = look.pins.find((p) => p.product_id === item.id)!;
        const label = item.name + ' · ' + money(item.price_kopecks);
        return (
          <button
            type="button"
            className="look-pin"
            key={item.id}
            data-pin={item.id}
            aria-label={'Метка ' + (i + 1) + ': ' + label}
            aria-pressed={active === item.id}
            onFocus={() => activate(item.id)}
            onClick={() => activate(item.id)}
            onKeyDown={(e) => {
              if (!change) return;
              const dx = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft');
              const dy = Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp');
              if (dx || dy) {
                e.preventDefault();
                e.stopPropagation();
                move(item.id, pin.x + dx * 0.01, pin.y + dy * 0.01);
              }
            }}
            onPointerDown={(e) => {
              if (!change || !doc || e.button !== 0 || drag.current) return;
              const img = doc.querySelector<HTMLImageElement>('.look-photo img');
              if (!img?.naturalWidth) return;
              const r = img.getBoundingClientRect();
              const zoom =
                Math.max(r.width / img.naturalWidth, r.height / img.naturalHeight) * scale;
              const w = img.naturalWidth * zoom,
                h = img.naturalHeight * zoom;
              drag.current = {
                pointer: e.pointerId,
                left: e.clientX - pin.x * w,
                top: e.clientY - pin.y * h,
                w,
                h,
              };
              e.currentTarget.setPointerCapture(e.pointerId);
              activate(item.id);
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (d?.pointer === e.pointerId)
                move(item.id, (e.clientX - d.left) / d.w, (e.clientY - d.top) / d.h);
            }}
            onLostPointerCapture={() => {
              drag.current = null;
            }}
          >
            {i + 1}
            {active === item.id && <span>{label}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function ShopLookView({
  surface,
  id,
  brandID,
  selectedPin,
  look,
  products,
  preview,
  selected,
}: {
  surface?: Surface;
  id: string;
  brandID: number;
  selectedPin?: number;
  look: ShopLook;
  products?: ProductCard[];
  preview: boolean;
  selected: boolean;
}) {
  const cards = useSelectionProducts(brandID, preview ? [] : lookIDs(look));
  const items = ordered({ look, products: products ?? cards.data ?? [] });
  const [active, setActive] = useState<number>();
  const chosen = items.find((p) => p.id === (preview ? selectedPin : active)) ?? items[0];
  if (!preview && (!look.photo || !chosen)) return null;
  return (
    <section
      className="container local-look shop-look"
      data-block-surface={surface}
      data-brand-block="shop-look"
      data-block-id={id}
      data-preview-selected={selected || undefined}
      data-ratio={look.ratio}
      data-align={look.align}
    >
      <style>{lookCSS + css}</style>
      {look.photo ? (
        <div className="shop-source" data-photo-surface={look.photo_surface ?? surface}>
          <Media
            authenticated={preview}
            eager
            className="look-photo"
            src={'/media/assets/' + look.photo + '/content'}
            alt="Фото образа"
          />
          {!preview && (
            <LookLayer
              surface={surface}
              look={look}
              products={items}
              selected={chosen?.id}
              select={setActive}
            />
          )}
        </div>
      ) : (
        <p>Выберите фото образа</p>
      )}
      {chosen ? (
        <div className="look-items">
          <h2>Вещи в образе</h2>
          {!preview && (
            <div className="shop-tabs">
              {items.map((p, i) => (
                <button
                  type="button"
                  key={p.id}
                  aria-pressed={chosen.id === p.id}
                  aria-label={p.name}
                  onClick={() => setActive(p.id)}
                  onFocus={() => setActive(p.id)}
                >
                  {i + 1}
                </button>
              ))}
            </div>
          )}
          <ul aria-live="polite">
            {items.map((p, i) => (
              <li data-active={chosen.id === p.id} key={p.id}>
                <Link to={'/products/' + p.id}>
                  <Media className="look-thumb" src={p.preview_image_url} alt="" />
                  <span>
                    <small>Метка №{i + 1}</small>
                    {p.name}
                  </span>
                  <strong>{money(p.price_kopecks)}</strong>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p>
          {look.pins.length
            ? 'Проверьте доступность выбранных вещей'
            : 'Выберите хотя бы одну вещь'}
        </p>
      )}
    </section>
  );
}
