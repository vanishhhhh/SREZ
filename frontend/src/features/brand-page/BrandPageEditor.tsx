import { inheritedSurface } from '../../lib/brand-surface';
import { SurfaceControl } from './SurfaceControl';
import { StudioDialog } from './StudioDialog';
import { PhoneLayoutControls } from './PhoneLayoutControls';
import { PhoneOrder } from './CompositionSettings';
import { missingPhoneBlocks, type PhoneLayout } from '../../lib/brand-page';
import { CampaignControls } from './CampaignControls';
import { type LocalCampaign, VideoPreview, VideoControls, videoID } from './LocalVideo';
import { LookControls, LookLayer, lookIDs } from './ShopLook';
import { useSelectionProducts } from './LocalCollection';
import { PinEditor, PreviewPins, type Pins } from './LookPins';
import { dropIntro, planDrop } from './planDrop';
import { StarterTemplatePicker } from './StarterTemplatePicker';
import {
  planStarterTemplate,
  starterTemplateReason,
  type StarterTemplate,
} from './planStarterTemplate';
import type { DropVariant } from './BlockLibrary';
import { LookPreview, lookID } from './LocalLook';
import { StudioMediaPicker } from './StudioMediaPicker';
import {
  SelectionControls,
  CollectionControls,
  CollectionPreview,
  collectionID,
} from './LocalCollection';
import type { Collection } from './LocalCollection';
import { emptySection } from '../../lib/custom-section';
import { PhotoHandles, photoSlots } from './PhotoHandles';
import { LocalHandles } from './LocalHandle';
import {
  sectionProducts,
  sectionMode,
  sectionID,
  starter,
  SectionControls,
  SectionPreview,
} from './LocalSection';
import { LogoIdentitySettings } from './VisualCompositionSettings';
import { spacingTokens } from '../../lib/brand-global-style';
import { BlockStyleSettings, GlobalStyleSettings } from './GlobalStyleSettings';
import { PreviewViewport } from './PreviewViewport';
import { HeaderWordmark } from '../../components/HeaderWordmark';
import { SiteHeader } from '../../components/SiteHeader';
import { SiteFooter } from '../../components/SiteFooter';
import { campaignFromLegacy } from '../../lib/brand-visual-identity';
import { CampaignSettings, CatalogSettings, HeaderSettings } from './IdentitySettings';
import { TypographySettings } from './VisualCompositionSettings';
import { StudioCropContext } from './StudioCrop';
import type { CropTarget } from './StudioCrop';
import { CompositionControls } from './CompositionSettings';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { SetStateAction } from 'react';
import { Link } from 'react-router-dom';
import { BlockDiagram, BlockLibrary } from './BlockLibrary';
import './studio-workspace.css';
import {
  Button,
  Field,
  Icon,
  LoadError,
  Loading,
  Notice,
  useAction,
  useToast,
} from '../../components/ui';
import { useConfirmDiscard, useUnsavedChanges } from '../../components/UnsavedChanges';
import { api } from '../../lib/api';
import { ApiError, session } from '../../lib/client';
import { useAuth } from '../../auth/Auth';
import {
  discardStudioSessionDraft,
  readStudioSessionDraft,
  retainStudioSessionDraft,
} from './StudioSessionDraft';
import { useLoad } from '../../lib/hooks';
import {
  brandPageBlocks,
  brandPalette,
  editorialBlocks,
  isBrandColor,
  pageFingerprint,
  readBrandPageConfig,
  validBrandAppearance,
} from '../../lib/brand-page';
import type {
  BlockType,
  BrandPageBlock,
  BrandPageConfig,
  BrandPageCrop,
  BrandPageEditorState,
} from '../../lib/brand-page';
import type { Brand } from '../../lib/types';
import { EditorialSettings, HeroSize } from './EditorialSettings';
import { BrandPageRenderer, useBrandPageProducts } from './BrandPageRenderer';

const compactWorkspace = '(max-width: 760px)';
type Placement = { id: string; index: number };
function placementsFor(ids: string[]): Placement[] {
  return ids.flatMap((id, index) =>
    id === sectionID || id === collectionID || id === lookID || id === videoID
      ? [{ id, index }]
      : [],
  );
}
type WorkspacePane = 'structure' | 'properties' | 'style' | 'canvas';

const layouts: Record<string, string> = {
  'full-width': 'На всю ширину',
  split: 'Фото и текст рядом',
  text: 'Текстовая секция',
  grid: 'Сетка товаров',
  inline: 'Строка контактов',
} as const;
const paletteFields = [
  ['background_color', 'Фон', 'background'],
  ['text_color', 'Текст', 'text'],
  ['accent_color', 'Акцент', 'accent'],
] as const;

function pickerColor(color: string, fallback: readonly number[]) {
  if (!color || !isBrandColor(color))
    return '#' + fallback.map((channel) => channel.toString(16).padStart(2, '0')).join('');
  const digits = color.slice(1).toLowerCase();
  const rgb =
    digits.length <= 4
      ? [...digits.slice(0, 3)].map((digit) => digit.repeat(2)).join('')
      : digits.slice(0, 6);
  return '#' + rgb;
}

export function BrandPageEditor({ brand, canPublish }: { brand: Brand; canPublish: boolean }) {
  const owner = useAuth().user?.id;
  const feed = useLoad((signal) => api.brandPageEditor(brand.id, signal), [brand.id]);
  if (feed.loading) return <Loading />;
  if (!feed.data) return <LoadError message={feed.error} retry={feed.reload} />;
  return owner ? (
    <BrandPageForm
      key={brand.id}
      brand={brand}
      initial={feed.data}
      owner={owner}
      canPublish={canPublish}
    />
  ) : null;
}

