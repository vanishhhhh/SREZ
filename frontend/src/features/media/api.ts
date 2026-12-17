import { session } from '../../lib/client';
import { ApiError } from '../../lib/http';

export interface UploadTarget {
  purpose:
    | 'user_avatar'
    | 'brand_logo'
    | 'brand_banner'
    | 'product_image'
    | 'brand_campaign_video'
    | 'brand_editorial_image'
    | 'drop_cover';
  drop_id?: number;
  version?: number;
  brand_id?: number;
  product_id?: number;
  color_id?: number;
  image_id?: number;
  position?: number;
}
export interface MediaUpload {
  id: number;
  media_id: number;
  image_id?: number;
  state: string;
  asset: { id: number; state: string };
}
export function validateFile(file: File, purpose?: UploadTarget['purpose']) {
  if (purpose === 'brand_campaign_video') {
    if (file.type !== 'video/webm' || file.size < 1 || file.size > 5 * 1024 * 1024)
      throw new Error('Выберите WebM без звука до 5 МБ.');
    return;
  }
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type))
    throw new Error('Выберите JPEG, PNG или WebP.');
  if (file.size < 1 || file.size > 5 * 1024 * 1024)
    throw new Error('Размер фотографии должен быть от 1 байта до 5 МБ.');
}
export function uploadError(error: unknown, purpose: UploadTarget['purpose']): string {
  if (!(error instanceof ApiError))
    return error instanceof Error ? error.message : 'Загрузка прервана.';
  const fields = {
    brand_campaign_video: 'видео кампании',
    drop_cover: 'обложку дропа',
    user_avatar: 'аватар',
    brand_logo: 'логотип',
    brand_banner: 'баннер',
    product_image: 'фотографию товара',
    brand_editorial_image: 'изображение для витрины',
  };
  const context = `Не удалось загрузить ${fields[purpose]}.`;
  if (purpose === 'brand_campaign_video' && error.status === 400)
    return context + ' Нужен WebM с одной дорожкой VP9 Profile 0 без звука.';
  if (error.status === 403 || error.status === 404) return context + ' Проверьте права доступа.';
  if (error.status === 0 || error.status >= 500)
    return context + ' Сервер недоступен. Попробуйте ещё раз.';
  if (error.status === 400 && error.code === 'invalid resource data')
    return context + ' Проверьте файл и повторите загрузку.';
  return context + ' ' + error.message;
}
export async function beginUpload(file: File, target: UploadTarget, signal?: AbortSignal) {
  validateFile(file, target.purpose);
  const result = await session.request<{ upload: MediaUpload; content_url: string }>(
    '/media/uploads',
    {
      method: 'POST',
      auth: true,
      signal,
      body: { ...target, content_type: file.type, size_bytes: file.size },
    },
  );
  if (
    !result ||
    !Number.isSafeInteger(result.upload?.id) ||
    result.upload.id <= 0 ||
    result.content_url !== `/media/uploads/${result.upload.id}/content`
  )
    throw new ApiError(502, 'invalid response');
  return result.content_url;
}
export async function putUpload(path: string, file: File, signal?: AbortSignal) {
  if (!/^\/media\/uploads\/[1-9]\d*\/content$/.test(path))
    throw new ApiError(502, 'invalid response');
  const result = await session.request<MediaUpload>(path, {
    method: 'PUT',
    auth: true,
    signal,
    body: file,
  });
  if (
    !result ||
    result.state !== 'complete' ||
    result.asset?.state !== 'ready' ||
    !Number.isSafeInteger(result.media_id)
  )
    throw new ApiError(502, 'invalid response');
  return result;
}
export const privateImage = (path: string, signal: AbortSignal) =>
  session.request<Blob>(path, { auth: true, signal, responseType: 'blob' });
export const deleteAvatar = () =>
  session.request<void>('/profile/avatar', { method: 'DELETE', auth: true });
export const deleteBrandImage = (brand: number, purpose: 'brand_logo' | 'brand_banner') =>
  session.request<void>(`/brands/${brand}/media/${purpose}`, { method: 'DELETE', auth: true });
