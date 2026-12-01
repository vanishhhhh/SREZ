import { createContext } from 'react';
import type { BrandPageCrop } from '../../lib/brand-page';

export type CropTarget = { blockID: string; index?: number; device: 'desktop' | 'mobile' };
export type CropSession = {
  target: CropTarget;
  point: BrandPageCrop;
  update: (point: BrandPageCrop) => void;
};
export const StudioCropContext = createContext<((target: CropTarget) => void) | null>(null);

export function positionAfterDrag(
  start: BrandPageCrop,
  delta: BrandPageCrop,
  frame: { width: number; height: number },
  source: { width: number; height: number },
): BrandPageCrop {
  const scale = Math.max(frame.width / source.width, frame.height / source.height);
  function axis(value: number, movement: number, excess: number) {
    if (excess < 0.5) return value;
    return Math.round(Math.max(0, Math.min(1, value - movement / excess)) * 1000) / 1000;
  }
  return {
    x: axis(start.x, delta.x, source.width * scale - frame.width),
    y: axis(start.y, delta.y, source.height * scale - frame.height),
  };
}
