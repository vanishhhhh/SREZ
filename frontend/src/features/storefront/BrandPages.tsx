import { DropFeed } from './PublicDrops';
import { useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { api } from '../../lib/api';
import { useLoad } from '../../lib/hooks';
import { Button, LoadError } from '../../components/ui';
import { BrandSkeletons, Missing } from './shared';
import { BrandPageRenderer, useBrandPageProducts } from '../brand-page/BrandPageRenderer';
import { defaultBrandPage } from '../../lib/brand-page';
import type { Brand } from '../../lib/types';
import { QRModal } from '../qr/QRModal';
import { useBrandHeader } from './BrandHeader';

export { BrandsPage } from './Following';
import { StoreFollow } from './Following';

export function BrandPage() {
  const { slug = '' } = useParams();
  const brand = useLoad((signal) => api.brand(slug, signal), [slug]);
  if (brand.loading)
    return (
      <div className="container page">
        <BrandSkeletons />
      </div>
    );
  if (brand.errorStatus === 404) return <Missing brand />;
  if (brand.error || !brand.data)
    return (
      <div className="container page">
        <LoadError message={brand.error || 'Бренд недоступен.'} retry={brand.reload} />
      </div>
    );
  return <BrandContent key={brand.data.id} brand={brand.data} />;
}
function BrandContent({ brand }: { brand: Brand }) {
  useBrandHeader(brand);
  const [showQR, setShowQR] = useState(false);
  const [params, setParams] = useSearchParams();
  const products = useBrandPageProducts(brand.id, params.get('page') || '1');
  const actions = (
    <div className="storefront-actions-bar">
      <div className="container storefront-actions">
        <StoreFollow id={brand.id} />
        <Button
          variant="outline"
          aria-haspopup="dialog"
          onClick={(event) => {
            event.currentTarget.focus();
            setShowQR(true);
          }}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 18 18"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M1 1h5v5H1zM12 1h5v5h-5zM1 12h5v5H1zM9 0v7M0 9h7m2 0h4v4H9v5m7-9h2m-2 2v3m-4 2h6" />
          </svg>
          QR-код бренда
        </Button>
      </div>
    </div>
  );
  return (
    <>
      {showQR && <QRModal brand={brand} onClose={() => setShowQR(false)} />}
      <BrandPageRenderer
        actions={actions}
        brand={brand}
        config={brand.page ?? defaultBrandPage()}
        products={products}
        onPage={(page) => {
          setParams({ page: String(page) });
          document.getElementById('brand-products')?.scrollIntoView({ block: 'start' });
        }}
      />
      <DropFeed brand={brand.id} />
    </>
  );
}
