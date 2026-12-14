import { Promocodes } from '../features/promocodes/Promocodes';
import { BrandQR } from '../features/dashboard/BrandQR';
import { WorkspaceDashboard } from '../features/dashboard/Dashboard';
import { InventoryDetail, InventoryList } from '../features/inventory/Inventory';
import { BrandOrderDetail, BrandOrdersList } from '../features/brand-orders/Orders';
import { UploadField } from '../features/media/UploadField';
import {
  FileImportWizard,
  ProductAddition,
  type ImportStart,
} from '../features/file-import/FileImportWizard';
import { deleteBrandImage } from '../features/media/api';
import { useUnsavedChanges } from '../components/UnsavedChanges';
import { lazy, Suspense, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useFormDraft, useLoad } from '../lib/hooks';
import {
  brandSlugPattern,
  loadBrandContext,
  slugFromName,
  staffRoles,
  workspaceRoleLabel,
} from '../lib/studio';
import type { Brand, BrandInput, Membership, StaffGrant } from '../lib/types';
import { categoryName } from '../lib/types';
import { httpsURL, money, statusName } from '../lib/format';
import {
  Button,
  Media,
  Confirm,
  Empty,
  Field,
  Icon,
  LoadError,
  Loading,
  Notice,
  PageTitle,
  Status,
  useAction,
} from '../components/ui';

const CRMWorkspace = lazy(async () => ({
  default: (await import('../features/crm/CRMWorkspace')).CRMWorkspace,
}));
const BrandPageEditor = lazy(async () => ({
  default: (await import('../features/brand-page/BrandPageEditor')).BrandPageEditor,
}));

