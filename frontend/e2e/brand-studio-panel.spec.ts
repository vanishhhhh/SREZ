import { test, expect } from '@playwright/test';
import { account, login, noOverflow, requireMVP, seedCatalog } from './mvp-fixtures';
import { uploadFixture } from './media-fixture';
import { chooseStudioPhoto } from './studio-fixtures';

test.use({ hasTouch: true });
for (const width of [390, 800, 1440])
  test(
    'Studio photo focus, draft and publication ' + width,
    async ({ baseURL, playwright, page, browser }) => {
      requireMVP(baseURL);
      const api = await playwright.request.newContext({ baseURL });
      const guest = await browser.newPage({ baseURL });
      const phone = width === 390;
      try {
        const owner = await account(api, 'panel');
        const { brand, headers } = await seedCatalog(api, owner, 2);
        const endpoint = '/api/brands/' + brand.id + '/page';
        const read = async () => (await api.get(endpoint + '/manage', { headers })).json();
        const initial = await read();
        const upload = async (tone: number) =>
          (
            await uploadFixture(
              api,
              owner.token,
              { purpose: 'brand_editorial_image', brand_id: brand.id },
              tone,
            )
          ).media_id;
        const first = await upload(64),
          second = await upload(140);
        const block = {
          id: 'feature',
          type: 'photo-text',
          layout: 'photo-left',
          content: {
            source: 'editorial',
            title: 'ПОЛЮС',
            text: 'Уличная одежда',
            images: [{ media_id: first, ratio: 'portrait' }],
          },
        };
        const config = {
          ...initial.draft,
          schema_version: 3,
          blocks: [block, ...initial.draft.blocks],
        };
        expect(
          (
            await api.put(endpoint + '/draft', {
              headers,
              data: { revision: initial.revision, config },
            })
          ).status(),
        ).toBe(200);
        expect(
          (
            await api.post(endpoint + '/publish', {
              headers,
              data: { revision: (await read()).revision },
            })
          ).status(),
        ).toBe(200);
        await login(page, owner);
        await page.setViewportSize({ width, height: phone ? 844 : 900 });
        await page.goto('/studio/brands/' + brand.id + '?tab=page');
        const button = (name: string) => page.getByRole('button', { name, exact: true });
        const badge = page.getByText('Опубликовано', { exact: true });
        const cabinet = page.getByRole('link', { name: 'Вернуться в кабинет' });
        await expect(cabinet).toHaveAttribute('href', '/studio/brands/' + brand.id);
        await expect(badge).toBeVisible();
        const writes = page.locator('.studio-workspace__writes button:visible');
        const feature = page.frameLocator('iframe').locator('[data-block-id=feature]');
        await expect(feature).toBeVisible();
        if (phone) await expect(writes).toHaveCount(0);
        await noOverflow(page);
        const top = () => feature.evaluate((e) => e.getBoundingClientRect().top);
        await feature.evaluate((e) =>
          e.ownerDocument.scrollingElement!.scrollTo({ top: 95, behavior: 'instant' }),
        );
        const before = await top();
        const rect = (await feature.boundingBox())!;
        await page.touchscreen.tap(rect.x + 90, rect.y + 180);
        const photo = page.getByRole('button', { name: /^Библиотека фото 1,/ });
        await expect(photo).toBeVisible();
        await photo.click();
        await page.locator(`button[data-media-id="${second}"]`).click();
        await page
          .getByRole('dialog', { name: 'Медиабиблиотека' })
          .getByText('Отмена', { exact: true })
          .click();
        await expect(photo).toBeFocused();
        await expect(photo).toHaveAttribute('data-current-media-id', String(first));
        if (phone) await expect(writes).toHaveCount(0);
        await chooseStudioPhoto(page, photo, second);
        await expect(photo).toBeFocused();
        await expect(button('Настройки')).toHaveAttribute('aria-pressed', 'true');
        if (phone) {
          await expect(writes).toHaveText(['Сохранить'], { useInnerText: true });
          await button('Холст').tap();
        }
        await expect(feature).toHaveAttribute('data-preview-selected', 'true');
        await expect.poll(async () => Math.abs((await top()) - before)).toBeLessThan(3);
        await expect(badge).toHaveCount(0);
        await cabinet.focus();
        await cabinet.press('Enter');
        await expect(page.getByText('Остались несохранённые изменения')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(cabinet).toBeFocused();
        const requests: string[] = [];
        page.on('request', (r) => {
          if (r.url().includes(endpoint + '/') && r.method() !== 'GET') requests.push(r.method());
        });
        async function write(label: string, path: string) {
          const action = button(label);
          if (!phone) {
            await action.click();
            return;
          }
          // Hold the real request until a second tap has landed at the same coordinates.
          let release!: () => void;
          const ready = new Promise<void>((resolve) => {
            release = resolve;
          });
          await page.route(
            '**' + endpoint + path,
            async (route) => {
              await ready;
              await route.continue();
            },
            { times: 1 },
          );
          const pending = page.waitForRequest((r) => r.url().endsWith(endpoint + path));
          const box = (await action.boundingBox())!;
          try {
            await action.tap();
            await pending;
            await expect(badge).toHaveCount(0);
            await expect(page.getByText('Обновляем оформление…')).toBeVisible();
            await expect(
              page.locator('.studio-workspace__writes button:visible:enabled'),
            ).toHaveCount(0);
            await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
          } finally {
            release();
          }
        }
        await write(phone ? 'Сохранить' : 'Сохранить черновик', '/draft');
        await expect(page.getByText('Черновик сохранён. Витрина не изменилась')).toBeVisible();
        await expect(badge).toHaveCount(0);
        expect(requests).toEqual(['PUT']);
        const saved = await read();
        expect(saved.draft.blocks[0].content.images[0].media_id).toBe(second);
        expect(saved.published.blocks[0].content.images[0].media_id).toBe(first);
        await guest.goto('/brands/' + brand.slug);
        const image = guest.locator('[data-brand-block=photo-text] [data-media-src]').first();
        await expect(image).toHaveAttribute('data-media-src', new RegExp('/' + first + '/'));
        if (phone) await expect(writes).toHaveCount(1);
        await write(phone ? 'Опубликовать' : 'Опубликовать оформление', '/publish');
        await expect(page.getByText('Опубликовано', { exact: true })).toBeVisible();
        expect(requests).toEqual(['PUT', 'POST']);
        if (phone) await expect(writes).toHaveCount(0);
        await cabinet.click();
        await expect(page).toHaveURL(new RegExp('/studio/brands/' + brand.id + '$'));
        await guest.reload();
        await expect(image).toHaveAttribute('data-media-src', new RegExp('/' + second + '/'));
      } finally {
        await guest.close();
        await api.dispose();
      }
    },
  );
