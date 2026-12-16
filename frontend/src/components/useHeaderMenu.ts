import { useCallback, useEffect, useRef, useState } from 'react';
export function useHeaderMenu<T extends HTMLElement>() {
  const [menu, setMenu] = useState(false);
  const header = useRef<T>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const navigation = useRef<HTMLElement>(null);
  const closeMenu = useCallback(() => {
    setMenu(false);
    menuButton.current?.focus();
  }, []);
  useEffect(() => {
    const scope = header.current;
    if (!menu || !scope) return;
    const doc = scope.ownerDocument;
    let pointerStartedInside = false;

    const handlePointerDown = (event: PointerEvent) => {
      pointerStartedInside = event.composedPath().includes(scope);
      if (!pointerStartedInside) setMenu(false);
    };
    const handleFocusIn = (event: FocusEvent) => {
      // A tap can move focus outside before click. Keep its link available for activation.
      if (!pointerStartedInside && !event.composedPath().includes(scope)) setMenu(false);
    };
    function finishPointerActivation() {
      pointerStartedInside = false;
    }
    function handleKeyDown(event: KeyboardEvent) {
      pointerStartedInside = false;
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      closeMenu();
    }

    doc.addEventListener('pointerdown', handlePointerDown, true);
    doc.addEventListener('focusin', handleFocusIn);
    doc.addEventListener('click', finishPointerActivation);
    doc.addEventListener('keydown', handleKeyDown);
    navigation.current?.querySelector('a')?.focus({ preventScroll: true });
    return () => {
      doc.removeEventListener('pointerdown', handlePointerDown, true);
      doc.removeEventListener('focusin', handleFocusIn);
      doc.removeEventListener('click', finishPointerActivation);
      doc.removeEventListener('keydown', handleKeyDown);
    };
  }, [menu, closeMenu]);
  return { menu, setMenu, header, menuButton, navigation, closeMenu };
}