export function StudioPage({ invitationsOnly = false }: { invitationsOnly?: boolean }) {
  const feed = useLoad(async (signal) => {
    const [brands, invitations] = await Promise.all([
      api.myBrands(signal),
      api.invitations(signal),
    ]);
    return { brands, invitations };
  }, []);
  const action = useAction();
  return (
    <div className="container page">
      <PageTitle
        title={invitationsOnly ? 'Приглашения в команду' : 'Студия бренда'}
        action={
          <Link className="button button--solid" to="/studio/brands/new">
            <Icon name="plus" size={18} />
            Создать бренд
          </Link>
        }
      />
      {feed.loading ? (
        <Loading />
      ) : feed.error ? (
        <LoadError message={feed.error} retry={feed.reload} />
      ) : (
        <>
          {!!feed.data?.invitations.length && (
            <section className="panel invitations">
              <div className="panel-heading">
                <h2>Вас приглашают в команду</h2>
                <span>{feed.data.invitations.length}</span>
              </div>
              {feed.data.invitations.map(({ brand, grants }) => (
                <div key={brand.id} className="invitation-row">
                  <div>
                    <strong>{brand.name}</strong>
                    <p className="muted">
                      {staffRoles[grants?.join(',') as keyof typeof staffRoles] ||
                        'Приглашение в команду'}
                    </p>
                  </div>
                  <div className="button-row">
                    <Button
                      variant="outline"
                      disabled={action.busy}
                      onClick={() =>
                        void action.run(async () => {
                          await api.invitation(brand.id, false);
                          feed.reload();
                        }, 'Приглашение отклонено')
                      }
                    >
                      Отклонить
                    </Button>
                    <Button
                      disabled={action.busy}
                      onClick={() =>
                        void action.run(async () => {
                          await api.invitation(brand.id, true);
                          feed.reload();
                        }, 'Вы в команде')
                      }
                    >
                      Принять <Icon name="check" size={16} />
                    </Button>
                  </div>
                </div>
              ))}
            </section>
          )}
          {invitationsOnly ? (
            !feed.data?.invitations.length && (
              <Empty title="Пока нет приглашений">
                Когда владелец бренда пригласит вас в команду, приглашение появится здесь.
              </Empty>
            )
          ) : feed.data?.brands.length ? (
            <div className="studio-brand-grid">
              {feed.data.brands.map(({ brand, role, grants }) => (
                <Link key={brand.id} to={`/studio/brands/${brand.id}`} className="studio-brand">
                  <div>
                    <span className="eyebrow">{workspaceRoleLabel({ role, grants })}</span>
                    <Status value={brand.status} />
                  </div>
                  <h2>{brand.name}</h2>
                  <p>
                    {brand.description || 'У каждой истории есть начало. Добавьте описание бренда.'}
                  </p>
                  <div className="studio-brand__bottom">
                    <span>/{brand.slug || 'без адреса'}</span>
                    <span>Открыть студию</span>
                  </div>
                </Link>
              ))}
            </div>
          ) : (
            <Empty
              title="У вас пока нет бренда"
              action={
                <Link className="button button--outline" to="/studio/invitations">
                  Приглашения в команду
                </Link>
              }
            >
              Здесь управляют витриной и товарами бренда. Создайте свой бренд или попросите
              владельца существующего бренда пригласить вас по имени пользователя.
            </Empty>
          )}
        </>
      )}
    </div>
  );
}
export function NewBrandPage() {
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [customSlug, setCustomSlug] = useState(false);
  const action = useAction();
  const navigate = useNavigate();
  const clean = useUnsavedChanges(!!(name || slug), 'новый бренд', JSON.stringify([name, slug]));
  function submit(event: FormEvent) {
    event.preventDefault();
    void action.run(async () => {
      const brand = await api.createBrand(name.trim(), slug);
      clean();
      window.dispatchEvent(new Event('srez:brands-changed'));
      navigate(`/studio/brands/${brand.id}`);
    }, 'Бренд создан');
  }
  return (
    <div className="container page page--narrow">
      <Link to="/studio" className="text-link">
        <Icon name="back" size={16} />
        Студия
      </Link>
      <PageTitle eyebrow="НАЧАЛО НОВОЙ ИСТОРИИ" title="Твой бренд." />
      <section className="panel">
        <p className="form-intro">
          Начни с имени. Описание, логотип и первую коллекцию можно добавить следующим шагом.
        </p>
        <form onSubmit={submit} className="form-stack">
          <Field label="Название бренда">
            <input
              required
              minLength={2}
              maxLength={100}
              value={name}
              placeholder="Имя со своим характером"
              onChange={(e) => {
                setName(e.target.value);
                if (!customSlug) setSlug(slugFromName(e.target.value));
              }}
            />
          </Field>
          <Field label="Адрес бренда" hint="3–60 строчных латинских букв, цифр или дефисов.">
            <div className="input-prefix">
              <span>srez /</span>
              <input
                required
                pattern={brandSlugPattern}
                minLength={3}
                maxLength={60}
                value={slug}
                placeholder="your-brand"
                onChange={(e) => {
                  setSlug(e.target.value);
                  setCustomSlug(true);
                }}
              />
            </div>
          </Field>
          <Notice error>{action.error}</Notice>
          <Button type="submit" loading={action.busy}>
            Создать бренд
          </Button>
        </form>
      </section>
    </div>
  );
}

