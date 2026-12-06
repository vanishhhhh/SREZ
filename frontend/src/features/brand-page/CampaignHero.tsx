import { resolveLogoFrame } from '../../lib/brand-visual-composition';
import type { BrandLogoIdentity } from '../../lib/brand-visual-composition';
import type { CSSProperties } from 'react';
import type { BrandPageBlock } from '../../lib/brand-page';
import type { BrandPageCampaign } from '../../lib/brand-visual-identity';
import type { Brand } from '../../lib/types';
import { BrandLogoArtwork } from '../../components/BrandLogoArtwork';
import type { compositionAttributes } from './Composition';
import { HeroMedia } from './ResponsiveMedia';
import './campaign-hero.css';

const asset = (id?: number) => (id ? `/media/assets/${id}/content` : '');

export function CampaignHero({
  brand,
  block,
  campaign,
  identity,
  preview,
  attributes,
}: {
  brand: Brand;
  block: BrandPageBlock;
  campaign: BrandPageCampaign;
  identity?: BrandLogoIdentity;
  preview?: 'desktop' | 'mobile';
  attributes: ReturnType<typeof compositionAttributes>;
}) {
  const desktop = asset(campaign.desktop_media_id);
  const mobile = asset(campaign.mobile_media_id);
  const selected = preview === 'mobile' && mobile ? mobile : desktop;
  const split = block.layout === 'split-left' || block.layout === 'split-right';
  const style = {
    '--campaign-x': (campaign.desktop_crop?.x ?? 0.5) * 100 + '%',
    '--campaign-y': (campaign.desktop_crop?.y ?? 0.5) * 100 + '%',
    '--campaign-mobile-x': (campaign.mobile_crop?.x ?? campaign.desktop_crop?.x ?? 0.5) * 100 + '%',
    '--campaign-mobile-y': (campaign.mobile_crop?.y ?? campaign.desktop_crop?.y ?? 0.5) * 100 + '%',
    '--campaign-overlay': (campaign.overlay ?? 0) / 100,
  } as CSSProperties;

  return (
    <section
      {...attributes}
      className={`brand-hero campaign-hero campaign-hero--${block.layout}`}
      data-size={block.content.size || undefined}
      data-horizontal={campaign.horizontal || 'center'}
      data-vertical={campaign.vertical || 'center'}
      style={style}
    >
      {selected && (
        <div className="campaign-hero__photo" data-studio-photo={preview ? 'hero' : undefined}>
          <HeroMedia
            key={selected}
            src={selected}
            mobileSrc={mobile || undefined}
            alt=""
            className="campaign-hero__media"
            authenticated={!!preview}
            split={split}
            tallCover={!split && block.content.size === 'viewport'}
          />
        </div>
      )}
      <div className="campaign-hero__copy">
        <h1
          className={campaign.heading === 'hidden' ? 'sr-only' : undefined}
          data-logo-align={
            campaign.heading === 'logo'
              ? resolveLogoFrame(identity, campaign.logo)?.align
              : undefined
          }
        >
          {campaign.heading === 'logo' ? (
            <BrandLogoArtwork
              key={brand.logo_url}
              brand={brand}
              authenticated={!!preview}
              settings={campaign.logo}
              identity={identity}
              surface="hero"
            />
          ) : campaign.heading === 'custom' ? (
            campaign.title || brand.name
          ) : (
            brand.name
          )}
        </h1>
        {preview && !selected && block.layout !== 'typographic' && (
          <p>Выберите независимую фотографию обложки.</p>
        )}
      </div>
    </section>
  );
}