function BrandPageForm({
  brand,
  initial,
  owner,
  canPublish,
}: {
  brand: Brand;
  initial: BrandPageEditorState;
  owner: number;
  canPublish: boolean;
}) {
  const [recovered] = useState(() => readStudioSessionDraft(owner, brand.id));
  useLayoutEffect(() => {
    if (recovered) discardStudioSessionDraft();
  }, [recovered]);
  const previewID = useId();
  const paletteID = useId();
  const [jump, setJump] = useState<{ id: string; keyboard?: boolean }>();
  const [highlight, setHighlight] = useState((recovered?.config ?? initial.draft).blocks[0].id);
  const [phone, setPhone] = useState(() => matchMedia(compactWorkspace).matches);
  const [pane, setPane] = useState<WorkspacePane>(phone ? 'canvas' : 'structure');
  const [collapsed, setCollapsed] = useState<'structure' | 'properties'>();
  const previewTrigger = useRef<HTMLButtonElement | null>(null);
  const sidebar = !phone && pane === 'canvas' && !collapsed ? 'structure' : pane;
  const [stylePanel, setStylePanel] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [insertAt, setInsertAt] = useState<string>();
  const [templatePicker, setTemplatePicker] = useState(false);
  const [starterDismissed, setStarterDismissed] = useState(false);
  const [dragging, setDragging] = useState<string>();
  const [dropTarget, setDropTarget] = useState<string>();
  const [cropTarget, setCropTarget] = useState<CropTarget>();
  const [placements, setPlacements] = useState<Placement[]>([]);
  const [undo, setUndo] = useState<{
    before: BrandPageConfig;
    after: BrandPageBlock[];
    deletion?: { index: number; previous?: string; next?: string };
  }>();
  const canvas = useRef<HTMLDialogElement>(null);
  const fullscreenButton = useRef<HTMLButtonElement>(null);
  const libraryButton = useRef<HTMLButtonElement>(null);
  const inspectorTitle = useRef<HTMLHeadingElement>(null);
  const editorScroll = useRef<{ top: number; device: 'desktop' | 'mobile' }>(null);
  const canvasScroll = () =>
    canvas.current?.querySelector('iframe')?.contentDocument?.scrollingElement;
  const closePreview = () => {
    const previous = editorScroll.current;
    if (previous) setDevice(previous.device);
    setFullscreen(false);
    requestAnimationFrame(() => {
      if (previous) canvasScroll()?.scrollTo({ top: previous.top, behavior: 'instant' });
      fullscreenButton.current?.focus({ preventScroll: true });
    });
  };
  useEffect(() => {
    const dialog = canvas.current;
    if (!dialog) return;
    if (fullscreen) {
      dialog.removeAttribute('open');
      dialog.showModal();
    } else if (dialog.matches(':modal')) {
      dialog.close();
      dialog.setAttribute('open', '');
    }
  }, [fullscreen]);
  useEffect(() => {
    const compact = matchMedia(compactWorkspace);
    function resize() {
      setPhone(compact.matches);
      setCollapsed(undefined);
      const canvasTab = document.getElementById(previewID + '-canvas-tab');
      if (!compact.matches && document.activeElement === canvasTab)
        document.getElementById(previewID + '-title')?.focus({ preventScroll: true });
    }
    compact.addEventListener('change', resize);
    return () => compact.removeEventListener('change', resize);
  }, [previewID]);
  const [localMedia, setLocalMedia] = useState<number[]>([]);
  const uploadCounter = useRef(0);
  const [uploads, setUploads] = useState(0);
  const pendingWrite = useRef<AbortController | null>(null);
  useEffect(() => () => pendingWrite.current?.abort(), []);
  const [saved, setSaved] = useState(initial);
  const [config, setConfig] = useState(recovered?.config ?? initial.draft);
  // Never add the experiment to config (including dirty checks and session recovery).
  const [section, setSection] = useState<ReturnType<typeof starter>>();
  const editingSection = sectionMode && section && highlight === sectionID;
  const [collection, setCollection] = useState<Collection>();
  const editingCollection = sectionMode && collection && highlight === collectionID;
  const [look, setLook] = useState<
    Collection & { photo?: number; ratio?: string; align?: string; pins?: Pins; activePin?: number }
  >();
  const editingLook = sectionMode && look && highlight === lookID;
  const [localVideo, setLocalVideo] = useState<LocalCampaign>();
  const editingVideo = sectionMode && localVideo !== undefined && highlight === videoID;
  const editingLocal = editingVideo || editingSection || editingCollection || editingLook;
  const editVersion = useRef(0);
  function editConfig(next: SetStateAction<BrandPageConfig>) {
    editVersion.current += 1;
    setConfig(next);
  }
  const [device, setDevice] = useState<'desktop' | 'mobile'>(() =>
    matchMedia('(max-width: 760px)').matches ? 'mobile' : 'desktop',
  );
  function showFullscreen() {
    editorScroll.current = { top: canvasScroll()?.scrollTop ?? 0, device };
    setFullscreen(true);
  }
  function focusBlockControl(id: string) {
    requestAnimationFrame(() => {
      const row = document.getElementById(`studio-select-${id}`);
      (row?.getClientRects().length ? row : inspectorTitle.current)?.focus();
    });
  }
  const [page, setPage] = useState(1);
  const [conflict, setConflict] = useState(
    () =>
      !!recovered &&
      recovered.revision !== initial.revision &&
      pageFingerprint(recovered.config) !== pageFingerprint(initial.draft),
  );
  function selectBlock(id: string, target: 'properties' | 'canvas' = 'properties', scroll = true) {
    if (uploads > 0 && id !== highlight) return;
    setCropTarget((previous) => (previous?.blockID === id ? previous : undefined));
    setHighlight(id);
    setStylePanel(false);
    setCollapsed(undefined);
    setPane(target);
    if (scroll) setJump({ id, keyboard: target === 'canvas' });
  }
  const products = useBrandPageProducts(brand.id, String(page), sectionMode ? '2' : '12');
  const [selectedPin, selectPin] = useState<number>();
  const video = config.blocks.find((b) => b.video)?.video;
  const videoAllowed = saved.video_writes === true && (saved.max_write_version ?? 3) >= 2;
  const missingVideo = video && (!video.clip || !video.cover);
  const outfitBlock = config.blocks.find((b) => b.look);
  const outfit = outfitBlock?.look;
  const outfitProducts = useSelectionProducts(brand.id, lookIDs(outfit));
  const lookAllowed = saved.look_writes === true && (saved.max_write_version ?? 3) >= 2;
  const unavailablePin =
    outfitProducts.data &&
    outfit?.pins.some((pin) => !outfitProducts.data?.some((item) => item.id === pin.product_id));
  const incomplete =
    outfit &&
    (!outfit.photo
      ? 'Выберите фото образа'
      : !outfit.pins.length
        ? 'Выберите хотя бы одну вещь'
        : unavailablePin
          ? 'Уберите или замените недоступный товар перед публикацией'
          : '');
  const hasCustom = config.blocks.some((b) => b.type === 'custom-section');
  const customAllowed = saved.custom_section_writes === true && (saved.max_write_version ?? 3) >= 2;
  const needsCatalog = sectionMode || config.blocks.some((b) => b.custom && b.id === highlight);
  const hasSelection = config.blocks.some((item) => item.type === 'collection');
  // The local demo has four published items. Resolve them independently of catalog navigation.
  const catalog = useLoad(
    async (signal) => {
      if (!needsCatalog) return [];
      if (!sectionMode) return sectionProducts(brand.id, signal);
      const result = await api.products(
        new URLSearchParams({
          brand_id: String(brand.id),
          limit: '12',
          page: '1',
          sort: 'newest',
        }),
        signal,
      );
      return result.items.filter((p) => p.brand_id === brand.id && p.status === 'published');
    },
    [brand.id, needsCatalog],
  );
  const choices = catalog.data ?? [];
  const lookItems =
    sectionMode && look ? look.ids.flatMap((id) => choices.filter((item) => item.id === id)) : [];

  // Only the transient positions live outside the ordinary draft. Both surfaces
  // consume this same order. Splicing in ascending order also handles adjacent slots.
  const phoneMode = !sectionMode && device === 'mobile';
  const separate = phoneMode && config.phone_layout?.mode === 'separate';
  const phoneMissing = missingPhoneBlocks(config);
  function changePhone(layout: PhoneLayout) {
    setUndo(undefined);
    setCropTarget(undefined);
    setStylePanel(false);
    editConfig({ ...config, phone_layout: layout });
  }
  const ids = useMemo(() => {
    if (separate && config.phone_layout) return config.phone_layout.block_ids;
    const order = config.blocks.map((item) => item.id);
    if (sectionMode) for (const { id, index } of placements) order.splice(index, 0, id);
    return order;
  }, [config.blocks, placements, separate, config.phone_layout]);
  const rows = ids.map((id) => {
    const block = config.blocks.find((item) => item.id === id);
    if (block) {
      const name = brandPageBlocks[block.type].label;
      const title = block.campaign?.title || block.catalog?.title || block.content.title;
      return {
        id,
        block,
        diagram: block.type,
        name,
        title: title || name,
        detail: title ? name : undefined,
      };
    }
    if (sectionMode && id === videoID)
      return {
        id,
        block,
        diagram: 'image' as const,
        name: 'Видео кампании',
        title: 'Видео кампании',
        detail: localVideo?.title,
      };
    const custom = sectionMode && id === sectionID;
    const outfit = sectionMode && id === lookID;
    const name = sectionMode
      ? outfit
        ? 'Образ с фото'
        : custom
          ? 'Своя секция'
          : 'Подборка товаров'
      : '';
    return {
      id,
      block,
      diagram: custom || outfit ? ('photo-text' as const) : ('products' as const),
      name,
      title: name,
      detail: custom ? undefined : ((outfit ? look : collection)?.ids.length ?? 0) + '/3',
    };
  });
  const phoneLayout = config.phone_layout;
  const independent = phoneLayout?.mode === 'separate';
  const [starting, setStarting] = useState(false);
  const layoutControl = useRef<HTMLInputElement>(null);
  const phoneButton = useRef<HTMLButtonElement>(null);
  const [tipDismissed, setTipDismissed] = useState(false);
  function chooseLayout(enabled: boolean) {
    if (!phoneLayout) {
      if (enabled) setStarting(true);
      return;
    }
    setTipDismissed(true);
    changePhone({ ...phoneLayout, mode: enabled ? 'separate' : 'shared' });
  }
  function finishStart(start?: 'copy' | 'blank') {
    if (start && !phoneLayout && idle) {
      setTipDismissed(true);
      changePhone({
        mode: 'separate',
        block_ids: start === 'blank' ? [] : config.blocks.map((b) => b.id),
      });
      setDevice('mobile');
    }
    setStarting(false);
    requestAnimationFrame(() => layoutControl.current?.focus());
  }
  const slots = sectionMode
    ? placements.map(({ id, index }) => ({
        index,
        node:
          id === videoID && localVideo !== undefined ? (
            <VideoPreview key={id} value={localVideo} selected={editingVideo && !fullscreen} />
          ) : id === lookID && look ? (
            <LookPreview
              key={id}
              value={look}
              activate={(activePin) => setLook({ ...look, activePin })}
              products={choices}
              selected={!!editingLook && !fullscreen}
            />
          ) : id === sectionID && section ? (
            <SectionPreview
              device={device}
              key={id}
              brandID={brand.id}
              value={section}
              products={choices}
              selected={!!editingSection && !fullscreen}
            />
          ) : (
            collection && (
              <CollectionPreview
                key={id}
                value={collection}
                products={choices}
                selected={!!editingCollection && !fullscreen}
              />
            )
          ),
      }))
    : undefined;
  const insertIndex = insertAt === 'start' ? 0 : ids.indexOf(insertAt ?? '') + 1;
  function insertPosition(id: string, index = insertIndex, ...following: string[]) {
    if (!sectionMode) return;
    const order = ids.slice();
    order.splice(index, 0, id, ...following);
    setPlacements(placementsFor(order));
  }
  const action = useAction();
  const toast = useToast();
  const fingerprint = pageFingerprint(config);
  const dirty = fingerprint !== pageFingerprint(saved.draft);
  const latestDraft = useRef({ config, dirty, revision: saved.revision });
  useLayoutEffect(() => {
    latestDraft.current = { config, dirty, revision: saved.revision };
  }, [config, dirty, saved.revision]);
  useLayoutEffect(
    () => () => {
      const auth = session.snapshot();
      const { config, dirty, revision } = latestDraft.current;
      if (dirty && auth.status === 'anonymous' && auth.errorStatus === 401) {
        retainStudioSessionDraft({ owner, brand: brand.id, revision, config });
      }
    },
    [brand.id, owner],
  );
  useUnsavedChanges(dirty, 'оформление страницы', fingerprint);

  function startUpload() {
    if (pendingWrite.current) return null;
    setUploads(++uploadCounter.current);
    return () => setUploads(--uploadCounter.current);
  }
  const confirmDiscard = useConfirmDiscard();
  const paletteValid = validBrandAppearance(config.appearance);
  const palette = brandPalette(config.appearance);
  const validConfig = !!readBrandPageConfig(config);
  const identity = config.schema_version >= 4;
  const globalStyle = config.schema_version === 5;
  const canUpgradeStyle = config.schema_version === 4 && (saved.max_write_version ?? 3) >= 5;
  const spacingFallback = globalStyle
    ? config.style?.spacing
      ? 'Из стиля страницы · ' + spacingTokens[config.style.spacing]
      : 'Из стиля страницы · По умолчанию'
    : undefined;
  const canAddCollection =
    saved.collection_writes_enabled === true && (saved.max_write_version ?? 3) >= 2;
  const writeLimited =
    config.schema_version > (saved.max_write_version ?? 3) ||
    (video && !videoAllowed) ||
    (outfit && !lookAllowed) ||
    (hasCustom && !customAllowed) ||
    (hasSelection && !canAddCollection);
  const canUpgrade = !identity && (saved.max_write_version ?? 3) >= 4;
  const hasHero = config.blocks.some((block) => block.type === 'hero');
  const library = useMemo(
    () => [...new Set([...localMedia, ...saved.media_ids])],
    [localMedia, saved.media_ids],
  );
  function editorialDrop() {
    const plan = (variant: DropVariant) =>
      planDrop({
        variant,
        config,
        addable,
        insertIndex,
        blocked: uploads
          ? 'Дождитесь загрузки фото.'
          : writeLimited
            ? 'Запись этой страницы ограничена.'
            : '',
      });
    return {
      reason: (variant: DropVariant) => plan(variant).reason,
      insert: (variant: DropVariant) => {
        const next = plan(variant).create?.();
        if (!next) return;
        const id = next.blocks[insertIndex].id;
        setUndo({ before: config, after: next.blocks });
        editConfig(next);
        setInsertAt(undefined);
        selectBlock(id);
        focusBlockControl(id);
      },
    };
  }
  function dropStarter() {
    function reason(variant: DropVariant) {
      if (section) return 'На странице уже есть «Своя секция».';
      if (variant === 'collection' && (collection || hasSelection))
        return 'На странице уже есть «Подборка товаров».';
      if (variant === 'look' && look) return 'На странице уже есть «Образ с фото».';
      if (library.length < (variant === 'look' ? 2 : 1) || !choices.length)
        return 'Нужны фото и опубликованные вещи бренда.';
      return '';
    }
    return {
      reason,
      insert: (variant: DropVariant) => {
        if (reason(variant)) return;
        const intro = dropIntro(library[0]);
        insertPosition(sectionID, insertIndex, variant === 'look' ? lookID : collectionID);
        setSection(intro);
        if (variant === 'collection')
          setCollection({ heading: 'Вещи дропа', ids: choices.slice(0, 3).map((item) => item.id) });
        else setLook({ heading: '', photo: library[1], ids: [choices[0].id] });
        setInsertAt(undefined);
        selectBlock(sectionID);
        requestAnimationFrame(() => inspectorTitle.current?.focus());
      },
    };
  }
  const isPublished =
    saved.published_revision !== null && saved.published_revision === saved.revision;

  const showPublished = isPublished && !!saved.published && !dirty && !action.busy;

  function changeColor(field: (typeof paletteFields)[number][0], value: string) {
    editConfig((current) => ({
      ...current,
      appearance: { ...current.appearance, [field]: value },
    }));
  }
  function movePhoto(id: string, from: number, to: number) {
    const item = config.blocks.find((row) => row.id === id);
    if (!item || from === to || uploads) return;
    const slots = photoSlots(item);
    let changed: BrandPageBlock;
    if (item.custom && slots[from] && slots[to]) {
      const photos = slots.map(({ photo, photo_surface }) => ({ photo, photo_surface }));
      photos.splice(to, 0, ...photos.splice(from, 1));
      const custom = {
        ...item.custom,
        slots: item.custom.slots.map((slot) =>
          slots.includes(slot) ? { ...slot, ...photos[slots.indexOf(slot)] } : slot,
        ),
      };
      changed = { ...item, custom };
    } else {
      const images = item.content.images?.slice();
      if (!images?.[from] || !images[to]) return;
      images.splice(to, 0, ...images.splice(from, 1));
      changed = { ...item, content: { ...item.content, images } };
    }
    const blocks = config.blocks.map((row) => (row === item ? changed : row));
    setUndo({ before: config, after: blocks });
    editConfig({ ...config, blocks });
  }
  function changeBlock(block: BrandPageBlock, minVersion?: 2 | 3) {
    editConfig((current) => ({
      ...current,
      schema_version:
        minVersion && minVersion > current.schema_version ? minVersion : current.schema_version,
      blocks: current.blocks.map((item) => (item.id === block.id ? block : item)),
    }));
  }
  function registerMedia(id: number) {
    setLocalMedia((current) => [id, ...current]);
  }
  function addBlock(type: BlockType) {
    if (type === 'campaign-video' && !videoAllowed) return;
    if (type === 'shop-look' && !lookAllowed) return;
    if (type === 'custom-section' && !customAllowed) return;
    if (type === 'collection' && !canAddCollection) return;
    if (
      config.blocks.length >= 20 ||
      uploads > 0 ||
      (!editorialBlocks.includes(type as (typeof editorialBlocks)[number]) &&
        config.blocks.some((block) => block.type === type))
    )
      return;
    const id = `b-${crypto.randomUUID()}`;
    const definition = brandPageBlocks[type];
    const base = {
      id,
      type,
      layout: definition.layouts[0],
      content: { source: definition.source },
      ...(type === 'campaign-video' && { video: {} }),
      ...(type === 'shop-look' && { look: { ratio: '4:5', align: 'center', pins: [] } }),
      ...(type === 'custom-section' && { custom: emptySection() }),
    };
    const block =
      type === 'hero'
        ? {
            ...campaignFromLegacy(base),
            layout: 'typographic',
            campaign: { heading: 'brand' as const },
          }
        : type === 'story'
          ? { ...base, layout: 'split' }
          : base;
    const blocks = config.blocks.slice();
    blocks.splice(rows.slice(0, insertIndex).filter((row) => row.block).length, 0, block);
    setUndo(undefined);
    insertPosition(id);
    editConfig({
      ...config,
      blocks,
      schema_version:
        config.schema_version >= 3
          ? config.schema_version
          : type === 'story'
            ? 3
            : type === 'contacts'
              ? config.schema_version
              : 2,
    });
    setInsertAt(undefined);
    selectBlock(id);
    focusBlockControl(id);
  }
  function duplicate(block: BrandPageBlock) {
    if (config.blocks.length >= 20 || uploads > 0 || block.content.source !== 'editorial') return;
    const copy = { ...structuredClone(block), id: `b-${crypto.randomUUID()}` };
    const blocks = config.blocks.slice();
    blocks.splice(blocks.indexOf(block) + 1, 0, copy);
    setUndo(undefined);
    insertPosition(copy.id, ids.indexOf(block.id) + 1);
    editConfig({ ...config, blocks });
    selectBlock(copy.id);
    focusBlockControl(copy.id);
  }
  function removeBlock(id: string) {
    const block = config.blocks.find((item) => item.id === id);
    if (uploads > 0 || (block && !removable(block))) return;
    const remaining = ids.filter((item) => item !== id);
    if (sectionMode) setPlacements(placementsFor(remaining));
    if (block) {
      const blocks = config.blocks.filter((item) => item.id !== id);
      const i = config.blocks.indexOf(block);
      setUndo({
        before: config,
        after: blocks,
        deletion: { index: ids.indexOf(id), previous: blocks[i - 1]?.id, next: blocks[i]?.id },
      });
      editConfig({
        ...config,
        blocks,
        phone_layout: config.phone_layout && {
          ...config.phone_layout,
          block_ids: config.phone_layout.block_ids.filter((item) => item !== id),
        },
        schema_version:
          block.type === 'story' && config.schema_version < 3
            ? 3
            : block.type === 'contacts' && config.schema_version < 3 && blocks.length === 2
              ? 3
              : config.schema_version,
      });
    } else if (sectionMode) {
      setUndo(undefined);
      if (id === sectionID) setSection(undefined);
      if (id === videoID) setLocalVideo(undefined);
      if (id === lookID) setLook(undefined);
      if (id === collectionID) setCollection(undefined);
    }
    const next = remaining[Math.min(ids.indexOf(id), remaining.length - 1)];
    if (id === highlight) selectBlock(next, 'properties', false);
    focusBlockControl(next);
  }
  function removable(block: BrandPageBlock) {
    return (
      block.type === 'story' ||
      block.type === 'campaign-video' ||
      block.type === 'shop-look' ||
      block.type === 'custom-section' ||
      block.type === 'collection' ||
      block.type === 'contacts' ||
      (identity && block.type === 'hero') ||
      block.content.source === 'editorial'
    );
  }
  function upgradeDraft() {
    editConfig((current) => ({
      ...current,
      schema_version: 4,
      blocks: current.blocks.map((block) =>
        block.type === 'hero' ? campaignFromLegacy(block) : block,
      ),
    }));
  }
  function move(index: number, destination: number, trigger?: HTMLElement) {
    if (
      uploads > 0 ||
      index < 0 ||
      index === destination ||
      destination < 0 ||
      destination >= rows.length
    )
      return;
    const order = rows.slice();
    const [moved] = order.splice(index, 1);
    order.splice(destination, 0, moved);
    const blocks = order.flatMap((row) => (row.block ? [row.block] : []));
    if (sectionMode) setPlacements(placementsFor(order.map((row) => row.id)));
    if (separate) {
      changePhone({ mode: 'separate', block_ids: order.map((row) => row.id) });
    } else if (blocks.some((item, i) => item !== config.blocks[i])) {
      setUndo({ before: config, after: blocks });
      editConfig({ ...config, blocks });
    }
    if (sectionMode) setJump({ id: moved.id });
    if (trigger)
      requestAnimationFrame(() => {
        if (!trigger.isConnected) return;
        if (trigger.matches(':disabled'))
          document.getElementById(`studio-select-${moved.id}`)?.focus();
        else trigger.focus();
      });
  }
  const idle = !uploads && !action.busy && !writeLimited && !conflict;
  const starterOptions = {
    config,
    saved,
    recovered: !!recovered,
    blocked: !idle
      ? 'Дождитесь завершения текущего действия.'
      : section || collection || look || localVideo
        ? 'Сначала завершите изменения страницы.'
        : '',
  };
  const offerStarter = !sectionMode && !starterDismissed && !starterTemplateReason(starterOptions);
  function applyStarter(template: StarterTemplate) {
    if (uploadCounter.current || pendingWrite.current) return;
    const next = planStarterTemplate(template, starterOptions).create?.();
    if (!next) return;
    setUndo({ before: config, after: next.blocks });
    editConfig(next);
    setTemplatePicker(false);
    setInsertAt(undefined);
    selectBlock(next.blocks[0].id);
    focusBlockControl(next.blocks[0].id);
  }
  const saveReady = idle && validConfig && (dirty || !saved.revision);
  const publishReady =
    idle &&
    validConfig &&
    canPublish &&
    !incomplete &&
    !missingVideo &&
    !phoneMissing.length &&
    !dirty &&
    !!saved.revision &&
    !isPublished;

  function save(publish: boolean) {
    if (publish ? !publishReady : !saveReady) return;
    if (uploadCounter.current || pendingWrite.current) return;
    const controller = new AbortController();
    pendingWrite.current = controller;
    const signal = controller.signal;
    const sent = config;
    const expected = publish ? saved.draft : sent;
    const revision = saved.revision;
    void action.run(async () => {
      try {
        let state: BrandPageEditorState;
        try {
          state = publish
            ? await api.publishBrandPage(brand.id, revision, signal)
            : await api.saveBrandPage(brand.id, revision, sent, signal);
        } catch (error) {
          if (signal.aborted) return;
          if (outfit?.pins.length && error instanceof ApiError && error.status === 400)
            void outfitProducts.reload();
          if (!(error instanceof ApiError) || ![0, 409, 502, 503, 504, 500].includes(error.status))
            throw error;
          state = await api.brandPageEditor(brand.id, signal);
          if (signal.aborted) return;
          const snapshot = publish ? state.published : state.draft;
          const committed = publish ? (state.published_revision ?? 0) : state.revision;
          if (
            !snapshot ||
            committed <= revision ||
            pageFingerprint(snapshot) !== pageFingerprint(expected)
          ) {
            if (state.revision === revision) throw error;
            setConflict(true);
            throw new Error(
              'Оформление изменилось в другой сессии. Ваши правки пока сохранены в этой вкладке.',
            );
          }
        }
        if (signal.aborted) return;
        if (!publish && outfit?.pins.length) void outfitProducts.reload();
        setSaved(state);
        setConfig((current) => (current === sent ? state.draft : current));
        setConflict(false);
        if (!publish) toast('Черновик сохранён');
      } catch (error) {
        if (!signal.aborted) throw error;
      } finally {
        if (pendingWrite.current === controller) pendingWrite.current = null;
      }
    });
  }
  function reloadDraft() {
    confirmDiscard(() => {
      if (uploadCounter.current || pendingWrite.current) return;
      const controller = new AbortController();
      pendingWrite.current = controller;
      const version = editVersion.current;
      void action.run(async () => {
        try {
          const state = await api.brandPageEditor(brand.id, controller.signal);
          if (controller.signal.aborted) return;
          if (editVersion.current !== version) {
            throw new Error(
              'Во время загрузки появились новые правки. Черновик в этой вкладке сохранён.',
            );
          }
          setSaved(state);
          setConfig(state.draft);
          setConflict(false);
        } catch (error) {
          if (!controller.signal.aborted) throw error;
        } finally {
          if (pendingWrite.current === controller) pendingWrite.current = null;
        }
      });
    });
  }

  const selectedBlock =
    config.blocks.find(
      (block) => block.id === (separate && !ids.includes(highlight) ? ids[0] : highlight),
    ) || config.blocks[0];
  const selectedID = editingLocal ? highlight : selectedBlock.id;
  const block = selectedBlock;
  const definition = brandPageBlocks[block.type];
  const blockLabel = `блок ${ids.indexOf(block.id) + 1}, ${definition.label}${block.content.title ? ', ' + block.content.title : ''}`;
  const addable = [
    ...(!sectionMode && videoAllowed && !video ? ['campaign-video' as const] : []),
    ...(!sectionMode && lookAllowed && !outfit ? ['shop-look' as const] : []),
    ...(!sectionMode && customAllowed && !hasCustom ? ['custom-section' as const] : []),
    ...(!sectionMode && canAddCollection && !hasSelection ? ['collection' as const] : []),
    ...(identity && !hasHero ? ['hero' as const] : []),
    ...editorialBlocks,
    ...(!config.blocks.some((item) => item.type === 'story') ? ['story' as const] : []),
    ...(!config.blocks.some((item) => item.type === 'contacts') ? ['contacts' as const] : []),
  ];
  function startCrop(target: CropTarget) {
    setCropTarget(target);
    setDevice(target.device);
    setPane('canvas');
    setJump({ id: target.blockID });
  }
  function updateCrop(target: CropTarget, value: BrandPageCrop) {
    editConfig((current) => ({
      ...current,
      blocks: current.blocks.map((item) => {
        if (item.id !== target.blockID) return item;
        if (item.campaign) {
          const field = target.device === 'mobile' ? 'mobile_crop' : 'desktop_crop';
          return { ...item, campaign: { ...item.campaign, [field]: value } };
        }
        const field = target.device === 'mobile' ? 'mobile_crop' : 'crop';
        return {
          ...item,
          content: {
            ...item.content,
            images: item.content.images?.map((image, index) =>
              index === target.index ? { ...image, [field]: value } : image,
            ),
          },
        };
      }),
    }));
  }
  const activeCrop =
    !fullscreen && cropTarget && cropTarget.blockID === block.id && cropTarget.device === device
      ? cropTarget
      : undefined;
  const cropImage =
    activeCrop?.index !== undefined ? block.content.images?.[activeCrop.index] : undefined;
  const desktopCrop = block.campaign?.desktop_crop ?? cropImage?.crop;
  const cropPoint = (device === 'mobile'
    ? (block.campaign?.mobile_crop ?? cropImage?.mobile_crop ?? desktopCrop)
    : desktopCrop) ?? { x: 0.5, y: 0.5 };
  function openProperties() {
    setCollapsed(undefined);
    setStylePanel(false);
    setPane('properties');
  }
  function openStyle() {
    setStylePanel(true);
    setCollapsed(undefined);
    setPane('style');
  }
  function openStructure() {
    setCollapsed(undefined);
    setPane('structure');
    const trigger = previewTrigger.current;
    previewTrigger.current = null;
    if (pane === 'canvas' && trigger?.isConnected)
      requestAnimationFrame(() => trigger.focus({ preventScroll: true }));
  }
  function focusPaneControl(primary: string, fallback: string) {
    requestAnimationFrame(() => {
      const button = document.getElementById(primary);
      (button?.getClientRects().length ? button : document.getElementById(fallback))?.focus({
        preventScroll: true,
      });
    });
  }
  const layoutTip = phoneMode && !independent && !tipDismissed && (
    <div className="layout-tip">
      <p role="status">
        Сейчас мобильный предпросмотр. Чтобы настроить телефон отдельно, выберите режим “Отдельно
        для телефона” в настройках макета.
      </p>
      {phone && (
        <button
          type="button"
          onClick={() => {
            setTipDismissed(true);
            openProperties();
            requestAnimationFrame(() => layoutControl.current?.focus());
          }}
        >
          К настройкам макета
        </button>
      )}
      <button
        type="button"
        aria-label="Закрыть подсказку"
        onClick={() => {
          setTipDismissed(true);
          phoneButton.current?.focus();
        }}
      >
        ×
      </button>
    </div>
  );
  const layoutChoice = (
    <div className="layout-choice">
      <div role="radiogroup" aria-label="Макет">
        <span>Макет:</span>
        <div className="layout-modes">
          <label>
            <input
              type="radio"
              disabled={!idle}
              name={previewID + '-layout'}
              checked={!independent}
              onChange={() => chooseLayout(false)}
            />
            Общий
          </label>
          <label>
            <input
              ref={layoutControl}
              type="radio"
              disabled={!idle}
              name={previewID + '-layout'}
              checked={independent}
              onChange={() => chooseLayout(true)}
            />
            Отдельно для телефона
          </label>
        </div>
      </div>
      {phoneLayout && !independent && <small role="status">Отдельный макет можно вернуть</small>}
      {!phone && layoutTip}
    </div>
  );
  const studioTitle = 'Студия бренда ' + brand.name;
  const identityAndExit = (
    <>
      <div className="studio-workspace__identity">
        <HeaderWordmark />
        <div>
          <h1 title={studioTitle}>{studioTitle}</h1>
          {brand.status !== 'active' && <span>Бренд скрыт</span>}
        </div>
      </div>
      <Link to={`/studio/brands/${brand.id}`} className="studio-return">
        <Icon name="back" size={16} />
        Вернуться в кабинет
      </Link>
    </>
  );
  if (offerStarter)
    return (
      <section className="brand-builder studio-workspace studio-start">
        <header className="studio-workspace__toolbar">{identityAndExit}</header>
        <div className="studio-start-body">
          <div className="studio-starter-prompt">
            <h2>С чего начнём?</h2>
            <Button onClick={() => setTemplatePicker(true)}>Выбрать шаблон</Button>
            <Button variant="outline" onClick={() => setStarterDismissed(true)}>
              Начать с пустой
            </Button>
          </div>
        </div>
        {templatePicker && (
          <StarterTemplatePicker
            brand={brand}
            {...starterOptions}
            products={products}
            apply={applyStarter}
            close={() => setTemplatePicker(false)}
          />
        )}
      </section>
    );
  return (
    <section
      className="brand-builder studio-workspace"
      data-phone-layout={!sectionMode || undefined}
    >
      {starting && (
        <StudioDialog title="Отдельный макет для телефона" close={() => finishStart()}>
          <div className="layout-start">
            <p>
              Пустой макет затронет только черновик телефона. Версия компьютера останется прежней.
            </p>
            <p>Тексты и фото останутся общими. Витрина изменится после публикации.</p>
            <Button onClick={() => finishStart('copy')}>Начать с версии компьютера</Button>
            <Button variant="outline" onClick={() => finishStart('blank')}>
              Начать с пустого макета
            </Button>
            <Button variant="ghost" onClick={() => finishStart()}>
              Отмена
            </Button>
          </div>
        </StudioDialog>
      )}
      <header className="studio-workspace__toolbar">
        {identityAndExit}
        <div className="studio-workspace__status" aria-live="polite">
          {sectionMode && <strong>Локальный прототип</strong>}
          {action.busy ? (
            <span>Обновляем оформление…</span>
          ) : (
            !showPublished && (
              <span>
                {dirty
                  ? 'Есть несохранённые правки.'
                  : saved.revision
                    ? 'Черновик сохранён. Витрина не изменилась'
                    : 'Оформление ещё не опубликовано.'}
              </span>
            )
          )}
        </div>
        <div className="studio-workspace__writes">
          {(!phone || dirty) && (
            <Button key="save" onClick={() => save(false)} disabled={!saveReady}>
              {phone ? 'Сохранить' : 'Сохранить черновик'}
            </Button>
          )}
          {showPublished ? (
            <span className="studio-published" role="status">
              Опубликовано
            </span>
          ) : (
            canPublish &&
            (!phone || publishReady) && (
              <Button
                key="publish"
                variant="outline"
                onClick={() => save(true)}
                disabled={!publishReady}
              >
                {phone ? 'Опубликовать' : 'Опубликовать оформление'}
              </Button>
            )
          )}
        </div>
      </header>
      <div className="studio-workspace__messages">
        <Notice error>{action.error}</Notice>
        {phoneMissing.length > 0 && (
          <Notice>
            Для публикации добавьте на телефон: {phoneMissing.join(', ')}. Можно сохранить черновик.
          </Notice>
        )}
        {missingVideo && (
          <Notice>
            Видео кампании · Для публикации нужны видео и обложка. Можно сохранить черновик.
          </Notice>
        )}
        {incomplete && (
          <Notice>Образ с фото · {incomplete}. До этого можно сохранить только черновик.</Notice>
        )}
        {recovered && dirty && !action.error && (
          <Notice>Несохранённые правки восстановлены после повторного входа.</Notice>
        )}
        {uploads > 0 && (
          <p role="status">Загружаем фотографии. Сохранение станет доступно после загрузки.</p>
        )}
        {!validConfig && paletteValid && (
          <Notice>Заполните обязательные фотографии и текст в новых блоках.</Notice>
        )}
        {conflict && (
          <Button
            variant="outline"
            onClick={reloadDraft}
            loading={action.busy}
            disabled={uploads > 0}
          >
            Загрузить актуальный черновик
          </Button>
        )}
      </div>
      <div className="studio-workspace__grid" data-pane={sidebar}>
        <nav className="studio-workspace__panels" aria-label="Панели редактора">
          <Button
            id={previewID + '-structure-tab'}
            variant="ghost"
            aria-pressed={sidebar === 'structure'}
            onClick={openStructure}
          >
            Структура
          </Button>
          <Button
            id={previewID + '-canvas-tab'}
            className="brand-builder__switch"
            variant="ghost"
            aria-controls={previewID}
            aria-pressed={pane === 'canvas'}
            onClick={() => setPane('canvas')}
          >
            Холст
          </Button>
          <Button
            id={previewID + '-properties-tab'}
            variant="ghost"
            aria-pressed={pane === 'properties' || pane === 'style'}
            onClick={openProperties}
          >
            Настройки
          </Button>
        </nav>

        <aside className="studio-pane studio-structure" aria-label="Структура страницы">
          <div className="studio-pane__heading">
            <h3>Блоки</h3>
            <span>
              {sectionMode
                ? 'Всего ' + rows.length
                : rows.length + ' / ' + (config.schema_version === 1 ? 4 : 20)}
            </span>
            <Button
              variant="ghost"
              id={previewID + '-collapse-structure'}
              aria-label="Свернуть структуру"
              onClick={() => {
                setCollapsed('structure');
                setPane('canvas');
                focusPaneControl(previewID + '-expand-structure', previewID + '-structure-tab');
              }}
            >
              −
            </Button>
          </div>
          {separate && (
            <PhoneLayoutControls config={config} disabled={!idle} change={changePhone} />
          )}
          {!separate && canUpgrade && (
            <>
              <p className="field__hint">
                Новое оформление обновляет только черновик. Для прежнего Hero выберите редакционное
                фото, типографическую обложку или удалите обложку перед сохранением.
              </p>
              <Button
                variant="outline"
                disabled={uploads > 0 || action.busy || conflict}
                onClick={upgradeDraft}
              >
                Обновить черновик до V4
              </Button>
            </>
          )}
          {!separate && canUpgradeStyle && (
            <Button
              variant="outline"
              disabled={uploads > 0 || action.busy || conflict}
              onClick={() => editConfig((current) => ({ ...current, schema_version: 5 }))}
            >
              Обновить черновик до V5
            </Button>
          )}
          {writeLimited && (
            <Notice>
              Запись этой версии временно отключена. Опубликованная страница доступна.
            </Notice>
          )}

          {!separate && (
            <Button
              variant="outline"
              ref={libraryButton}
              disabled={config.blocks.length >= 20 || uploads > 0}
              onClick={() =>
                setInsertAt(
                  sectionMode && !section && !collection && !look && localVideo === undefined
                    ? 'start'
                    : selectedID,
                )
              }
            >
              Добавить блок
            </Button>
          )}
          {!separate && undo?.after === config.blocks && (
            <Button
              variant="ghost"
              onClick={() => {
                editConfig({
                  ...config,
                  schema_version: undo.before.schema_version,
                  blocks: undo.before.blocks,
                  phone_layout: undo.before.phone_layout,
                });
                // Keep the original slot within the current gap between ordinary neighbors.
                const gap = undo.deletion;
                if (sectionMode && gap) {
                  const start = gap.previous ? ids.indexOf(gap.previous) + 1 : 0;
                  const end = gap.next ? ids.indexOf(gap.next) : ids.length;
                  const at = Math.max(start, Math.min(gap.index, end));
                  setPlacements(
                    placements.map((p) => (p.index >= at ? { ...p, index: p.index + 1 } : p)),
                  );
                }
                setUndo(undefined);
              }}
            >
              Отменить последнее действие
            </Button>
          )}
          <ol className="brand-builder__blocks studio-outline">
            {rows.map((item, index) => {
              const label = `блок ${index + 1}, ${item.name}${item.block?.content.title ? ', ' + item.block.content.title : ''}`;
              return (
                <li
                  key={item.id}
                  data-editor-id={item.id}
                  data-editor-block={item.block?.type ?? item.id}
                  data-active={item.id === selectedID}
                  data-drop={dropTarget === item.id}
                  onDragOver={(event) => {
                    if (dragging) {
                      event.preventDefault();
                      setDropTarget(item.id);
                    }
                  }}
                  onDrop={(event) => {
                    if (!dragging) return;
                    event.preventDefault();
                    move(ids.indexOf(dragging), index);
                    setDragging(undefined);
                    setDropTarget(undefined);
                  }}
                >
                  <div className="studio-outline__row">
                    <span
                      className="studio-outline__drag"
                      title="Перетащить блок"
                      aria-hidden="true"
                      draggable={uploads === 0}
                      onDragStart={(event) => {
                        event.dataTransfer.effectAllowed = 'move';
                        event.dataTransfer.setData('text/plain', item.id);
                        setDragging(item.id);
                      }}
                      onDragEnd={() => {
                        setDragging(undefined);
                        setDropTarget(undefined);
                      }}
                    >
                      ⠿
                    </span>
                    <button
                      id={`studio-select-${item.id}`}
                      type="button"
                      className="studio-outline__select"
                      aria-label={`Настроить ${label}`}
                      aria-current={item.id === selectedID ? 'true' : undefined}
                      onClick={() => {
                        selectBlock(item.id);
                        requestAnimationFrame(() => inspectorTitle.current?.focus());
                      }}
                    >
                      <BlockDiagram type={item.diagram} />
                      <span>
                        <strong>{item.title}</strong>
                        {item.detail && <small>{item.detail}</small>}
                      </span>
                    </button>
                    <details className="studio-outline__menu">
                      <summary aria-label={`Действия: ${label}`} title="Действия блока">
                        ⋯
                      </summary>
                      <div className="studio-outline__actions">
                        <Button
                          variant="ghost"
                          data-move="up"
                          disabled={index === 0 || uploads > 0}
                          aria-label={`Переместить ${label} выше`}
                          onClick={(event) => move(index, index - 1, event.currentTarget)}
                        >
                          ↑
                        </Button>
                        <Button
                          variant="ghost"
                          data-move="down"
                          disabled={index === rows.length - 1 || uploads > 0}
                          aria-label={`Переместить ${label} ниже`}
                          onClick={(event) => move(index, index + 1, event.currentTarget)}
                        >
                          ↓
                        </Button>
                        <Button
                          variant="ghost"
                          onClick={(event) => {
                            previewTrigger.current = event.currentTarget;
                            selectBlock(item.id, 'canvas');
                          }}
                          aria-label={`Открыть ${label} в предпросмотре`}
                        >
                          На холсте
                        </Button>
                        {separate ? (
                          <Button
                            variant="ghost"
                            disabled={!idle}
                            aria-label={`Убрать с телефона: ${label}`}
                            onClick={() =>
                              changePhone({
                                mode: 'separate',
                                block_ids: ids.filter((id) => id !== item.id),
                              })
                            }
                          >
                            Убрать с телефона
                          </Button>
                        ) : (
                          (!item.block || removable(item.block)) && (
                            <Button
                              variant="ghost"
                              disabled={uploads > 0}
                              aria-label={`Удалить ${label}`}
                              onClick={() => removeBlock(item.id)}
                            >
                              Удалить
                            </Button>
                          )
                        )}
                      </div>
                    </details>
                  </div>
                </li>
              );
            })}
          </ol>
        </aside>
        <dialog
          ref={canvas}
          open
          role={fullscreen ? 'dialog' : 'region'}
          className="studio-canvas"
          id={previewID}
          aria-labelledby={previewID + '-title'}
          onCancel={(event) => {
            event.preventDefault();
            closePreview();
          }}
        >
          <div className="studio-pane__heading">
            {!sectionMode && !fullscreen && !phone && layoutChoice}
            <h3 hidden={!sectionMode && !fullscreen} id={previewID + '-title'} tabIndex={-1}>
              {fullscreen ? 'Предпросмотр витрины' : 'Холст'}
            </h3>
            {!fullscreen && (
              <div className="studio-workspace__tools">
                <div
                  className={!sectionMode ? 'layout-size' : undefined}
                  style={!sectionMode ? undefined : { display: 'contents' }}
                >
                  {!sectionMode && <span className="layout-preview-label">Предпросмотр</span>}
                  <div role="group" aria-label="Размер предпросмотра" className="studio-segments">
                    <Button
                      variant="ghost"
                      aria-pressed={device === 'desktop'}
                      onClick={() => setDevice('desktop')}
                    >
                      Компьютер
                    </Button>
                    <Button
                      variant="ghost"
                      aria-pressed={device === 'mobile'}
                      ref={phoneButton}
                      onClick={() => setDevice('mobile')}
                    >
                      Телефон
                    </Button>
                  </div>
                </div>
                <Button
                  variant="ghost"
                  ref={fullscreenButton}
                  onClick={showFullscreen}
                  aria-label="На весь экран"
                >
                  <span className="studio-fullscreen-label">На весь экран</span>
                  <span aria-hidden="true" className="studio-fullscreen-icon">
                    ⤢
                  </span>
                </Button>
              </div>
            )}
            {!fullscreen && pane === 'canvas' && collapsed && (
              <div className="studio-canvas__pane-buttons">
                {collapsed === 'structure' && (
                  <Button
                    id={previewID + '-expand-structure'}
                    variant="ghost"
                    onClick={() => {
                      setCollapsed(undefined);
                      setPane('structure');
                      focusPaneControl(
                        previewID + '-collapse-structure',
                        previewID + '-structure-tab',
                      );
                    }}
                  >
                    Показать структуру
                  </Button>
                )}
                {collapsed === 'properties' && (
                  <Button
                    id={previewID + '-expand-properties'}
                    variant="ghost"
                    onClick={() => {
                      openProperties();
                      focusPaneControl(
                        previewID + '-collapse-properties',
                        previewID + '-properties-tab',
                      );
                    }}
                  >
                    Показать свойства
                  </Button>
                )}
              </div>
            )}
            {fullscreen && (
              <>
                <div
                  className="studio-segments"
                  role="group"
                  aria-label="Размер полноэкранного предпросмотра"
                >
                  <Button
                    variant="ghost"
                    aria-pressed={device === 'desktop'}
                    onClick={() => setDevice('desktop')}
                  >
                    Компьютер
                  </Button>
                  <Button
                    variant="ghost"
                    aria-pressed={device === 'mobile'}
                    onClick={() => setDevice('mobile')}
                  >
                    Телефон
                  </Button>
                </div>
                <Button variant="outline" onClick={closePreview}>
                  Закрыть предпросмотр
                </Button>
              </>
            )}
          </div>
          {phone && !fullscreen && layoutTip}
          {activeCrop && (
            <div className="studio-crop-bar">
              <span>Перетащите фото в рамке. Для точной настройки используйте ползунки.</span>
              <Button variant="outline" onClick={() => updateCrop(activeCrop, { x: 0.5, y: 0.5 })}>
                По центру
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setCropTarget(undefined);
                  setPane('properties');
                }}
              >
                Готово
              </Button>
            </div>
          )}
          <PreviewViewport
            onCatalogStep={sectionMode ? (step) => setPage((current) => current + step) : undefined}
            overlay={
              !uploads
                ? (doc, scale) => (
                    <>
                      {!fullscreen &&
                        !separate &&
                        config.blocks.some(
                          (item) =>
                            (item.content.images?.length ?? 0) > 1 || photoSlots(item).length > 1,
                        ) && (
                          <PhotoHandles
                            doc={doc}
                            scale={scale}
                            blocks={config.blocks}
                            move={movePhoto}
                          />
                        )}
                      {outfitBlock && ids.includes(outfitBlock.id) && outfit?.photo && (
                        <LookLayer
                          surface={outfitBlock.surface}
                          doc={doc}
                          scale={scale}
                          look={outfit}
                          selected={selectedPin}
                          select={selectPin}
                          products={outfitProducts.data ?? []}
                          change={
                            fullscreen || separate || !lookAllowed
                              ? undefined
                              : (next) => changeBlock({ ...outfitBlock, look: next })
                          }
                        />
                      )}
                      {sectionMode && look?.pins && Object.keys(look.pins).length > 0 && (
                        <PreviewPins
                          doc={doc}
                          scale={scale}
                          pins={look.pins}
                          items={lookItems}
                          active={look.activePin}
                          activate={(activePin) => setLook({ ...look, activePin })}
                        />
                      )}
                      {sectionMode && !fullscreen && (
                        <LocalHandles
                          doc={doc}
                          scale={scale}
                          ids={ids}
                          labels={rows.map((row) => row.name)}
                          move={move}
                          edit={(id) => selectBlock(id)}
                        />
                      )}
                    </>
                  )
                : undefined
            }
            device={device}
            fullscreen={fullscreen}
            focus={jump}
            selectedID={selectedID}
            crop={
              activeCrop && !separate
                ? {
                    target: activeCrop,
                    point: cropPoint,
                    update: (value) => updateCrop(activeCrop, value),
                  }
                : undefined
            }
            onSelect={
              fullscreen
                ? undefined
                : (id) => {
                    const video = sectionMode && id === videoID;
                    selectBlock(id, video ? 'canvas' : 'properties', false);
                    if (!video && matchMedia(compactWorkspace).matches)
                      requestAnimationFrame(() => inspectorTitle.current?.focus());
                  }
            }
            onEscape={fullscreen ? closePreview : undefined}
          >
            <SiteHeader brand={brand} config={config} preview />
            <main>
              {separate && !ids.length && (
                <p style={{ padding: 32 }}>
                  Макет телефона пуст. В «Структуре» добавьте блоки из версии компьютера.
                </p>
              )}
              <BrandPageRenderer
                brand={brand}
                config={config}
                products={products}
                onPage={setPage}
                preview={device}
                selectedID={fullscreen ? undefined : selectedID}
                selectedPin={selectedPin}
                lookProducts={outfitProducts.data ?? []}
                previewSlots={slots}
              />
            </main>
            {identity && <SiteFooter storefront config={config} />}
          </PreviewViewport>
        </dialog>
        <aside
          className="studio-pane studio-properties"
          data-block-properties={(!separate && !stylePanel) || undefined}
          aria-label={!separate && stylePanel ? 'Стиль страницы' : 'Свойства блока'}
        >
          {!sectionMode && phone && layoutChoice}
          {!separate && (
            <div
              className="studio-inspector__views studio-segments"
              role="group"
              aria-label="Режим настроек"
            >
              <Button
                id={previewID + '-properties-inspector'}

                variant="ghost"
                aria-pressed={!stylePanel}
                onClick={openProperties}
              >
                Свойства блока
              </Button>
              <Button
                id={previewID + '-style-inspector'}
                variant="ghost"
                aria-pressed={stylePanel}
                onClick={openStyle}
              >
                Стиль страницы
              </Button>
            </div>
          )}
          <div className="studio-pane__heading">
            <h3 ref={inspectorTitle} tabIndex={-1}>
              {separate && !ids.length
                ? 'Телефон'
                : stylePanel && !separate
                  ? 'Стиль страницы'
                  : editingVideo
                    ? 'Видео кампании'
                    : editingLook
                      ? 'Образ с фото'
                      : editingCollection
                        ? 'Подборка товаров'
                        : editingSection
                          ? 'Своя секция'
                          : definition.label}
            </h3>
            <Button
              variant="ghost"
              id={previewID + '-collapse-properties'}
              aria-label="Свернуть свойства"
              onClick={() => {
                setCollapsed('properties');
                setPane('canvas');
                focusPaneControl(previewID + '-expand-properties', previewID + '-properties-tab');
              }}
            >
              −
            </Button>
          </div>
          {!separate && !stylePanel && !editingLocal && block.type !== 'campaign-video' && (
            <SurfaceControl
              label="Оформление"
              value={block.surface}
              inherited={inheritedSurface(block, config.surface)}
              disabled={writeLimited || action.busy}
              change={(surface) => changeBlock({ ...block, surface })}
            />
          )}
          {separate ? (
            <div className="studio-inspector">
              {!ids.length ? (
                <p>Добавьте блоки в разделе «Структура».</p>
              ) : (
                <>
                  {block.type === 'photo-text' && (
                    <PhoneOrder block={block} change={(next) => changeBlock(next, 3)} />
                  )}
                  <p>Общий контент редактируется в режиме «Компьютер».</p>
                </>
              )}
            </div>
          ) : stylePanel ? (
            <div className="studio-inspector">
              <SurfaceControl
                label="Оформление шапки"
                inherited={config.surface ?? 'standard'}
                value={config.header_surface}
                disabled={writeLimited || action.busy}
                change={(header_surface) =>
                  editConfig((current) => ({ ...current, header_surface }))
                }
              />
              {globalStyle && (
                <LogoIdentitySettings
                  name={brand.name}
                  value={config.logo}
                  change={(logo) => editConfig((current) => ({ ...current, logo }))}
                />
              )}
              {identity && (
                <HeaderSettings
                  value={config.header}
                  change={(header) => editConfig((current) => ({ ...current, header }))}
                />
              )}
              {identity && (
                <TypographySettings
                  value={config.typography}
                  change={(typography) => editConfig((current) => ({ ...current, typography }))}
                />
              )}
              {globalStyle && (
                <GlobalStyleSettings
                  value={config.style}
                  change={(style) => editConfig((current) => ({ ...current, style }))}
                />
              )}
              <div className="brand-builder__palette">
                <h3>Палитра</h3>
                <p className="field__hint">Нажмите на образец, чтобы выбрать цвет.</p>
                {paletteFields.map(([field, label, channel]) => (
                  <div className="field" key={field}>
                    <label className="field__label" htmlFor={paletteID + field}>
                      {label}
                    </label>
                    <div className="brand-builder__color">
                      <input
                        type="color"
                        aria-label={`Выбрать цвет «${label}»`}
                        value={pickerColor(config.appearance[field], palette[channel])}
                        onChange={(event) => changeColor(field, event.currentTarget.value)}
                      />
                      <input
                        id={paletteID + field}
                        placeholder="По умолчанию"
                        value={config.appearance[field]}
                        maxLength={9}
                        onChange={(event) => changeColor(field, event.currentTarget.value)}
                      />
                    </div>
                  </div>
                ))}
                {!paletteValid && <Notice error>Введите HEX-цвет, например #f6f5f1.</Notice>}
                {paletteValid && palette.adjusted && (
                  <Notice>Для читаемости используется контрастный цвет текста или акцента.</Notice>
                )}
              </div>
            </div>
          ) : editingVideo && localVideo !== undefined ? (
            <VideoControls
              value={localVideo}
              change={setLocalVideo}
              remove={() => removeBlock(videoID)}
            />
          ) : editingLook && look ? (
            <CollectionControls
              key={lookID}
              value={look}
              products={choices}
              change={(next) => {
                const pins = { ...look.pins };
                for (const id of look.ids) if (!next.ids.includes(id)) delete pins[id];
                setLook({
                  ...look,
                  ids: next.ids,
                  pins,
                  activePin: look.activePin && pins[look.activePin] ? look.activePin : undefined,
                });
              }}
              remove={() => removeBlock(lookID)}
              photoPicker={
                <>
                  <StudioMediaPicker
                    libraryOnly
                    brandID={brand.id}
                    library={library}
                    current={look.photo}
                    label={look.photo ? 'Заменить фото' : 'Выбрать фото'}
                    disabled={false}
                    choose={(photo) => {
                      if (photo !== look.photo)
                        setLook({ ...look, photo, pins: undefined, activePin: undefined });
                    }}
                  />
                  <Field label="Кадр на телефоне">
                    <select
                      value={look.ratio ?? '4:5'}
                      onChange={(event) => setLook({ ...look, ratio: event.target.value })}
                    >
                      <option>4:5</option>
                      <option>1:1</option>
                      <option>3:2</option>
                    </select>
                  </Field>
                  <Field label="Выравнивание на телефоне">
                    <select
                      value={look.align ?? 'center'}
                      onChange={(event) => setLook({ ...look, align: event.target.value })}
                    >
                      <option value="top">Сверху</option>
                      <option value="center">По центру</option>
                      <option value="bottom">Снизу</option>
                    </select>
                  </Field>
                  {look.photo && (
                    <PinEditor
                      key={look.photo}
                      photo={look.photo}
                      items={lookItems}
                      pins={look.pins ?? {}}
                      change={(pins) => setLook({ ...look, pins, activePin: undefined })}
                    />
                  )}
                </>
              }
            />
          ) : editingCollection && collection ? (
            <CollectionControls
              value={collection}
              products={choices}
              change={setCollection}
              remove={() => removeBlock(collectionID)}
            />
          ) : !editingLocal && block.video ? (
            <CampaignControls
              key={block.id}
              value={block.video}
              brandID={brand.id}
              library={library}
              busy={uploads > 0}
              onStart={startUpload}
              onUpload={registerMedia}
              change={(video) => changeBlock({ ...block, video })}
              remove={() => removeBlock(block.id)}
            />
          ) : !editingLocal && block.look ? (
            <LookControls
              key={block.id + (unavailablePin ? '-unavailable' : '')}
              blockSurface={block.surface}
              value={block.look}
              change={(next) => changeBlock({ ...block, look: next })}
              brandID={brand.id}
              library={library}
              onStart={startUpload}
              onUpload={registerMedia}
              remove={() => removeBlock(block.id)}
            />
          ) : !editingLocal && block.custom ? (
            <SectionControls
              movePhoto={(from, to) => movePhoto(block.id, from, to)}
              blockSurface={block.surface}
              value={block.custom}
              index={ids.indexOf(block.id)}
              count={ids.length - 1}
              moveSection={(destination) => move(ids.indexOf(block.id), destination)}
              change={(custom) => changeBlock({ ...block, custom })}
              library={library}
              brandID={brand.id}
              products={choices}
              remove={() => removeBlock(block.id)}
              upload={{ onStart: startUpload, onUpload: registerMedia }}
            />
          ) : editingSection && section ? (
            <SectionControls
              index={ids.indexOf(sectionID)}
              count={ids.length - 1}
              moveSection={(destination) => move(ids.indexOf(sectionID), destination)}
              value={section}
              change={setSection}
              library={library}
              brandID={brand.id}
              products={choices}
              remove={() => removeBlock(sectionID)}
            />
          ) : (
            <StudioCropContext.Provider value={startCrop}>
              <div className="studio-inspector block-properties" key={block.id}>
                {block.type === 'collection' && (
                  <SelectionControls
                    brandID={brand.id}
                    value={{
                      heading: block.content.title ?? '',
                      ids: block.content.product_ids ?? [],
                    }}
                    change={({ heading, ids }) =>
                      changeBlock({
                        ...block,
                        content: {
                          source: 'brand_selection',
                          ...(heading && { title: heading }),
                          ...(ids.length && { product_ids: ids }),
                        },
                      })
                    }
                    remove={() => removeBlock(block.id)}
                  />
                )}
                {block.type === 'hero' && !identity && (
                  <Field label={`Композиция блока «${definition.label}»`}>
                    <select
                      value={block.layout}
                      onChange={(e) => changeBlock({ ...block, layout: e.target.value })}
                    >
                      {definition.layouts.map((layout) => (
                        <option key={layout} value={layout}>
                          {layouts[layout]}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                {block.type === 'hero' && !identity && (
                  <HeroSize
                    block={block}
                    change={(size) =>
                      changeBlock(
                        { ...block, content: { ...block.content, size } },
                        size ? 2 : undefined,
                      )
                    }
                  />
                )}
                {identity && block.campaign && (
                  <CampaignSettings
                    block={block}
                    campaign={block.campaign}
                    advanced={globalStyle}
                    brandID={brand.id}
                    library={library}
                    saving={action.busy || writeLimited}
                    onUploadStart={startUpload}
                    change={changeBlock}
                    onUpload={registerMedia}
                  />
                )}
                {identity && block.type === 'products' && (
                  <CatalogSettings
                    value={block.catalog}
                    change={(catalog) => changeBlock({ ...block, catalog })}
                  />
                )}
                {(block.type === 'story' || block.content.source === 'editorial') && (
                  <EditorialSettings
                    phonePreview={device === 'mobile'}
                    movePhoto={(from, to) => movePhoto(block.id, from, to)}
                    block={block}
                    spacingFallback={spacingFallback}
                    brandID={brand.id}
                    visualComposition={identity}
                    v5={globalStyle}
                    library={library}
                    blockLabel={blockLabel}
                    onUploadStart={startUpload}
                    saving={action.busy}
                    change={changeBlock}
                    onUpload={registerMedia}
                  />
                )}

                {block.type === 'contacts' && (
                  <p className="field__hint">Ссылки и почта берутся из настроек бренда.</p>
                )}
                {block.type !== 'story' &&
                  block.content.source !== 'editorial' &&
                  block.content.source !== 'campaign' && (
                    <details className="inspector-options">
                      <summary>Отступы и расположение</summary>
                      <CompositionControls
                        block={block}
                        change={(next) => changeBlock(next, 3)}
                        spacingFallback={block.type === 'hero' ? undefined : spacingFallback}
                      />
                    </details>
                  )}
                {globalStyle && (
                  <BlockStyleSettings
                    block={block}
                    global={config.style}
                    change={(style) => changeBlock({ ...block, style })}
                  />
                )}
                <div className="inspector-position">
                  <Field label="Позиция блока">
                    <select
                      value={ids.indexOf(block.id)}
                      disabled={uploads > 0}
                      onChange={(event) =>
                        move(
                          ids.indexOf(block.id),
                          Number(event.currentTarget.value),
                          event.currentTarget,
                        )
                      }
                    >
                      {rows.map((entry, index) => (
                        <option key={entry.id} value={index}>
                          {index + 1}. {entry.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  {block.content.source === 'editorial' && (
                    <Button
                      variant="outline"
                      disabled={config.blocks.length >= 20 || uploads > 0}
                      onClick={() => duplicate(block)}
                    >
                      Дублировать блок
                    </Button>
                  )}
                </div>
              </div>
            </StudioCropContext.Provider>
          )}
        </aside>
      </div>
      {insertAt !== undefined && (
        <BlockLibrary
          drop={sectionMode ? dropStarter() : editorialDrop()}
          addVideo={
            sectionMode && localVideo === undefined
              ? () => {
                  insertPosition(videoID);
                  setLocalVideo({ title: '' });
                  setInsertAt(undefined);
                  selectBlock(videoID);
                  requestAnimationFrame(() => inspectorTitle.current?.focus());
                }
              : undefined
          }
          addLook={
            sectionMode && !look
              ? () => {
                  insertPosition(lookID);
                  setLook({ heading: '', ids: [] });
                  setInsertAt(undefined);
                  selectBlock(lookID);
                  requestAnimationFrame(() => inspectorTitle.current?.focus());
                }
              : undefined
          }
          addCollection={
            sectionMode && !collection && !hasSelection
              ? () => {
                  insertPosition(collectionID);
                  setCollection({ heading: 'Подборка товаров', ids: [] });
                  setInsertAt(undefined);
                  selectBlock(collectionID);
                  requestAnimationFrame(() => inspectorTitle.current?.focus());
                }
              : undefined
          }
          addSection={
            sectionMode && !section
              ? () => {
                  insertPosition(sectionID);
                  setSection(starter(library[0]));
                  setInsertAt(undefined);
                  selectBlock(sectionID);
                  requestAnimationFrame(() => inspectorTitle.current?.focus());
                }
              : undefined
          }
          types={addable}
          positions={rows.map((item) => ({
            id: item.id,
            label: item.block?.content.title || item.name,
          }))}
          position={insertAt}
          setPosition={setInsertAt}
          add={addBlock}
          close={() => {
            setInsertAt(undefined);
            requestAnimationFrame(() => libraryButton.current?.focus());
          }}
        />
      )}
    </section>
  );
}
