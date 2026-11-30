import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';

export const welcomeScenes = [
  { id: 'welcome-intro', label: 'Начало' },
  { id: 'welcome-brands', label: 'Бренды' },
  { id: 'welcome-things', label: 'Вещи' },
] as const;
export const guestScenes = [
  { id: 'welcome-intro', label: 'Что такое SREZ' },
  { id: 'welcome-discover', label: 'Возможности' },
] as const;
export interface WelcomeScene {
  id: string;
  label: string;
}

function sceneForHash(scenes: readonly WelcomeScene[], hash: string) {
  const id = hash.slice(1);
  const exact = scenes.find((scene) => scene.id === id);
  if (exact) return exact;

  // Preserve saved links and fragments from the other session state.
  const alternate =
    id === 'welcome-discover' || id === 'welcome-character' ? 'welcome-brands' : undefined;
  if (scenes === welcomeScenes) return scenes.find((scene) => scene.id === alternate);
  if (['welcome-character', 'welcome-brands', 'welcome-things'].includes(id)) return guestScenes[1];
}

export function useWelcomeScenes(scenes: readonly WelcomeScene[]) {
  const root = useRef<HTMLDivElement>(null);
  const previousLocation = useRef<{ key: string; hash: string }>(null);
  const scenePosition = useRef<{ section: HTMLElement; scrollY: number }>(null);
  const [active, setActive] = useState(scenes[0].id);
  const { hash, key, pathname, search } = useLocation();
  const navigate = useNavigate();
  const navigationType = useNavigationType();

  const showScene = useCallback((id: string, focus: boolean, smooth: boolean) => {
    const section = root.current?.querySelector<HTMLElement>('#' + id);
    if (!section) return;
    const animate = smooth && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (focus) section.focus({ preventScroll: true });
    section.scrollIntoView({ behavior: animate ? 'smooth' : 'instant', block: 'start' });
    scenePosition.current = animate ? null : { section, scrollY: window.scrollY };
  }, []);

  useEffect(() => {
    const previous = previousLocation.current;
    previousLocation.current = { key, hash };
    const historyTraversal = navigationType === 'POP' && !!previous && previous.key !== key;
    const scene =
      sceneForHash(scenes, hash) ||
      (!hash && historyTraversal && sceneForHash(scenes, previous.hash) ? scenes[0] : undefined);
    if (!scene) return;

    // Run after the shared route effects and browser history restoration.
    const frame = requestAnimationFrame(() =>
      showScene(scene.id, navigationType === 'PUSH' || historyTraversal, navigationType === 'PUSH'),
    );
    return () => cancelAnimationFrame(frame);
  }, [hash, key, navigationType, scenes, showScene]);

  useEffect(() => {
    const container = root.current;
    const nav = container?.querySelector('.welcome-nav');
    if (!container || !nav) return;

    const sections = [...container.querySelectorAll<HTMLElement>('[data-welcome-scene]')];
    let frame = 0;
    const updateActive = () => {
      frame = 0;
      // Use a reading line under the sticky navigation, even for short scenes.
      const readingLine = nav.getBoundingClientRect().bottom + 24;
      let current = scenes[0].id;
      for (const section of sections) {
        if (section.getBoundingClientRect().top > readingLine) break;
        current = section.id;
      }
      setActive(current);
    };
    function scheduleUpdate() {
      if (!frame) frame = requestAnimationFrame(updateActive);
    }
    function onScroll() {
      if (scenePosition.current?.scrollY !== window.scrollY) scenePosition.current = null;
      scheduleUpdate();
    }
    const resize = new ResizeObserver(() => {
      const position = scenePosition.current;
      // Loading content above a restored fragment can shift it before the browser anchors it.
      if (
        position?.scrollY === window.scrollY &&
        Math.abs(
          position.section.getBoundingClientRect().top - nav.getBoundingClientRect().bottom,
        ) > 2
      ) {
        position.section.scrollIntoView({ behavior: 'instant', block: 'start' });
        position.scrollY = window.scrollY;
      }
      scheduleUpdate();
    });
    sections.forEach((section) => resize.observe(section));
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', scheduleUpdate);
    scheduleUpdate();

    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', scheduleUpdate);
      resize.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [scenes]);

  function selectScene(event: MouseEvent<HTMLAnchorElement>, id: string) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    if (hash === '#' + id) showScene(id, true, true);
    else void navigate({ pathname, search, hash: '#' + id }, { preventScrollReset: true });
  }

  return { root, active, selectScene };
}
