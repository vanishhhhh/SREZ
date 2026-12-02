import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';

export interface WelcomeScene {
  id: string;
  label: string;
}

export const welcomeScenes = [
  { id: 'welcome-intro', label: 'Начало' },
  { id: 'welcome-brands', label: 'Бренды' },
  { id: 'welcome-things', label: 'Вещи' },
] as const;
export const guestScenes = [
  { id: 'welcome-intro', label: 'Что такое SREZ' },
  { id: 'welcome-discover', label: 'Возможности' },
] as const;

function sceneForHash(scenes: readonly WelcomeScene[], hash: string) {
  const id = hash.slice(1);
  if (scenes.some((scene) => scene.id === id)) return id;

  // Preserve saved links and fragments from the other session state.
  if (scenes === welcomeScenes && (id === 'welcome-discover' || id === 'welcome-character'))
    return 'welcome-brands';
  if (
    scenes === guestScenes &&
    ['welcome-character', 'welcome-brands', 'welcome-things'].includes(id)
  )
    return 'welcome-discover';
}

export function useWelcomeScenes(scenes: readonly WelcomeScene[]) {
  const root = useRef<HTMLDivElement>(null);
  const previousLocation = useRef<{ key: string; hash: string }>(null);
  const scenePosition = useRef<{ section: HTMLElement; top: number; scrollY: number }>(null);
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
    scenePosition.current = animate
      ? null
      : { section, top: section.getBoundingClientRect().top, scrollY: window.scrollY };
  }, []);

  useEffect(() => {
    const previous = previousLocation.current;
    previousLocation.current = { key, hash };
    const historyTraversal =
      navigationType === 'POP' && !!previous && (previous.key !== key || previous.hash !== hash);
    const scene =
      sceneForHash(scenes, hash) ||
      (!hash && historyTraversal && sceneForHash(scenes, previous.hash) ? scenes[0].id : undefined);
    if (!scene) return;

    // Run after the shared route effects and browser history restoration.
    const frame = requestAnimationFrame(() =>
      showScene(scene, navigationType === 'PUSH' || historyTraversal, navigationType === 'PUSH'),
    );
    return () => cancelAnimationFrame(frame);
  }, [hash, key, navigationType, scenes, showScene]);

  useEffect(() => {
    const container = root.current;
    if (!container) return;
    const nav = container.querySelector('.welcome-nav');
    if (!nav) return;
    const sections = [...container.querySelectorAll<HTMLElement>('[data-welcome-scene]')];

    let frame = 0;
    const updateActive = () => {
      frame = 0;
      // Track the current scene just below the sticky navigation.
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
      // Hold a restored fragment if loading content shifts it before the visitor scrolls.
      if (
        position?.scrollY === window.scrollY &&
        Math.abs(position.section.getBoundingClientRect().top - position.top) > 2
      ) {
        position.section.scrollIntoView({ behavior: 'instant', block: 'start' });
        position.scrollY = window.scrollY;
        position.top = position.section.getBoundingClientRect().top;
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
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    if (hash === '#' + id) showScene(id, true, true);
    else void navigate({ pathname, search, hash: '#' + id }, { preventScrollReset: true });
  }

  return { root, active, selectScene };
}
