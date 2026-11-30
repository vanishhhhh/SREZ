import { useState } from 'react';

const cards = [
  {
    id: 'storefront',
    label: 'Витрина',
    title: 'Открытая витрина',
    description: 'Коллекции и бренды доступны без входа.',
  },
  {
    id: 'account',
    label: 'Аккаунт',
    title: 'Личный аккаунт',
    description: 'Сохраняй избранное, собирай вишлисты и следи за заказами.',
  },
] as const;

export function GuestWelcomeCards() {
  const [active, setActive] = useState<(typeof cards)[number]['id']>('storefront');

  return (
    <div className="guest-deck">
      <div className="guest-deck__stage" aria-live="polite" aria-atomic="true">
        {cards.map((card) => (
          <div
            key={card.id}
            id={'welcome-card-' + card.id}
            className={'guest-card guest-card--' + card.id}
            data-active={active === card.id}
            aria-hidden={active !== card.id}
          >
            <div className="guest-card__face">
              <span className="guest-card__wordmark" aria-hidden="true">
                SREZ
              </span>
              <div className="guest-card__copy">
                <h3>{card.title}</h3>
                <p>{card.description}</p>
              </div>
            </div>
          </div>
        ))}
      </div>
      <div className="guest-deck__controls" role="group" aria-labelledby="guest-deck-hint">
        <p id="guest-deck-hint">Выбери карточку</p>
        {cards.map((card) => (
          <button
            key={card.id}
            type="button"
            aria-pressed={active === card.id}
            aria-controls={'welcome-card-' + card.id}
            onClick={() => setActive(card.id)}
          >
            {card.label}
          </button>
        ))}
      </div>
    </div>
  );
}
