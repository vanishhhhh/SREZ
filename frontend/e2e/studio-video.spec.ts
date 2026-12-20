import { expect, test } from '@playwright/test';
import { account, login, requireMVP, seedCatalog } from './mvp-fixtures';
import { uploadFixture } from './media-fixture';
import { addStudioBlock, chooseStudioPhoto } from './studio-fixtures';

test.use({ hasTouch: true });
test('campaign video stays private until publish and loads only on play', async ({
  page,
  playwright,
  baseURL,
  browser,
}) => {
  requireMVP(baseURL);
  const api = await playwright.request.newContext({ baseURL });
  const guest = await browser.newPage({ baseURL, hasTouch: true });
  try {
    const owner = await account(api, 'video');
    const { brand, headers } = await seedCatalog(api, owner, 1);
    const cover = async (tone: number) =>
      (
        await uploadFixture(
          api,
          owner.token,
          { purpose: 'brand_editorial_image', brand_id: brand.id },
          tone,
        )
      ).media_id;
    const a = await cover(37),
      b = await cover(82);
    const path = '/api/brands/' + brand.id + '/page';
    const read = async () => (await api.get(path + '/manage', { headers })).json();
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const save = async () => {
      const done = page.waitForResponse(
        (r) => r.url().endsWith(path + '/draft') && r.request().method() === 'PUT',
      );
      await button(page.viewportSize()?.width === 390 ? 'Сохранить' : 'Сохранить черновик').click();
      const response = await done;
      expect(response.status()).toBe(200);
      const state = await response.json();
      return state.draft.blocks.find((block: { type: string }) => block.type === 'campaign-video')
        ?.video;
    };
    const publish = async () => {
      const done = page.waitForResponse((r) => r.url().endsWith(path + '/publish'));
      await button(
        page.viewportSize()?.width === 390 ? 'Опубликовать' : 'Опубликовать оформление',
      ).click();
      expect((await done).status()).toBe(200);
    };
    const upload = async () => {
      await page
        .getByLabel(/^(Выбрать|Заменить) видео$/)
        .setInputFiles('local-tests/campaign.webm');
      await button('Загрузить видео').click();
      await expect(button('Загрузить видео')).toHaveCount(0);
      await expect(button('Убрать видео')).toBeVisible();
    };
    const picker = page.getByRole('button', { name: /^(Выбрать|Заменить) обложку$/ });
    await login(page, owner);
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.goto('/studio/brands/' + brand.id + '?tab=page');
    await page.getByRole('button', { name: 'Начать с пустой', exact: true }).click();
    await addStudioBlock(page, 'campaign-video');
    await chooseStudioPhoto(page, picker, a);
    expect(await save()).toEqual({ cover: a });
    await expect(button('Опубликовать оформление')).toBeDisabled();
    await page.reload();
    await page
      .locator('[data-editor-block=campaign-video]')
      .getByRole('button', { name: /Настроить/ })
      .click();
    await expect(picker).toHaveAttribute('data-current-media-id', String(a));
    await upload();
    const first = await save();
    expect(first.cover).toBe(a);
    const url = (id: number) => '/media/assets/' + id + '/content';
    const status = async (id: number) => (await guest.request.get(url(id))).status();
    expect(await status(first.clip)).toBe(404);
    expect(await status(a)).toBe(404);
    const storefront = '/brands/' + brand.slug;
    const block = guest.locator('[data-brand-block=campaign-video]');
    await guest.goto(storefront);
    await expect(guest.locator('[data-brand-block=products]')).toBeVisible();
    await expect(block).toHaveCount(0);
    await publish();
    const requests: string[] = [];
    guest.on('request', (r) => {
      if (r.url().includes(url(first.clip)) || r.resourceType() === 'media') requests.push(r.url());
    });
    for (const width of [1440, 390]) {
      await guest.setViewportSize({ width, height: 900 });
      await guest.goto(storefront);
      const play = block.getByRole('button', { name: 'Смотреть', exact: true });
      await expect(play).toBeVisible();
      const video = block.locator('video');
      await expect(video).toHaveAttribute('poster', /^blob:/);
      await expect(video).not.toHaveAttribute('src');
      await expect(video).toHaveJSProperty('autoplay', false);
      await expect(video).toHaveAttribute('preload', 'none');
      expect(requests).toEqual([]);
      if (width === 1440) {
        await guest.route('**' + url(first.clip), (route) => route.fulfill({ status: 404 }));
        await play.click();
        await expect(block.getByRole('alert')).toBeVisible();
        await guest.unroute('**' + url(first.clip));
        await block.getByRole('button', { name: 'Повторить' }).click();
      } else await play.tap();
      await expect
        .poll(() => video.evaluate((el) => (el as HTMLVideoElement).currentTime))
        .toBeGreaterThan(0);
      expect(requests.length).toBeGreaterThan(0);
      await guest.goto('about:blank');
      requests.length = 0;
    }
    await page.setViewportSize({ width: 390, height: 900 });
    await button('Настройки').click();
    await chooseStudioPhoto(page, picker, b);
    await upload();
    const second = await save();
    expect(second.clip).not.toBe(first.clip);
    expect(await status(second.clip)).toBe(404);
    expect(await status(first.clip)).toBe(200);
    expect(await status(b)).toBe(404);
    await page.reload();
    await button('Структура').click();
    await page
      .locator('[data-editor-block=campaign-video]')
      .getByRole('button', { name: /Настроить/ })
      .click();
    expect(
      (await read()).draft.blocks.find((x: { type: string }) => x.type === 'campaign-video').video,
    ).toEqual(second);
    await publish();
    expect(await status(second.clip)).toBe(200);
    expect(await status(first.clip)).toBe(404);
    await button('Убрать видео').click();
    await button('Убрать обложку').click();
    expect(await save()).toEqual({});
    await expect(button('Опубликовать')).toHaveCount(0);
    expect(await status(second.clip)).toBe(200);
    await button('Удалить блок видео').click();
    await save();
    expect(await status(second.clip)).toBe(200);
    await publish();
    expect(await status(second.clip)).toBe(404);
    expect(await status(b)).toBe(404);
    await guest.goto(storefront);
    await expect(guest.locator('[data-brand-block=products]')).toBeVisible();
    await expect(block).toHaveCount(0);
  } finally {
    await guest.close();
    await api.dispose();
  }
});
