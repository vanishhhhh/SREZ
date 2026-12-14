import { session } from './client';
import { ApiError } from './http';

type Operation = { key: string; result_id?: number };

export async function promoOperation(
  path: string,
  method: 'GET' | 'POST' | 'DELETE' = 'GET',
  key?: string,
  resultID?: number,
): Promise<Operation> {
  const result = await session.request<Operation>(path, {
    auth: true,
    method,
    headers: key
      ? { 'Idempotency-Key': key, ...(resultID ? { 'X-Operation-Result': String(resultID) } : {}) }
      : undefined,
  });
  if (
    !result ||
    typeof result.key !== 'string' ||
    (result.result_id !== undefined &&
      (!Number.isSafeInteger(result.result_id) || result.result_id < 1))
  )
    throw new ApiError(502, 'invalid response');
  return result;
}
