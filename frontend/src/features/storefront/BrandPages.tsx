import { useParams, useSearchParams } from 'react-router-dom';
import { api } from '../../lib/api';
import { useLoad } from '../../lib/hooks';
import { LoadError } from '../../components/ui';
import { BrandSkeletons, Missing } from './shared';
import { BrandPageRenderer, useBrandPageProducts } from '../brand-page/BrandPageRenderer';
import { defaultBrandPage } from '../../lib/brand-page';
import type { Brand } from '../../lib/types';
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
  const [params, setParams] = useSearchParams();
  const products = useBrandPageProducts(brand.id, params.get('page') || '1');
  return (
    <>
      <StoreFollow id={brand.id} />
      <BrandPageRenderer
        brand={brand}
        config={brand.page ?? defaultBrandPage()}
        products={products}
        onPage={(page) => {
          setParams({ page: String(page) });
          document.getElementById('brand-products')?.scrollIntoView({ block: 'start' });
        }}
      />
    </>
  );
}
