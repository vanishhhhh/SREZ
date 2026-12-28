import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../lib/api';
import { useLoad } from '../../lib/hooks';
import { categories, categoryName } from '../../lib/types';
import { errorText, money } from '../../lib/format';
import { applyFilters, filtersFrom, filterNames, countThings } from '../../lib/catalog-query';
import type { CatalogFilters } from '../../lib/catalog-query';
import { Button, Empty, Icon, Field, Notice, PageTitle } from '../../components/ui';
import './catalog.css';
import { ProductCollection, Pagination } from './shared';

function CatalogBusy({ delay = 0, reload }: { delay?: number; reload: () => Promise<void> }) {
  const [waiting, setWaiting] = useState(delay > 0);
  useEffect(() => {
    if (delay <= 0) return;
    // The timer only enables a manual retry. Never poll a saturated catalog.
    const timer = window.setTimeout(() => setWaiting(false), Math.min(delay, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [delay]);
  return (
    <div className="load-error">
      <p role="status">
        {waiting
          ? 'Каталог временно перегружен. Подождите немного.'
          : 'Каталог временно недоступен. Попробуйте ещё раз.'}
      </p>
      <Button variant="outline" disabled={waiting} onClick={reload}>
        Попробовать снова
      </Button>
    </div>
  );
}

function updateSearch(current: URLSearchParams, value: string) {
  const next = new URLSearchParams(current);
  if (value) next.set('q', value);
  else {
    next.delete('q');
    if (next.get('sort') === 'relevance') next.delete('sort');
  }
  next.set('page', '1');
  return next;
}

export function CatalogPage() {
  const [urlParams, setParams] = useSearchParams();
  const params = new URLSearchParams(urlParams);
  const staleRelevance = !params.get('q')?.trim() && params.get('sort') === 'relevance';
  if (staleRelevance) {
    params.delete('q');
    params.delete('sort');
  }
  const key = params.toString();
  useEffect(() => {
    if (staleRelevance) setParams(key, { replace: true });
  }, [key, staleRelevance, setParams]);
  const urlQuery = params.get('q') || '';
  const selectedSort = params.get('sort') || (urlQuery ? 'relevance' : 'recommended');
  const [search, setSearch] = useState(urlQuery);
  const [composing, setComposing] = useState(false);
  const [suggestions, setSuggestions] = useState<
    { id: number; name: string; brand_name?: string }[]
  >([]);
  const [suggestionsError, setSuggestionsError] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const searchValue = search.trim();
  const searchLength = Array.from(searchValue).length;
  const searchError =
    searchLength === 1
      ? 'Введите не менее двух символов.'
      : searchLength > 120
        ? 'Введите не более 120 символов.'
        : searchValue && searchValue.split(/\s+/u).length > 8
          ? 'Введите не более восьми слов.'
          : '';
  const invalidDraft = searchValue !== urlQuery && Boolean(searchError);
  useEffect(() => setSearch(urlQuery), [urlQuery]);
  useEffect(() => {
    if (composing || searchValue === urlQuery || searchError) return;
    const timer = window.setTimeout(() => {
      setParams((current) => updateSearch(current, searchValue), { replace: true });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [searchValue, searchError, urlQuery, composing, setParams]);
  useEffect(() => {
    setSuggestions([]);
    setSuggestionsError(false);
    if (composing || !showSuggestions || searchLength < 2 || searchError) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api
        .productSuggestions(searchValue, controller.signal)
        .then((items) => {
          if (!controller.signal.aborted) setSuggestions(items);
        })
        .catch(() => {
          if (!controller.signal.aborted) setSuggestionsError(true);
        });
    }, 350);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchValue, searchLength, searchError, composing, showSuggestions]);
  function submitSearch(event: FormEvent) {
    event.preventDefault();
    if (composing || searchError) return;
    setParams(updateSearch(params, searchValue));
    setShowSuggestions(false);
  }
  const [filters, setFilters] = useState<CatalogFilters>(() => filtersFrom(params));
  const [filterError, setFilterError] = useState('');
  const [open, setOpen] = useState(false);
  const filterPanel = useRef<HTMLElement>(null);
  const filterToggle = useRef<HTMLButtonElement>(null);
  const firstFilter = useRef<HTMLSelectElement>(null);
  const closeFilters = useCallback(() => {
    setOpen(false);
    filterToggle.current?.focus();
  }, []);
  useEffect(() => {
    if (!open) return;
    firstFilter.current?.focus();
    function escapeFilters(event: KeyboardEvent) {
      const activeElement = document.activeElement;
      if (
        !event.defaultPrevented &&
        event.key === 'Escape' &&
        (filterPanel.current?.contains(activeElement) || activeElement === filterToggle.current)
      ) {
        event.preventDefault();
        closeFilters();
      }
    }
    document.addEventListener('keydown', escapeFilters);
    return () => document.removeEventListener('keydown', escapeFilters);
  }, [open, closeFilters]);
  useEffect(() => {
    setFilters(filtersFrom(new URLSearchParams(key)));
    setFilterError('');
  }, [key]);
  const brands = useLoad((signal) => api.brands(signal), []);
  const feed = useLoad(
    (signal) => {
      if (composing || searchValue !== urlQuery) {
        return new Promise<never>((_, reject) => {
          signal.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        });
      }
      const query = new URLSearchParams(key);
      if (!query.has('limit')) query.set('limit', '12');
      for (const name of ['q', 'sort']) {
        if (query.getAll(name).length === 1 && query.get(name) === '') query.delete(name);
      }
      if (!query.has('sort') && !query.has('q')) query.set('sort', 'recommended');
      return api.products(query, signal);
    },
    [key, searchValue, composing],
  );
  const field = (name: keyof CatalogFilters, value: string) =>
    setFilters((previous) => ({ ...previous, [name]: value }));
  function apply(event: FormEvent) {
    event.preventDefault();
    setFilterError('');
    try {
      const next = applyFilters(filters, params);
      setParams(next, { flushSync: true });
      if (open) closeFilters();
    } catch (err) {
      setFilterError(errorText(err));
    }
  }
  function sort(value: string) {
    const next = new URLSearchParams(params);
    if (value === 'relevance') next.delete('sort');
    else next.set('sort', value);
    next.set('page', '1');
    setParams(next);
  }
  function page(value: number) {
    const next = new URLSearchParams(params);
    next.set('page', String(value));
    setParams(next);
    document.getElementById('catalog-results')?.scrollIntoView({ block: 'start' });
  }
  function reset() {
    setFilters(filtersFrom(new URLSearchParams()));
    setFilterError('');
    const next = new URLSearchParams();
    if (params.has('q')) next.set('q', params.get('q')!);
    setParams(next);
  }
  const active = filterNames.flatMap((name) =>
    params.has(name) ? [[name, params.get(name)!]] : [],
  );
  return (
    <div className="container page catalog-page editorial-products">
      <div className="catalog-masthead">
        <PageTitle title="Каталог" />
        <search className="catalog-search">
          <form action="/catalog" method="get" onSubmit={submitSearch} aria-label="Поиск товаров">
            <label htmlFor="catalog-search" className="sr-only">
              Поиск товаров
            </label>
            <div className="catalog-search__controls">
              <input
                id="catalog-search"
                type="search"
                name="q"
                value={search}
                placeholder="Название, бренд или категория"
                enterKeyHint="search"
                spellCheck={false}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setShowSuggestions(true);
                }}
                onFocus={() => setShowSuggestions(true)}
                onCompositionStart={() => setComposing(true)}
                onCompositionEnd={() => setComposing(false)}
                aria-describedby="catalog-search-hint"
              />
              <Button type="submit">Найти</Button>
            </div>
            <p id="catalog-search-hint" className={searchError ? 'field__hint' : 'sr-only'}>
              {searchError || 'Можно искать по названию, бренду, категории и описанию.'}
            </p>
            {showSuggestions && suggestions.length > 0 && (
              <ul className="catalog-search__suggestions" aria-label="Подсказки поиска">
                {suggestions.map((item) => (
                  <li key={item.id}>
                    <Link to={'/products/' + item.id}>
                      <span>{item.name}</span>
                      {item.brand_name && (
                        <span className="catalog-search__brand">{item.brand_name}</span>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {showSuggestions && suggestionsError && (
              <p className="field__hint">Подсказки недоступны.</p>
            )}
          </form>
        </search>
      </div>
      <div className="catalog-layout">
        <aside
          ref={filterPanel}
          id="catalog-filters"
          className={'catalog-filters ' + (open ? 'catalog-filters--open' : '')}
        >
          <div className="filter-heading">
            <h2>Фильтры</h2>
            {open && (
              <button className="filter-collapse text-button" onClick={closeFilters}>
                Свернуть
              </button>
            )}
            <button className="text-button" onClick={reset}>
              Сбросить
            </button>
          </div>
          <form onSubmit={apply}>
            <Field label="Категория">
              <select
                ref={firstFilter}
                aria-label="Категория"
                value={filters.category}
                onChange={(e) => field('category', e.target.value)}
              >
                <option value="">Все категории</option>
                {categories.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Бренд">
              <select
                aria-label="Бренд"
                disabled={brands.loading}
                value={filters.brand_id}
                onChange={(e) => field('brand_id', e.target.value)}
              >
                <option value="">Все бренды</option>
                {brands.data?.map((brand) => (
                  <option key={brand.id} value={brand.id}>
                    {brand.name}
                  </option>
                ))}
              </select>
            </Field>
            {brands.error && (
              <div className="filter-fetch-error">
                <Notice error>Список брендов недоступен. Остальные фильтры работают.</Notice>
                <Button variant="outline" onClick={brands.reload}>
                  Повторить загрузку брендов
                </Button>
              </div>
            )}
            <div className="field">
              <span className="field__label">Цена, ₽</span>
              <div className="price-fields">
                <input
                  aria-label="Цена от"
                  placeholder="От"
                  inputMode="decimal"
                  value={filters.min}
                  onChange={(e) => field('min', e.target.value)}
                />
                <span>—</span>
                <input
                  aria-label="Цена до"
                  placeholder="До"
                  inputMode="decimal"
                  value={filters.max}
                  onChange={(e) => field('max', e.target.value)}
                />
              </div>
            </div>
            <Field label="Размер" hint="Например: M, One Size, 44 EU">
              <input
                aria-label="Размер"
                value={filters.size}
                maxLength={20}
                placeholder="Любой"
                onChange={(e) => field('size', e.target.value)}
              />
            </Field>
            <Field label="Цвет" hint="Название цвета, указанное брендом">
              <input
                aria-label="Цвет"
                value={filters.color}
                placeholder="Любой"
                onChange={(e) => field('color', e.target.value)}
              />
            </Field>
            <Notice error>{filterError}</Notice>
            <Button type="submit" className="full-width">
              Показать вещи
            </Button>
          </form>
          <p className="filter-note">Размер и цвет учитывают только варианты в наличии.</p>
        </aside>
        <section className="catalog-results" id="catalog-results">
          <div className="catalog-toolbar">
            <span>{feed.data && !feed.loading ? countThings(feed.data.total) : 'Каталог'}</span>
            <div>
              <button
                ref={filterToggle}
                className="filter-toggle text-button"
                onClick={open ? closeFilters : () => setOpen(true)}
                aria-expanded={open}
                aria-controls="catalog-filters"
              >
                Фильтры {active.length ? `(${active.length})` : ''}
              </button>
              <select
                aria-label="Сортировка"
                value={selectedSort}
                onChange={(e) => sort(e.target.value)}
              >
                {urlQuery && <option value="relevance">По релевантности</option>}
                <option value="recommended">Рекомендуем</option>
                <option value="newest">Сначала новые</option>
                <option value="oldest">Сначала ранние</option>
                <option value="price_asc">Цена по возрастанию</option>
                <option value="price_desc">Цена по убыванию</option>
                <option value="id_asc">По порядку</option>
              </select>
            </div>
          </div>
          {active.length > 0 && (
            <div className="active-filters">
              {active.map(([name, value]) => (
                <button
                  key={name}
                  onClick={() => {
                    const next = new URLSearchParams(params);
                    next.delete(name);
                    next.set('page', '1');
                    setParams(next);
                  }}
                >
                  {name === 'category'
                    ? categoryName(value)
                    : name === 'brand_id'
                      ? brands.data?.find((b) => String(b.id) === value)?.name || 'Бренд'
                      : name.includes('price')
                        ? Number.isSafeInteger(Number(value)) && Number(value) >= 0
                          ? `${name === 'min_price' ? 'От' : 'До'} ${money(Number(value))}`
                          : 'Некорректная цена'
                        : value}
                  <Icon name="close" size={12} />
                  <span className="sr-only">Убрать фильтр</span>
                </button>
              ))}
            </div>
          )}
          {invalidDraft ? (
            <p role="status">{searchError}</p>
          ) : feed.errorStatus === 503 ? (
            <CatalogBusy delay={feed.retryAfterMs} reload={feed.reload} />
          ) : (
            <ProductCollection
              {...feed}
              discoverySort={selectedSort}
              discoverySearch={!!urlQuery}
              catalog
              empty={
                <Empty
                  title={
                    feed.data && feed.data.page > feed.data.pages && feed.data.page > 1
                      ? 'На этой странице нет вещей'
                      : 'Пока ничего не нашлось'
                  }
                  action={
                    <Button variant="outline" onClick={reset}>
                      Сбросить фильтры
                    </Button>
                  }
                >
                  {params.has('q')
                    ? 'Попробуйте изменить поисковый запрос или фильтры.'
                    : 'Попробуйте другой размер, цвет или диапазон цены.'}
                </Empty>
              }
            />
          )}
          {feed.errorStatus === 400 && (
            <Button
              variant="outline"
              onClick={() => {
                setFilters(filtersFrom(new URLSearchParams()));
                setFilterError('');
                setSearch('');
                setParams(new URLSearchParams());
              }}
            >
              Сбросить параметры запроса
            </Button>
          )}
          {!feed.loading && feed.data && <Pagination data={feed.data} onPage={page} />}
        </section>
      </div>
    </div>
  );
}
