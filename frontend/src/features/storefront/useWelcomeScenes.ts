import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';

export const welcomeScenes = [
  { id: 'welcome-intro', label: 'Начало' },
  { id: 'welcome-character', label: 'Характер' },
  { id: 'welcome-brands', label: 'Бренды' },
  { id: 'welcome-things', label: 'Вещи' },
] as const;
type SceneID = (typeof welcomeScenes)[number]['id'];

export function useWelcomeScenes() {
  const root = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<SceneID>('welcome-intro');
  const location = useLocation();
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  const showScene = useCallback((id: SceneID, focus: boolean, smooth: boolean) => {
    const section = root.current?.querySelector<HTMLElement>('#' + id);
    if (!section) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    section.scrollIntoView({ behavior: smooth && !reduced ? 'smooth' : 'instant', block: 'start' });
    if (focus) section.focus({ preventScroll: true });
    setActive(id);
  }, []);
  useEffect(() => {
    const scene = welcomeScenes.find(({ id }) => location.hash === '#' + id);
    if (!scene) return;
    // Wait for the shared route scroll/focus reset, including links and history restoration.
    const frame = requestAnimationFrame(() =>
      showScene(scene.id, navigationType === 'PUSH', navigationType !== 'POP'),
    );
    return () => cancelAnimationFrame(frame);
  }, [location.hash, location.key, navigationType, showScene]);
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
        if (current) setActive(current.id as SceneID);
      },
      { rootMargin: '-25% 0px -55% 0px', threshold: 0 },
    );
    sections.forEach((section) => observer.observe(section));
    return () => observer.disconnect();
  }, []);
  function selectScene(event: MouseEvent<HTMLAnchorElement>, id: SceneID) {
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
