// Standalone loopback demo. No proxy, real credentials, database or write handlers.
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { readFile } from 'node:fs/promises';

const photos = ['fashion-cover', 'guest-cover', 'home-landscape', 'guest-catalog', 'guest-brands'];
const date = '2026-11-24T00:00:00Z';
const server = await createServer({
  configFile: false,
  mode: 'section',
  server: { host: '127.0.0.1', port: 5196, strictPort: true },
  plugins: [
    react(),
    {
      name: 'local-studio-example',
      configureServer(vite) {
        vite.middlewares.use(async (req, res, next) => {
          const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1');
          if (!/^\/(api|media)\//.test(pathname)) return next();
          res.setHeader('Cache-Control', 'no-store');
          const media = pathname.match(/^\/(?:api\/)?media\/assets\/(\d+)\/content$/);
          const photo = media && photos[Number(media[1]) - 1];
          if (photo && req.method === 'GET') {
            res.setHeader('Content-Type', 'image/webp');
            res.end(
              await readFile(
                new URL('../src/features/storefront/editorial/' + photo + '.webp', import.meta.url),
              ),
            );
            return;
          }
          const { defaultBrandPage } = await vite.ssrLoadModule('/src/lib/brand-page.ts');
          const page = defaultBrandPage();
          page.schema_version = 5;
          page.blocks = page.blocks.filter((b) => b.type === 'products');
          const brand = {
            id: 1,
            name: 'ПОЛЮС',
            slug: 'polus',
            description: 'Уличная одежда',
            logo_url: '',
            banner_url: '',
            contacts: { email: '', telegram_url: '', website_url: '' },
            appearance: page.appearance,
            page,
            status: 'active',
            created_at: date,
            updated_at: date,
          };
          const products = ['Плащ «Север»', 'Пальто «Берег»', 'Парка «Лес»', 'Куртка «Линия»'].map(
            (name, i) => ({
              id: i + 1,
              name,
              brand_id: 1,
              brand_name: brand.name,
              brand_slug: brand.slug,
              description: 'Свободный крой',
              category: 'outerwear',
              materials: ['Хлопок'],
              price_kopecks: 1890000 + i * 200000,
              status: 'published',
              created_at: date,
              updated_at: date,
              colors: [],
              preview_image_url: '/media/assets/' + (i === 2 ? 5 : i + 1) + '/content',
              is_available: true,
              available_colors: ['Графит'],
              available_sizes: ['S', 'M', 'L'],
            }),
          );
          const limit = Number(searchParams.get('limit')) || 12;
          const currentPage = Number(searchParams.get('page')) || 1;
          const routes = {
            '/api/auth/csrf': { csrf_token: 'local' },
            '/api/auth/refresh': { access_token: 'local', csrf_token: 'local' },
            '/api/profile': {
              id: 1,
              username: 'polus',
              display_name: 'Полюс',
              avatar_url: '',
              email: 'studio@example.invalid',
              email_verified_at: date,
              email_verification_required: true,
            },
            '/api/cart': { items: [], total_kopecks: 0 },
            '/api/favorites': [],
            '/api/me/brand-invitations': [],
            '/api/me/brands': [
              {
                brand,
                role: 'owner',
                grants: [],
                permissions: [
                  'brand.edit',
                  'products.manage',
                  'studio.edit',
                  'studio.publish',
                  'team.manage',
                ],
              },
            ],
            '/api/brands': [brand],
            '/api/brands/1/manage': brand,
            '/api/brands/1/products/manage': [],
            '/api/brands/1/page/manage': {
              draft: page,
              published: page,
              revision: 1,
              published_revision: 1,
              max_write_version: 5,
              media_ids: [1, 2, 3, 4],
            },
            '/api/products': products.slice((currentPage - 1) * limit, currentPage * limit),
          };
          if (pathname === '/api/products') {
            for (const [key, value] of Object.entries({
              'X-Total-Count': products.length,
              'X-Page': currentPage,
              'X-Limit': limit,
              'X-Total-Pages': Math.ceil(products.length / limit),
            }))
              res.setHeader(key, value);
          }
          const data =
            req.method === 'GET' || pathname === '/api/auth/refresh' ? routes[pathname] : undefined;
          res.statusCode = data ? 200 : 404;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(data ?? { error: 'resource not found' }));
        });
      },
    },
  ],
});
await server.listen();
console.log('Локальный прототип — http://127.0.0.1:5196/studio/brands/1?tab=page');
