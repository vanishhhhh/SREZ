import { resolveLogoFrame } from '../../lib/brand-visual-composition';
import type { BrandLogoIdentity } from '../../lib/brand-visual-composition';
import type { CSSProperties } from 'react';
import type { BrandPageBlock } from '../../lib/brand-page';
import type { BrandPageCampaign, HeroTreatment } from '../../lib/brand-visual-identity';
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
  button,
  buttonColors,
  preview,
  attributes,
}: {
  brand: Brand;
  block: BrandPageBlock;
  campaign: BrandPageCampaign;
  identity?: BrandLogoIdentity;
  button?: HeroTreatment['button'];
  buttonColors: CSSProperties;
  preview?: 'desktop' | 'mobile';
  attributes: ReturnType<typeof compositionAttributes>;
}) {
  const desktop = asset(campaign.desktop_media_id);
  const mobile = asset(campaign.mobile_media_id);
  const selected = desktop || (preview === 'mobile' ? mobile : '');
  const split = block.layout === 'split-left' || block.layout === 'split-right';
  const direction = campaign.direction;
  const wide = direction?.desktop;
  const narrow = direction?.mobile;
  const headingText = campaign.heading === 'brand' || campaign.heading === 'custom';
  const position = campaign.horizontal || 'center';
  const vertical = campaign.vertical || 'center';
  const mobilePosition = narrow?.horizontal || position;
  const shadeTitle =
    block.layout === 'full-width' &&
    block.content.size === 'large' &&
    desktop &&
    mobile &&
    headingText &&
    position !== 'center' &&
    narrow?.vertical === 'bottom';
  const vars = (prefix: string, treatment?: HeroTreatment) => {
    const faces = {
      srez: "'Manrope Variable', Manrope, Arial, sans-serif",
      serif: "Georgia, 'Times New Roman', serif",
      sans: "Arial, 'Liberation Sans', sans-serif",
      mono: "'Courier New', 'Liberation Mono', monospace",
    };
    return {
      [prefix + 'font']: treatment?.font && faces[treatment.font],
      [prefix + 'size']:
        treatment?.size &&
        {
          small: 'clamp(24px, 4cqi, 54px)',
          medium: 'clamp(30px, 5cqi, 72px)',
          large: 'clamp(36px, 7cqi, 100px)',
        }[treatment.size],
      [prefix + 'weight']:
        treatment?.weight && { regular: 400, medium: 500, bold: 700 }[treatment.weight],
      [prefix + 'tracking']:
        treatment?.tracking &&
        { tight: '-0.05em', normal: '0em', wide: '0.045em' }[treatment.tracking],
    };
  };
  const effectiveMobile: HeroTreatment = {
    ...wide,
    ...Object.fromEntries(
      Object.entries(narrow || {}).filter(([, value]) => value !== undefined && value !== ''),
    ),
  };
  const desktopButton = wide?.button || button || 'filled';
  const style = {
    ...buttonColors,
    ...vars('--hero-desktop-', wide),
    ...vars('--hero-mobile-', effectiveMobile),
    '--hero-position': position,
    '--hero-vertical': vertical === 'top' ? 'start' : vertical === 'bottom' ? 'end' : 'center',
    '--hero-align': wide?.align || position,
    '--hero-mobile-position': mobilePosition,
    '--hero-mobile-vertical':
      narrow?.vertical === 'top'
        ? 'start'
        : narrow?.vertical === 'bottom'
          ? 'end'
          : narrow?.vertical === 'center'
            ? 'center'
            : undefined,
    '--hero-mobile-align': effectiveMobile.align || mobilePosition,
    '--hero-cta-align': wide?.cta_align || position,
    '--hero-mobile-cta-align': effectiveMobile.cta_align || mobilePosition,
    '--hero-overlay-color': wide?.overlay_color || '#000000',
    '--hero-mobile-overlay-color': effectiveMobile.overlay_color || '#000000',
    '--hero-mobile-overlay': (narrow?.overlay ?? campaign.overlay ?? 0) + '%',
    '--campaign-x': (campaign.desktop_crop?.x ?? 0.5) * 100 + '%',
    '--campaign-y': (campaign.desktop_crop?.y ?? 0.5) * 100 + '%',
    '--campaign-mobile-x': (campaign.mobile_crop?.x ?? campaign.desktop_crop?.x ?? 0.5) * 100 + '%',
    '--campaign-mobile-y': (campaign.mobile_crop?.y ?? campaign.desktop_crop?.y ?? 0.5) * 100 + '%',
    '--campaign-overlay': (campaign.overlay ?? 0) / 100,
    '--hero-overlay': (campaign.overlay ?? 0) + '%',
  } as CSSProperties;

  return (
    <section
      {...attributes}
      className={`brand-hero campaign-hero campaign-hero--${block.layout}`}
      data-hero-direction={direction ? true : undefined}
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
            tallCover={!split && block.content.size === 'viewport'}
          />
        </div>
      )}
      <div className="campaign-hero__copy" data-shade={shadeTitle ? position : undefined}>
        <h1
          className={campaign.heading === 'hidden' ? 'sr-only' : undefined}
          data-hero-readable={direction && headingText ? true : undefined}
          data-hero-desktop-style={
            headingText
              ? Object.entries(wide || {})
                  .filter(([, value]) => value)
                  .map(([key]) => key)
                  .join(' ')
              : undefined
          }
          data-hero-mobile-style={
            headingText
              ? Object.entries(effectiveMobile)
                  .filter(([, value]) => value)
                  .map(([key]) => key)
                  .join(' ')
              : undefined
          }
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
        {direction?.cta?.trim() &&
          (preview ? (
            <span
              className="button campaign-hero__cta"
              data-button={desktopButton}
              data-mobile-button={narrow?.button || desktopButton}
            >
              {direction.cta.trim()}
            </span>
          ) : (
            <a
              href="#brand-products"
              className="button campaign-hero__cta"
              data-button={desktopButton}
              data-mobile-button={narrow?.button || desktopButton}
            >
              {direction.cta.trim()}
            </a>
          ))}
        {preview && !selected && block.layout !== 'typographic' && (
          <p>Выберите независимую фотографию обложки.</p>
        )}
      </div>
    </section>
  );
}
