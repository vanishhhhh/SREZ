import { Link, useLocation } from 'react-router-dom';
import { validReturnPath } from '../../lib/format';
import './guest-section.css';

const sections = {
  wishlists: {
    title: 'Вишлисты',
    description: 'Собирайте вещи в отдельные списки и делитесь подборками.',
  },
  orders: {
    title: 'Мои заказы',
    description: 'Смотрите историю заказов, статусы и сроки резервов.',
  },
  studio: {
    title: 'Студия бренда',
    description:
      'Оформляйте витрину и управляйте товарами. Можно создать свой бренд или получить приглашение от владельца.',
  },
  cart: {
    title: 'Корзина',
    description: 'Проверяйте выбранные размеры и количество вещей перед оформлением заказа.',
  },
  favorites: {
    title: 'Избранное',
    description: 'Сохраняйте понравившиеся вещи, чтобы быстро к ним вернуться.',
  },
};

export function GuestSection({ section }: { section: keyof typeof sections }) {
  const { pathname, search, hash } = useLocation();
  const state = { from: validReturnPath(pathname + search + hash) };
  const { title, description } = sections[section];
  return (
    <section className="guest-section" data-section={section} aria-labelledby="guest-section-title">
      <div className="container guest-section__inner">
        <h1 id="guest-section-title">{title}</h1>
        <p className="guest-section__description">{description}</p>
        <div className="guest-section__actions">
          <Link className="button button--solid" to="/register" state={state}>
            Создать аккаунт
          </Link>
          <Link className="text-link" to="/login" state={state}>
            Войти
          </Link>
        </div>
      </div>
    </section>
  );
}
