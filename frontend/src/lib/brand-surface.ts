export type Surface = 'standard' | 'liquid-glass';

export function validSurface(value: unknown): value is Surface | undefined {
  return value === undefined || value === 'standard' || value === 'liquid-glass';
}

// Legacy Glass only styled these three block targets and the site header.
export function inheritedSurface(
  block: { type: string; campaign?: unknown },
  root?: Surface,
): Surface {
  return !block.campaign && ['hero', 'products', 'contacts'].includes(block.type)
    ? (root ?? 'standard')
    : 'standard';
}
