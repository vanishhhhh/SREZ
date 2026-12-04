import { useEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

export interface WelcomeScene {
  id: string;
  label: string;
}

function sceneForHash(hash: string, signedIn: boolean) {
  if (hash === '#latest') return 'welcome-things';
  if (hash === '#welcome-character' || (signedIn && hash === '#welcome-discover'))
    return signedIn ? 'welcome-brands' : 'welcome-discover';
  if (['#welcome-intro', '#welcome-discover', '#welcome-things', '#welcome-brands'].includes(hash))
    return hash.slice(1);
}

export function useWelcomeScenes(signedIn: boolean) {
  const root = useRef<HTMLDivElement>(null);
  const previous = useRef<{ key: string; hash: string; search: string }>(null);
  const position = useRef<{ section: HTMLElement; top: number; scrollY: number }>(null);
  const { key, hash, search } = useLocation();
  const navigation = useNavigationType();

  useEffect(() => {
    const before = previous.current;
    previous.current = { key, hash, search };
    if (before && before.hash === hash && before.search !== search) return;

    const traversing =
      navigation === 'POP' && !!before && (before.key !== key || before.hash !== hash);
    const id =
      sceneForHash(hash, signedIn) ||
      (!hash && traversing && sceneForHash(before.hash, signedIn) ? 'welcome-intro' : undefined);
    if (!id) return;

    // Run after route focus and native history restoration.
    const frame = requestAnimationFrame(() => {
      const section = root.current?.querySelector<HTMLElement>('#' + id);
      if (!section) return;
      if (navigation === 'PUSH' || traversing) section.focus({ preventScroll: true });
      section.scrollIntoView({ behavior: 'instant', block: 'start' });
      position.current = { section, top: section.getBoundingClientRect().top, scrollY };
    });
    return () => cancelAnimationFrame(frame);
  }, [hash, key, navigation, search, signedIn]);

  useEffect(() => {
    const page = root.current;
    if (!page) return;
    const resize = new ResizeObserver(() => {
      const saved = position.current;
      // Keep a restored anchor aligned if earlier sections grow on load.
      if (
        saved?.scrollY === scrollY &&
        Math.abs(saved.section.getBoundingClientRect().top - saved.top) > 2
      ) {
        saved.section.scrollIntoView({ behavior: 'instant', block: 'start' });
        position.current = {
          section: saved.section,
          top: saved.section.getBoundingClientRect().top,
          scrollY,
        };
      }
    });
    const onScroll = () => {
      if (position.current?.scrollY !== scrollY) position.current = null;
    };
    resize.observe(page);
    page.querySelectorAll('[data-welcome-scene]').forEach((section) => resize.observe(section));
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      resize.disconnect();
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  useEffect(() => {
    const sections = root.current?.querySelectorAll('[data-home-reveal]');
    if (!sections || typeof IntersectionObserver === 'undefined') return;
    const reveal = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add('home-revealed');
          reveal.unobserve(entry.target);
        }
      },
      { threshold: 0.04 },
    );
    sections.forEach((section) => reveal.observe(section));
    return () => reveal.disconnect();
  }, []);

  return root;
}
