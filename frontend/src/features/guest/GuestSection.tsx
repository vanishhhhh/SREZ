import { Link, useLocation } from 'react-router-dom';
import { Icon } from '../../components/ui';
import { validReturnPath } from '../../lib/format';
import studioCover from '../storefront/editorial/fashion-cover.webp';
import studioCoverMobile from '../storefront/editorial/fashion-cover-mobile.webp';
import './guest-section.css';

const buyerSections = {
  wishlists: {
    title: 'Вишлисты',
    description: 'Зарегистрируйтесь или войдите, чтобы пользоваться вишлистами.',
  },
  orders: {
    title: 'Мои заказы',
    description: 'Зарегистрируйтесь или войдите, чтобы смотреть заказы и сроки резервов.',
  },
  favorites: {
    title: 'Избранное',
    description: 'Зарегистрируйтесь или войдите, чтобы сохранять понравившиеся вещи.',
  },
  cart: {
    title: 'Корзина',
    description:
      'Зарегистрируйтесь или войдите, чтобы добавлять вещи в корзину и оформлять заказы.',
  },
};

const studio = {
  title: 'Твой бренд. Твоя студия.',
  description:
    'Создавай и развивай свой бренд на SREZ. Управляй каталогом, оформляй карточки товаров и представляй свои коллекции покупателям.',
  benefits: [
    ['bag', 'Управляй каталогом', 'Создавай и редактируй карточки товаров своего бренда.'],
    [
      'image',
      'Настраивай товары',
      'Управляй вариантами товаров: размерами, цветами, фотографиями и остатками.',
    ],
    [
      'user',
      'Развивай свой бренд',
      'Представляй коллекции и знакомь покупателей со своей продукцией.',
    ],
  ],
};

export function GuestSection({ section }: { section: keyof typeof buyerSections | 'studio' }) {
  const { pathname, search, hash } = useLocation();
  const state = { from: validReturnPath(pathname + search + hash) };
  const isStudio = section === 'studio';
  const content = isStudio ? studio : buyerSections[section];
  return (
    <div
      className={
        isStudio ? 'guest-section guest-section--studio' : 'guest-section guest-section--compact'
      }
    >
      <section className="guest-section__hero" aria-labelledby="guest-section-title">
        <div className="container guest-section__inner">
          <div className="guest-section__copy">
            {isStudio && <p className="guest-section__label">Студия бренда</p>}
            <h1 id="guest-section-title">{content.title}</h1>
            <p className="guest-section__description">{content.description}</p>
            <div className="guest-section__actions">
              <Link className="button button--solid" to="/register" state={state}>
                {isStudio ? 'Начать работу со SREZ' : 'Зарегистрироваться'}
              </Link>
              <Link className="text-link" to="/login" state={state}>
                {isStudio ? 'Войти в аккаунт' : 'Войти'}
              </Link>
            </div>
          </div>
          {isStudio && (
            <picture className="guest-section__image">
              <source media="(max-width: 720px)" srcSet={studioCoverMobile} />
              <img src={studioCover} alt="" />
            </picture>
          )}
        </div>
      </section>
      {isStudio && (
        <ul className="container guest-section__benefits">
          {studio.benefits.map(([icon, title, description]) => (
            <li key={title}>
              <Icon name={icon} size={28} />
              <h2>{title}</h2>
              <p>{description}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
