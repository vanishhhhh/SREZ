import { describe, expect, it } from 'vitest';
import { positionAfterDrag } from './StudioCrop';

describe('cover crop on the canvas', () => {
  it('moves photos in the actual overflow dimension only', () => {
    const result = positionAfterDrag(
      { x: 0.5, y: 0.5 },
      { x: 40, y: 30 },
      { width: 400, height: 200 },
      { width: 800, height: 800 },
    );
    expect(result).toEqual({ x: 0.5, y: 0.35 });
  });

  it('bounds the normalized focus point at both ends', () => {
    const result = positionAfterDrag(
      { x: 0.5, y: 0.5 },
      { x: -500, y: 0 },
      { width: 200, height: 400 },
      { width: 800, height: 400 },
    );
    expect(result).toEqual({ x: 1, y: 0.5 });
  });
});
