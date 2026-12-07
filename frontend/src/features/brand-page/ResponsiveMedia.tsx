import { useLayoutEffect, useRef, useState } from 'react';
import { Media } from '../../components/ui';

const widths = [480, 960, 1440] as const;
const derivative = (src: string, width: number) => src.split('?', 1)[0] + `?width=${width}`;

type Props = { src: string; alt: string; className?: string; authenticated: boolean };

function useDerivative(mobileSrc?: string, narrowCoverRatio = 0) {
  const root = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<{ width: number; mobile: boolean }>();
  useLayoutEffect(() => {
    const node = root.current;
    const view = node?.ownerDocument.defaultView;
    if (!node || !view) return;
    const canvas = node.closest('.brand-page-content');
    const read = () => {
      if (!node.clientWidth) return;
      const narrow = (canvas?.clientWidth ?? view.innerWidth) <= 550;
      const mobile = narrow && !!mobileSrc;
      const projectedWidth =
        narrow && narrowCoverRatio
          ? Math.max(node.clientWidth, node.clientHeight * (mobile ? 1 : narrowCoverRatio))
          : node.clientWidth;
      const requested = projectedWidth * view.devicePixelRatio;
      const width = widths.find((size) => size >= requested) ?? widths[2];
      setSelection((current) =>
        current?.width === width && current.mobile === mobile ? current : { width, mobile },
      );
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(node);
    if (canvas) observer.observe(canvas);
    view.addEventListener('resize', read);
    return () => {
      observer.disconnect();
      view.removeEventListener('resize', read);
    };
  }, [mobileSrc, narrowCoverRatio]);
  return { root, selection };
}

export function EditorialMedia({ tallCover, ...props }: Props & { tallCover?: boolean }) {
  const { root, selection } = useDerivative(undefined, tallCover ? 1 : 0);
  return (
    <div ref={root} className="editorial-image-source">
      {selection && <Media {...props} src={derivative(props.src, selection.width)} />}
    </div>
  );
}

export function HeroMedia({
  src,
  alt,
  className,
  authenticated,
  mobileSrc,
  tallCover = false,
}: Props & { mobileSrc?: string; tallCover?: boolean }) {
  const { root, selection } = useDerivative(mobileSrc, tallCover ? 1.5 : 0);
  const source = (selection?.mobile && mobileSrc) || src;
  const managed = source.startsWith('/media/assets/');
  const resolved = managed ? selection && derivative(source, selection.width) : source;
  return (
    <div ref={root} className={`storefront-hero-image ${className ?? ''}`}>
      {resolved && (
        <Media
          src={resolved}
          alt={alt}
          className="storefront-hero-image__content"
          eager
          authenticated={authenticated}
        />
      )}
    </div>
  );
}
