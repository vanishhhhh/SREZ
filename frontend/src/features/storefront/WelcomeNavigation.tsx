import type { MouseEvent } from 'react';
import { welcomeScenes } from './useWelcomeScenes';
import type { WelcomeScene } from './useWelcomeScenes';

export function WelcomeNavigation({
  active,
  selectScene,
  scenes = welcomeScenes,
  caption = 'ВНЕ ШАБЛОНА',
}: {
  active: string;
  selectScene: (event: MouseEvent<HTMLAnchorElement>, id: string) => void;
  scenes?: readonly WelcomeScene[];
  caption?: string;
}) {
  return (
    <nav className="welcome-nav" aria-label="Сцены знакомства с SREZ">
      <span className="welcome-nav__caption" aria-hidden="true">
        {caption}
      </span>
      <div className="welcome-nav__links">
        {scenes.map((scene, index) => (
          <a
            key={scene.id}
            href={'#' + scene.id}
            aria-current={active === scene.id ? 'location' : undefined}
            onClick={(event) => selectScene(event, scene.id)}
          >
            <span aria-hidden="true">0{index + 1}</span>
            {scene.label}
          </a>
        ))}
      </div>
    </nav>
  );
}