function editableBrand(brand: Brand): BrandInput {
  const { name, slug, description, contacts } = brand;
  return { name, slug, description, contacts };
}
function BrandSettings({ brand, reload }: { brand: Brand; reload: () => void }) {
  const [form, setForm] = useFormDraft(editableBrand(brand), String(brand.id));
  const action = useAction();
  const field = (key: keyof Pick<BrandInput, 'name' | 'slug' | 'description'>, value: string) =>
    setForm((previous) => ({ ...previous, [key]: value }));
  const dirty = ['name', 'slug', 'description', 'contacts'].some(
    (key) =>
      JSON.stringify(form[key as keyof BrandInput]) !==
      JSON.stringify(brand[key as keyof BrandInput]),
  );
  const clean = useUnsavedChanges(dirty, 'настройки бренда', JSON.stringify(form));
  const blocked = brand.status === 'suspended';
  function submit(event: FormEvent) {
    event.preventDefault();
    void action.run(async () => {
      if (!httpsURL(form.contacts.telegram_url, true) || !httpsURL(form.contacts.website_url, true))
        throw new Error('Ссылки должны начинаться с https://.');
      const { name, slug, description, contacts } = form;
      const saved = await api.patchBrand(brand.id, {
        name: name.trim(),
        slug,
        description: description.trim(),
        contacts,
      });
      setForm(editableBrand(saved));
      clean();
      window.dispatchEvent(new Event('srez:brands-changed'));
      reload();
    }, 'Настройки бренда сохранены');
  }
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>Настройки бренда</h2>
        <span className="mono">OWNER</span>
      </div>
      <form onSubmit={submit} className="form-stack">
        <fieldset disabled={action.busy || blocked}>
          <div className="form-grid">
            <Field label="Название бренда">
              <input
                required
                minLength={2}
                maxLength={100}
                value={form.name}
                onChange={(e) => field('name', e.target.value)}
              />
            </Field>
            <Field label="Адрес бренда">
              <input
                pattern={brandSlugPattern}
                required
                value={form.slug}
                onChange={(e) => field('slug', e.target.value)}
              />
            </Field>
          </div>
          <Field label="Описание бренда">
            <textarea
              rows={4}
              maxLength={5000}
              value={form.description}
              placeholder="Расскажите, во что верит ваш бренд"
              onChange={(e) => field('description', e.target.value)}
            />
          </Field>
          <details className="form-details">
            <summary>
              Контакты <Icon name="plus" size={16} />
            </summary>
            <div className="form-stack">
              <Field label="Email бренда">
                <input
                  type="email"
                  value={form.contacts.email}
                  onChange={(e) =>
                    setForm({ ...form, contacts: { ...form.contacts, email: e.target.value } })
                  }
                />
              </Field>
              <div className="form-grid">
                <Field label="Сайт бренда">
                  <input
                    type="url"
                    value={form.contacts.website_url}
                    placeholder="https://…"
                    onChange={(e) =>
                      setForm({
                        ...form,
                        contacts: { ...form.contacts, website_url: e.target.value },
                      })
                    }
                  />
                </Field>
                <Field label="Telegram">
                  <input
                    type="url"
                    value={form.contacts.telegram_url}
                    placeholder="https://t.me/…"
                    onChange={(e) =>
                      setForm({
                        ...form,
                        contacts: { ...form.contacts, telegram_url: e.target.value },
                      })
                    }
                  />
                </Field>
              </div>
            </div>
          </details>
        </fieldset>
        <Notice error>{action.error}</Notice>
        <div className="button-row">
          <Button type="submit" disabled={blocked || !dirty} loading={action.busy}>
            Сохранить настройки
          </Button>
          <Button
            variant="outline"
            disabled={blocked || dirty || action.busy}
            onClick={() =>
              void action.run(
                async () => {
                  await api.brandAction(
                    brand.id,
                    brand.status === 'active' ? 'unpublish' : 'publish',
                  );
                  reload();
                },
                brand.status === 'active' ? 'Бренд снят с публикации' : 'Бренд опубликован',
              )
            }
          >
            {brand.status === 'active' ? 'Снять с публикации' : 'Опубликовать бренд'}
          </Button>
        </div>
        <p className="field__hint">
          {dirty
            ? 'Сохраните изменения перед публикацией.'
            : 'Для публикации нужны название, адрес, описание и загруженный логотип.'}
        </p>
      </form>
      {dirty && <p className="field__hint">Сохраните настройки перед изменением изображений.</p>}
      <div className="form-grid brand-media-fields">
        {(['brand_logo', 'brand_banner'] as const).map((purpose) => (
          <div key={purpose}>
            <Media
              authenticated
              src={purpose === 'brand_logo' ? brand.logo_url : brand.banner_url}
              alt={purpose === 'brand_logo' ? 'Логотип бренда' : 'Баннер бренда'}
            />
            <UploadField
              label={purpose === 'brand_logo' ? 'Загрузить логотип' : 'Загрузить баннер'}
              target={{ purpose, brand_id: brand.id }}
              disabled={blocked || action.busy || dirty}
              onComplete={reload}
            />
            {(purpose === 'brand_logo' ? brand.logo_url : brand.banner_url) && (
              <Button
                variant="outline"
                disabled={blocked || action.busy || dirty}
                onClick={() =>
                  void action.run(async () => {
                    await deleteBrandImage(brand.id, purpose);
                    reload();
                  }, 'Изображение удалено')
                }
              >
                Удалить {purpose === 'brand_logo' ? 'логотип' : 'баннер'}
              </Button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
function Members({ brandID }: { brandID: number }) {
  const list = useLoad(() => api.members(brandID), [brandID]);
  const [username, setUsername] = useState('');
  const [grantSet, setGrantSet] = useState('editor');
  const clean = useUnsavedChanges(
    !!username || grantSet !== 'editor',
    'приглашение сотрудника',
    JSON.stringify([username, grantSet]),
  );
  const [target, setTarget] = useState<Membership | null>(null);
  const action = useAction();
  function invite(event: FormEvent) {
    event.preventDefault();
    void action.run(async () => {
      await api.invite(brandID, username.trim(), grantSet.split(',') as StaffGrant[]);
      clean();
      setUsername('');
      setGrantSet('editor');
      list.reload();
    }, 'Приглашение отправлено');
  }
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>Команда</h2>
      </div>
      <p className="muted">
        Приглашённый сотрудник получит выбранные права после принятия приглашения.
      </p>
      <form onSubmit={invite} className="invite-form">
        <Field label="Имя пользователя">
          <input
            required
            minLength={3}
            maxLength={30}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="username"
          />
        </Field>
        <Field label="Полномочия">
          <select value={grantSet} onChange={(event) => setGrantSet(event.target.value)}>
            {Object.entries(staffRoles).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Button type="submit" loading={action.busy}>
          Пригласить <Icon name="plus" size={16} />
        </Button>
      </form>
      {list.loading ? (
        <Loading />
      ) : list.error ? (
        <LoadError message={list.error} retry={list.reload} />
      ) : (
        <div className="member-list">
          {list.data?.map((member) => (
            <div className="member-row" key={member.user_id}>
              <div>
                <strong>
                  {member.role === 'owner'
                    ? 'Владелец'
                    : staffRoles[member.grants?.join(',') as keyof typeof staffRoles] ||
                      'Сотрудник'}{' '}
                  #{member.user_id}
                </strong>
                <span className="muted">
                  {member.status === 'active' ? 'Доступ активен' : statusName(member.status)}
                </span>
              </div>
              {member.role === 'editor' && ['active', 'invited'].includes(member.status) && (
                <form
                  key={member.grants.join(',')}
                  onSubmit={(event) => {
                    event.preventDefault();
                    const grants = String(new FormData(event.currentTarget).get('grants')).split(
                      ',',
                    ) as StaffGrant[];
                    void action.run(async () => {
                      await api.setMemberGrants(brandID, member.user_id, grants);
                      await list.reload();
                    }, 'Полномочия обновлены');
                  }}
                  className="button-row"
                >
                  <select
                    name="grants"
                    aria-label={`Полномочия сотрудника #${member.user_id}`}
                    defaultValue={member.grants.join(',')}
                  >
                    {Object.entries(staffRoles).map(([id, label]) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </select>
                  <Button type="submit" variant="outline" disabled={action.busy}>
                    Сохранить права
                  </Button>
                </form>
              )}
              {member.role === 'editor' && ['active', 'invited'].includes(member.status) && (
                <Button variant="ghost" disabled={action.busy} onClick={() => setTarget(member)}>
                  Отозвать доступ
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
      <Confirm
        open={!!target}
        title="Отозвать доступ?"
        confirmLabel="Отозвать доступ"
        busy={action.busy}
        onCancel={() => setTarget(null)}
        onConfirm={() =>
          void action.run(async () => {
            if (target) await api.revoke(brandID, target.user_id);
            setTarget(null);
            list.reload();
          }, 'Доступ отозван')
        }
      >
        Сотрудник потеряет доступ к кабинету этого бренда.
      </Confirm>
    </section>
  );
}

const workspaceSections = [
  { id: 'overview', label: 'Обзор', permission: '' },
  { id: 'promocodes', label: 'Промокоды', permission: 'promocodes.manage' },
  { id: 'orders', label: 'Заказы', permission: 'orders.read' },
  { id: 'inventory', label: 'Склад', permission: 'inventory.read' },
  { id: 'products', label: 'Товары', permission: 'products.manage' },
  { id: 'delivery', label: 'Доставка', permission: 'delivery.manage' },
  { id: 'page', label: 'Studio', permission: 'studio.edit' },
  { id: 'qr', label: 'QR-коды', permission: 'studio.edit' },
  { id: 'integrations', label: 'Интеграции', permission: '' },
  { id: 'team', label: 'Команда', permission: 'team.manage' },
  { id: 'settings', label: 'Настройки бренда', permission: 'brand.edit' },
] as const;

export function BrandStudioPage() {
  const { brandId = '', brandOrderId } = useParams();
  const [fileImport, setFileImport] = useState<ImportStart>();
  const [tabParams] = useSearchParams();
  const inventoryVariant = tabParams.get('variant');
  const requestedTab = brandOrderId
    ? tabParams.get('tab') === 'delivery'
      ? 'delivery'
      : 'orders'
    : tabParams.get('tab');
  const feed = useLoad((signal) => loadBrandContext(brandId, signal), [brandId]);
  const canListProducts = !!feed.data?.permissions.includes('products.manage');
  const listProducts =
    canListProducts &&
    feed.data?.brand.status !== 'suspended' &&
    (requestedTab === null || requestedTab === 'products' || requestedTab === 'promocodes');
  const products = useLoad(
    (signal) => (listProducts ? api.manageProducts(brandId, signal) : Promise.resolve([])),
    [brandId, listProducts],
  );
  if (feed.loading && !feed.data) return <Loading />;
  if (feed.error || !feed.data)
    return (
      <div className="container page">
        <LoadError message={feed.error || 'Бренд недоступен.'} retry={feed.reload} />
        <Link className="text-link" to="/studio">
          Все мои бренды
        </Link>
      </div>
    );
  const { brand, role, permissions } = feed.data;
  const blocked = brand.status === 'suspended';
  const sections = workspaceSections.filter(
    ({ id, permission }) =>
      (!permission || permissions.includes(permission)) &&
      (!blocked || (id !== 'page' && id !== 'qr' && id !== 'integrations')) &&
      (id !== 'integrations' || role === 'owner'),
  );
  const tab = requestedTab ?? (permissions.includes('products.manage') ? 'products' : 'overview');
  const allowed = sections.some(({ id }) => id === tab);
  const brandPath = `/studio/brands/${brand.id}`;
  if (tab === 'page' && allowed) {
    return (
      <Suspense fallback={<Loading />}>
        <BrandPageEditor
          key={brand.id}
          brand={brand}
          canPublish={permissions.includes('studio.publish')}
        />
      </Suspense>
    );
  }
  return (
    <div className="container page brand-workspace">
      <Link className="text-link brand-workspace__back" to="/studio">
        <Icon name="back" size={16} />
        Мои бренды
      </Link>
      <PageTitle
        title={brand.name}
        action={
          !blocked &&
          tab === 'products' &&
          allowed && (
            <ProductAddition
              key={brand.id}
              brand={brand.id}
              owner={role === 'owner'}
              onOpen={setFileImport}
            />
          )
        }
      >
        <Status value={brand.status} />
      </PageTitle>
      {blocked && (
        <Notice error>Бренд заблокирован. Изменение настроек и товаров недоступно.</Notice>
      )}
      {brand.status === 'draft' && (
        <Notice>
          Бренд пока не виден в каталоге.{' '}
          {role === 'owner'
            ? 'Заполните настройки и опубликуйте его, когда будете готовы.'
            : permissions.includes('products.manage')
              ? 'Попросите владельца опубликовать бренд перед публикацией товаров.'
              : null}
        </Notice>
      )}
      <div className="workspace-navigation">
        <nav className="tabs" aria-label="Разделы кабинета">
          {sections.map(({ id, label }) => (
            <Link
              key={id}
              to={id === 'products' ? brandPath : `${brandPath}?tab=${id}`}
              aria-current={id === tab ? 'page' : undefined}
            >
              {label}
            </Link>
          ))}
          {brand.status === 'active' && (
            <Link to={'/brands/' + brand.slug} className="tabs__public">
              Публичная страница
            </Link>
          )}
        </nav>
      </div>
      {!allowed && <Notice error>Этот раздел недоступен для вашей роли.</Notice>}
      {allowed && tab === 'promocodes' && (
        <Promocodes
          key={brand.id}
          brand={brand.id}
          status={brand.status}
          products={products.data ?? []}
          catalogError={products.error}
          stats={
            permissions.includes('finance.read') && permissions.includes('promocodes.stats.read')
          }
        />
      )}
      {allowed && tab === 'qr' && <BrandQR key={brand.id} brand={brand} />}
      {allowed && tab === 'overview' && <WorkspaceDashboard key={brand.id} brand={brand.id} />}
      {allowed &&
        (tab === 'orders' || tab === 'delivery') &&
        (brandOrderId ? (
          <BrandOrderDetail
            key={brand.id + ':' + brandOrderId}
            brand={brand.id}
            id={brandOrderId}
          />
        ) : (
          <BrandOrdersList
            key={brand.id + ':' + tab}
            brand={brand.id}
            delivery={tab === 'delivery'}
          />
        ))}
      {allowed &&
        tab === 'inventory' &&
        (inventoryVariant ? (
          <InventoryDetail
            key={brand.id + ':' + inventoryVariant}
            brand={brand.id}
            variant={inventoryVariant}
          />
        ) : (
          <InventoryList key={brand.id} brand={brand.id} />
        ))}
      {allowed && tab === 'products' && (
        <section>
          {!blocked && role === 'owner' && fileImport?.brand === brand.id && (
            <FileImportWizard
              key={`${brand.id}:${fileImport.format}`}
              {...fileImport}
              onClose={() => {
                setFileImport(undefined);
                products.reload();
              }}
            />
          )}
          {products.loading ? (
            <Loading />
          ) : products.error ? (
            <LoadError message={products.error} retry={products.reload} />
          ) : products.data?.length ? (
            <div className="product-table">
              <div className="product-table__head">
                <span>Товар</span>
                <span>Цена</span>
                <span>Статус</span>
              </div>
              {products.data.map((product) => (
                <Link
                  className="product-table__row"
                  to={`/studio/brands/${brand.id}/products/${product.id}`}
                  key={product.id}
                >
                  <div>
                    <strong>{product.name}</strong>
                    <span>{categoryName(product.category)}</span>
                  </div>
                  <span>{money(product.price_kopecks)}</span>
                  <Status value={product.status} />
                </Link>
              ))}
            </div>
          ) : (
            <Empty
              title="Первая вещь — начало коллекции"
              action={
                !blocked && (
                  <Link
                    className="button button--outline"
                    to={`/studio/brands/${brand.id}/products/new`}
                  >
                    Создать товар <Icon name="plus" size={16} />
                  </Link>
                )
              }
            >
              Добавьте товар, фотографии и размеры. Всё можно подготовить в черновике.
            </Empty>
          )}
        </section>
      )}
      {allowed && tab === 'integrations' && (
        <Suspense fallback={<Loading />}>
          <CRMWorkspace key={brand.id} brand={brand.id} />
        </Suspense>
      )}
      {allowed && tab === 'settings' && <BrandSettings brand={brand} reload={feed.reload} />}
      {allowed && tab === 'team' && <Members brandID={brand.id} />}
    </div>
  );
}
