import { useNavigate } from 'react-router-dom';
import { useClearUnsavedChanges, useConfirmDiscard } from '../components/UnsavedChanges';
import type { useAction } from '../components/ui';
import { session } from '../lib/client';

export function useLogout() {
  const confirmDiscard = useConfirmDiscard();
  const clear = useClearUnsavedChanges();
  const navigate = useNavigate();
  return (run: ReturnType<typeof useAction>['run']) =>
    confirmDiscard(() => {
      void run(async () => {
        await session.logout();
        clear();
        navigate('/');
      });
    });
}
