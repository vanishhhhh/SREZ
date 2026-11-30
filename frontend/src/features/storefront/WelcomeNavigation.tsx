import type { MouseEvent } from 'react';
import { welcomeScenes } from './useWelcomeScenes';

const sceneLabels: Record<(typeof welcomeScenes)[number], string> = {
  'welcome-intro': 'Начало',
  'welcome-brands': 'Бренды',
  'welcome-things': 'Вещи',
};

export function WelcomeNavigation({
  active,
  selectScene,
}: {
  active: string;
  selectScene: (event: MouseEvent<HTMLAnchorElement>, id: string) => void;
}) {
  return (
    <nav className="welcome-nav" aria-label="Сцены знакомства с SREZ">
      {welcomeScenes.map((id, index) => (
        <a
          key={id}
          href={'#' + id}
          aria-current={active === id ? 'location' : undefined}
          onClick={(event) => selectScene(event, id)}
        >
          <span aria-hidden="true">0{index + 1}</span>
          {sceneLabels[id]}
        </a>
      ))}
    </nav>
  );
}
