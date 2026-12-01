import { session } from '../../lib/client';
import type { BrandPageConfig } from '../../lib/brand-page';

type Draft = { owner: number; brand: number; revision: number; config: BrandPageConfig };
let recovery: Draft | undefined;
let cleanup: (() => void) | undefined;

export function discardStudioSessionDraft() {
  cleanup?.();
  cleanup = undefined;
  recovery = undefined;
}

export function retainStudioSessionDraft(draft: Draft) {
  discardStudioSessionDraft();
  recovery = draft;
  // Private form data stays in this tab's memory and is scoped to the same owner.
  const timer = setTimeout(discardStudioSessionDraft, 15 * 60 * 1000);
  const unsubscribe = session.subscribe(() => {
    const auth = session.snapshot();
    if (
      (auth.status === 'authenticated' && auth.user?.id !== draft.owner) ||
      (auth.status === 'anonymous' && auth.errorStatus !== 401)
    ) {
      discardStudioSessionDraft();
    }
  });
  cleanup = () => {
    clearTimeout(timer);
    unsubscribe();
  };
}

export function readStudioSessionDraft(owner: number, brand: number) {
  return recovery?.owner === owner && recovery.brand === brand ? recovery : undefined;
}
