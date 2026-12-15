import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { useLoad } from '../../lib/hooks';
import type { Brand } from '../../lib/types';
import type { Overview } from './Dashboard';

type SetupBrand = Pick<Brand, 'status' | 'name' | 'slug' | 'description' | 'logo_url'>;
type Step = { label: string; done: boolean; to: string; required?: boolean };
export function QuickActions({
  brand,
  sections,
}: {
  brand: Pick<Brand, 'status' | 'id'>;
  sections: string[];
}) {
  const actions = [
    ['products', 'Добавить товар', '/studio/brands/' + brand.id + '/products/new'],
    ['promocodes', 'Создать промокод', '?tab=promocodes&create=1'],
    ['orders', 'Открыть заказы', '?tab=orders'],
    ['page', 'Оформить витрину', '?tab=page'],
  ].filter(
    ([section]) =>
      sections.includes(section) && (brand.status !== 'suspended' || section === 'orders'),
  );
  return actions.length ? (
    <nav className="overview-actions" aria-label="Быстрые действия">
      {actions.map(([key, label, to]) => (
        <Link className="button button--outline" key={key} to={to}>
          {label}
        </Link>
      ))}
    </nav>
  ) : null;
}
export function Setup({
  brand,
  sections,
  canReconcile,
  data,
}: {
  brand: Brand;
  sections: string[];
  canReconcile: boolean;
  data: Overview;
}) {
  const enabled = sections.includes('page');
  const page = useLoad(
    (signal) =>
      enabled
        ? api.brandPageEditor(brand.id, signal).then((state) => state.revision)
        : Promise.resolve(null),
    [brand.id, enabled],
  );
  return (
    <>
      {page.error && (
        <p role="status">
          Не удалось проверить оформление витрины.{' '}
          <button className="text-link" onClick={() => void page.reload()}>
            Повторить
          </button>
        </p>
      )}
      <Checklist
        canReconcile={canReconcile}
        brand={brand}
        sections={sections}
        data={data}
        revision={page.data}
      />
    </>
  );
}
export function Checklist({
  brand,
  sections,
  canReconcile,
  data,
  revision,
  preview = false,
}: {
  brand: SetupBrand;
  sections: string[];
  canReconcile: boolean;
  data: Overview;
  revision: number | null;
  preview?: boolean;
}) {
  if (brand.status === 'suspended') return null;
  const steps: Step[] = [];
  const published = brand.status === 'active';
  if (!published && sections.includes('settings')) {
    steps.push(
      {
        label: 'Заполнить название, адрес и описание',
        done: !!(brand.name.trim() && brand.slug && brand.description?.trim()),
        to: '?tab=settings',
        required: true,
      },
      { label: 'Загрузить логотип', done: !!brand.logo_url, to: '?tab=settings', required: true },
      {
        label: 'Опубликовать бренд',
        done: published,
        to: '?tab=settings',
        required: true,
      },
    );
  }
  const { catalog, inventory } = data;
  if (sections.includes('products') && catalog)
    steps.push({
      label: 'Добавить первый товар',
      done: catalog.draft + catalog.published + catalog.hidden > 0,
      to: '?tab=products',
    });
  if (sections.includes('page') && revision !== null)
    steps.push({ label: 'Сохранить оформление витрины', done: revision > 0, to: '?tab=page' });
  if (canReconcile && sections.includes('inventory') && inventory?.variants)
    steps.push({
      label: 'Настроить учёт размеров и цветов',
      done: inventory.unreconciled === 0,
      to: '?tab=inventory&reconciliation=unreconciled',
    });
  const done = steps.filter((step) => step.done).length;
  if (done === steps.length) return null;
  return (
    <details className="setup-checklist" open={!published}>
      <summary>
        {published ? 'Рекомендации' : 'Настройка бренда'}{' '}
        <span>
          {done} из {steps.length}
        </span>
        <progress aria-label="Выполнено шагов" value={done} max={steps.length} />
      </summary>
      <div>
        {[true, false].map((required) => {
          const group = steps.filter((step) => !!step.required === required);
          return group.length ? (
            <section key={String(required)}>
              <h3>{required ? 'Публикация бренда' : 'Дополнительно · необязательно'}</h3>
              <ul>
                {group.map((step) => (
                  <li key={step.label} data-done={step.done}>
                    {step.done ? (
                      <span>✓ {step.label}</span>
                    ) : preview ? (
                      <span>○ {step.label}</span>
                    ) : (
                      <Link to={step.to}>○ {step.label}</Link>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ) : null;
        })}
      </div>
    </details>
  );
}
