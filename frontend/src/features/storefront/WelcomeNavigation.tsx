import type { MouseEvent } from 'react';
import type { WelcomeScene } from './useWelcomeScenes';

export function WelcomeNavigation({
  active,
  selectScene,
  scenes,
}: {
  active: string;
  selectScene: (event: MouseEvent<HTMLAnchorElement>, id: string) => void;
  scenes: readonly WelcomeScene[];
}) {
  return (
    <nav className="welcome-nav" aria-label="Сцены знакомства с SREZ">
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
    </nav>
  );
}
