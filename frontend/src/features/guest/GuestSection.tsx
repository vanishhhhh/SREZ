import { Link, useLocation } from 'react-router-dom';
import { Icon } from '../../components/ui';
import { validReturnPath } from '../../lib/format';
import studioCover from '../storefront/editorial/fashion-cover.webp';
import studioCoverMobile from '../storefront/editorial/fashion-cover-mobile.webp';
import './guest-section.css';

const sections = {
  wishlists: {
    title: 'Вишлисты',
    description: 'Собирайте вещи в отдельные списки и делитесь ими по ссылке.',
    register: 'Создать аккаунт',
    login: 'Войти',
    benefits: [
      ['heart', 'Сохраняйте вещи', 'Добавляйте товары в список прямо из каталога.'],
      ['bookmark', 'Создавайте подборки', 'Разделяйте находки по поводам или планам на покупки.'],
      [
        'copy',
        'Делитесь ссылкой',
        'Открывайте доступ к выбранному списку и закрывайте его в любой момент.',
      ],
    ],
  },
  orders: {
    title: 'История заказов',
    description: 'Войдите, чтобы посмотреть свои заказы и проверить, когда истекает резерв.',
    register: 'Создать аккаунт',
    login: 'Войти',
    benefits: [
      ['bag', 'Ваши заказы', 'Открывайте текущие и завершённые заказы.'],
      ['check', 'Статус резерва', 'Проверяйте срок действия и отменяйте активный резерв.'],
      ['bookmark', 'Состав заказа', 'Смотрите стоимость, количество, размеры и цвета вещей.'],
    ],
  },
  studio: {
    title: 'Твой бренд. Твоя студия.',
    description:
      'Создавай и развивай свой бренд на SREZ. Управляй каталогом, оформляй карточки товаров и представляй свои коллекции покупателям.',
    register: 'Начать работу со SREZ',
    login: 'Войти в аккаунт',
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
  },
};

export function GuestSection({ section }: { section: keyof typeof sections }) {
  const { pathname, search, hash } = useLocation();
  const state = { from: validReturnPath(pathname + search + hash) };
  const content = sections[section];
  return (
    <div className={`guest-section guest-section--${section}`}>
      <section className="guest-section__hero" aria-labelledby="guest-section-title">
        <div className="container guest-section__inner">
          <div className="guest-section__copy">
            {section === 'studio' && <p className="guest-section__label">Студия бренда</p>}
            <h1 id="guest-section-title">{content.title}</h1>
            <p className="guest-section__description">{content.description}</p>
            <div className="guest-section__actions">
              <Link className="button button--solid" to="/register" state={state}>
                {content.register}
              </Link>
              <Link className="text-link" to="/login" state={state}>
                {content.login}
              </Link>
            </div>
          </div>
          {section === 'studio' && (
            <picture className="guest-section__image">
              <source media="(max-width: 720px)" srcSet={studioCoverMobile} />
              <img src={studioCover} alt="" />
            </picture>
          )}
        </div>
      </section>
      <ul className="container guest-section__benefits">
        {content.benefits.map(([icon, title, description]) => (
          <li key={title}>
            <Icon name={icon} size={28} />
            <h2>{title}</h2>
            <p>{description}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
