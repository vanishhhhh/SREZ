import { useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type {
  BrandLogoIdentity,
  BrandLogoStyle,
  BrandLogoText,
} from '../lib/brand-visual-composition';
import { isIdentityColor, resolveLogoFrame } from '../lib/brand-visual-composition';
import { useImage } from '../features/media/useImage';
import type { Brand } from '../lib/types';
import './brand-logo-artwork.css';

function LogoText({ label, settings }: { label: string; settings?: BrandLogoText }) {
  const box = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    let active = true;
    const fit = () => {
      if (!active || !node.clientWidth || !node.clientHeight) return;
      node.style.removeProperty('font-size');
      const preferred = parseFloat(node.ownerDocument.defaultView!.getComputedStyle(node).fontSize);
      // The box is fixed by the frame. Measure the actual font and wrapping in
      // the owning document, including the sandbox iframe's font metrics.
      let low = 1;
      let high = Math.max(1, Math.floor(preferred));
      while (low < high) {
        const size = Math.ceil((low + high) / 2);
        node.style.fontSize = size + 'px';
        if (node.scrollHeight <= node.clientHeight && node.scrollWidth <= node.clientWidth)
          low = size;
        else high = size - 1;
      }
      node.style.fontSize = low + 'px';
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    const fonts = node.ownerDocument.fonts;
    void fonts.ready.then(fit);
    fonts.addEventListener('loadingdone', fit);
    return () => {
      active = false;
      observer.disconnect();
      fonts.removeEventListener('loadingdone', fit);
    };
  }, [label, settings]);
  return (
    <span
      ref={box}
      className="brand-logo-text"
      data-single-word={(!/\s/u.test(label) && [...label].length <= 16) || undefined}
      data-font={settings?.font}
      data-text-size={settings?.size}
      data-weight={settings?.weight}
      data-tracking={settings?.tracking}
      data-case={settings?.case}
      data-align={settings?.align}
      style={isIdentityColor(settings?.color) ? { color: settings.color } : undefined}
    >
      {label}
    </span>
  );
}

export function BrandLogoArtwork({
  brand,
  authenticated,
  settings,
  identity,
  surface,
}: {
  brand: Brand;
  authenticated: boolean;
  settings?: BrandLogoStyle;
  identity?: BrandLogoIdentity;
  surface: 'header' | 'hero';
}) {
  const textMode = identity?.mode === 'text';
  const image = useImage(textMode ? undefined : brand.logo_url, authenticated, true, true);
  const [failedSource, setFailedSource] = useState<string>();
  const frame = resolveLogoFrame(identity, settings);
  const showImage = !textMode && !!image.src && !image.failed && failedSource !== image.src;
  const label = (textMode && identity.text?.value?.trim()) || brand.name;
  const photo = showImage && (
    <img
      src={image.src}
      alt={brand.name}
      className={surface === 'hero' && !frame && !identity ? 'campaign-hero__logo' : undefined}
      onError={() => setFailedSource(image.src)}
    />
  );
  if (!frame && !identity) return photo || <span>{brand.name}</span>;
  return (
    <span
      className={`brand-logo-artwork brand-logo-artwork--${surface}`}
      data-logo-identity={identity?.mode}
      data-logo-content={showImage ? 'image' : 'text'}
      data-logo-shape={frame?.shape || 'native'}
      data-logo-size={frame?.size || 'medium'}
      data-logo-padding={frame?.padding || 'none'}
      data-logo-border={frame?.border && frame.border !== 'none' ? 'show' : undefined}
      style={
        {
          '--logo-background': isIdentityColor(frame?.background) ? frame.background : undefined,
          '--logo-border': isIdentityColor(frame?.border) ? frame.border : undefined,
        } as CSSProperties
      }
    >
      {photo || <LogoText label={label} settings={textMode ? identity.text : undefined} />}
    </span>
  );
}
