import { Media } from '../../components/ui';
import type { Brand } from '../../lib/types';

export function BrandCover({ brand }: { brand: Brand }) {
  const campaign = brand.page?.blocks.find(
    (block) => block.type === 'hero' && block.content.source === 'campaign',
  )?.campaign;
  const media = campaign?.desktop_media_id || campaign?.mobile_media_id;
  const cover = brand.banner_url || (media ? '/media/assets/' + media + '/content' : '');
  const src = cover || brand.logo_url;
  return (
    <>
      <span className="brand-tile__initial" aria-hidden="true">
        <span>{brand.name}</span>
      </span>
      {src && (
        <Media
          src={src}
          alt=""
          className={cover ? 'brand-tile__cover' : 'brand-tile__cover brand-tile__cover--logo'}
        />
      )}
    </>
  );
}
