import { useLayoutEffect, type ReactNode } from 'react';
import {
  Link,
  useLocation,
  useNavigate,
  useNavigationType,
  useOutletContext,
} from 'react-router-dom';
import { Empty, Icon, Loading, LoadError } from '../../components/ui';
import { useLoad } from '../../lib/hooks';
import { rub } from '../../lib/pricing';
import { date, payments, states, type AdminContext, type Order } from './api';

export function useStaff() {
  return useOutletContext<AdminContext>();
}
export function Failure({ status, retry }: { status: number | null; retry: () => void }) {
  if (status === 403)
    return (
      <Empty
        title="Нет доступа"
        action={
          <Link className="button button--outline" to="/catalog">
            Вернуться в магазин
          </Link>
        }
      >
        Недостаточно прав для просмотра этого раздела.
      </Empty>
    );
  if (status === 404 || status === 400)
    return (
      <Empty
        title={status === 404 ? 'Данные не найдены' : 'Проверьте параметры запроса'}
        action={
          <Link className="text-link" to="/admin">
            К началу
          </Link>
        }
      />
    );
  return <LoadError message="Не удалось загрузить данные. Проверьте соединение." retry={retry} />;
}
export function Data<T>({
  load,
  children,
}: {
  load: ReturnType<typeof useLoad<T>>;
  children: (data: T) => ReactNode;
}) {
  if (load.error) return <Failure status={load.errorStatus} retry={load.reload} />;
  if (!load.data) return <Loading />;
  return <>{children(load.data)}</>;
}
export function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="page-heading">
      <div>
        <h1>{title}</h1>
        {children}
      </div>
    </div>
  );
}
export function Back({ kind }: { kind: 'orders' | 'brands' }) {
  const location = useLocation(),
    navigate = useNavigate();
  const label = kind === 'orders' ? 'Заказы' : 'Бренды';
  return (
    <Link
      className="pa-back"
      to={'/admin/' + kind}
      onClick={(e) => {
        if (
          location.state?.registry === kind &&
          !e.metaKey &&
          !e.ctrlKey &&
          !e.shiftKey &&
          !e.altKey &&
          e.button === 0
        ) {
          e.preventDefault();
          navigate(-1);
        }
      }}
    >
      <Icon name="back" size={16} />
      {label}
    </Link>
  );
}

// Keep only the scroll offset, never the API payload or session data.
const offsets = new Map<string, number>();
export function RestorePosition() {
  const { key } = useLocation();
  const type = useNavigationType();
  useLayoutEffect(() => {
    const y = type === 'POP' ? (offsets.get(key) ?? 0) : 0;
    // Removing preceding siblings during cleanup may already have clamped scrollY.
    const remember = () => {
      offsets.set(key, window.scrollY);
    };
    const frame = requestAnimationFrame(() => {
      window.scrollTo({ top: y, behavior: 'instant' });
      window.addEventListener('scroll', remember, { passive: true });
      document.addEventListener('click', remember, true);
    });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', remember);
      document.removeEventListener('click', remember, true);
      if (offsets.size > 60) offsets.delete(offsets.keys().next().value!);
    };
  }, [key, type]);
  return null;
}
export function Badge({ state, label }: { state: string; label: string }) {
  return (
    <span className="pa-badge" data-status={state}>
      {label}
    </span>
  );
}
export function OrderState({ order, payment = false }: { order: Order; payment?: boolean }) {
  const value = payment ? order.payment_state : order.status;
  return (
    <Badge
      state={payment ? value : 'order-' + value}
      label={(payment ? payments : states)[value] ?? value}
    />
  );
}
export function OrderLink({ order, registry = false }: { order: Order; registry?: boolean }) {
  return (
    <Link
      className="pa-link"
      state={registry ? { registry: 'orders' } : undefined}
      to={'/admin/orders/' + order.id}
    >
      № {order.id}
    </Link>
  );
}
export function Panel({
  title,
  to,
  children,
}: {
  title: string;
  to?: string;
  children: ReactNode;
}) {
  return (
    <section className="pa-panel">
      <div className="pa-heading">
        <h2>{title}</h2>
        {to && (
          <Link className="pa-link" to={to} aria-label={'Все · ' + title}>
            Все <Icon size={15} />
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}
export function Recent({
  items,
  to,
  review = false,
}: {
  items: Order[];
  to: string;
  review?: boolean;
}) {
  return (
    <Panel title={review ? 'Требуют проверки' : 'Последние заказы'} to={to}>
      {items.length ? (
        items.map((o) => (
          <Link className="pa-row" key={o.id} to={'/admin/orders/' + o.id}>
            <div>
              <b>№ {o.id}</b>
              <small>{date(o.created_at)}</small>
            </div>
            <OrderState order={o} payment />
            <b>{rub(o.total_kopecks)}</b>
          </Link>
        ))
      ) : (
        <p className="pa-muted">{review ? 'Нет заказов для проверки' : 'Заказов пока нет'}</p>
      )}
    </Panel>
  );
}
