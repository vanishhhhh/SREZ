import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';

export const welcomeScenes = [
  { id: 'welcome-intro', label: 'Начало' },
  { id: 'welcome-character', label: 'Характер' },
  { id: 'welcome-brands', label: 'Бренды' },
  { id: 'welcome-things', label: 'Вещи' },
] as const;
export const guestScenes = [
  { id: 'welcome-intro', label: 'Знакомство' },
  { id: 'welcome-discover', label: 'Возможности' },
] as const;
export interface WelcomeScene {
  id: string;
  label: string;
}

export function useWelcomeScenes(scenes: readonly WelcomeScene[] = welcomeScenes) {
  const root = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(scenes[0].id);
  const location = useLocation();
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  const showScene = useCallback((id: string, focus: boolean, smooth: boolean) => {
    const section = root.current?.querySelector<HTMLElement>('#' + id);
    if (!section) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    section.scrollIntoView({ behavior: smooth && !reduced ? 'smooth' : 'instant', block: 'start' });
    if (focus) section.focus({ preventScroll: true });
    setActive(id);
  }, []);
  useEffect(() => {
    // Preserve welcome fragments when the session switches between experiences,
    // without rewriting the URL or adding an automatic history entry.
    const alternate =
      location.hash === '#welcome-discover'
        ? 'welcome-character'
        : ['#welcome-character', '#welcome-brands', '#welcome-things'].includes(location.hash)
          ? 'welcome-discover'
          : undefined;
    const scene =
      scenes.find(({ id }) => location.hash === '#' + id) ||
      scenes.find(({ id }) => id === alternate);
    if (!scene) return;
    // Wait for the shared route scroll/focus reset, including links and history restoration.
    const frame = requestAnimationFrame(() =>
      showScene(scene.id, navigationType === 'PUSH', navigationType !== 'POP'),
    );
    return () => cancelAnimationFrame(frame);
  }, [location.hash, location.key, navigationType, scenes, showScene]);
  useEffect(() => {
    if (!root.current || typeof IntersectionObserver === 'undefined') return;
    const sections = [...root.current.querySelectorAll<HTMLElement>('[data-welcome-scene]')];
    const visible = new Set<Element>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) visible.add(entry.target);
          else visible.delete(entry.target);
        }
        const current = sections.find((section) => visible.has(section));
        if (current) setActive(current.id);
      },
      { rootMargin: '-25% 0px -55% 0px', threshold: 0 },
    );
    sections.forEach((section) => observer.observe(section));
    return () => observer.disconnect();
  }, [scenes]);
  function selectScene(event: MouseEvent<HTMLAnchorElement>, id: string) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    if (location.hash === '#' + id) showScene(id, true, true);
    else
      void navigate(
        { pathname: location.pathname, search: location.search, hash: '#' + id },
        { preventScrollReset: true },
      );
  }
  return { root, active, selectScene };
}
