# Карта HTTP API SREZ

Актуальный реестр маршрутов локального Go backend. Подробные DTO, примеры и инварианты сгруппированы по доменам в документах ниже; исторический `docs/legacy/SPEC.md` не является текущим контрактом.

## Общие правила

- Префикса `/api` в Go нет: его добавляет браузерный transport, Vite/nginx удаляет при proxy. `/media` проксируется без rewrite.
- `B` — Bearer JWT + активная серверная сессия; `O` — active owner, `E` — active owner/editor **конкретного** бренда, дополнительно к B. Роли проверяются в PostgreSQL, не принимаются от клиента.
- `C` — HttpOnly refresh-cookie, точный Origin, CSRF для POST. Auth POST без C всё равно требуют Origin и JSON/source middleware.
- Ошибка JSON: `{"error":"message"}`. Общие ошибки: 400 malformed/лишние поля/ID, 401 отсутствующие/отозванные credentials, 403 Origin/CSRF/роль, 404 неизвестный/чужой объект, 409 conflict, 413 size, 415 Content-Type, 429 limiter, 500/503 инфраструктура. В таблицах указаны дополнительные доменные ограничения; SQL/секреты не выдаются.
- ID положительные int64; размеры/цвета и stock берутся из конкретного варианта. Деньги — целые **копейки**; даты — RFC3339; nullable значения — JSON null, списки — массивы, не null.
- `—` в запросе означает отсутствие тела. `{}` — обязательное пустое JSON-тело; это разные контракты. PATCH принимает только явно разрешённые поля.
- PublicUser: id/username/display_name/avatar_url, без email/hash. Profile добавляет email/email_verified_at/email_verification_required. Доменная документация содержит полные вложенные DTO; пути к ней приведены в каждом разделе.

## Auth и Profile

[Email verification](email-verification.md), [password recovery](account-recovery.md), [security architecture](architecture.md).

| Метод и URL                    | Доступ                  | Запрос                               | Успех / ограничения                                                                                                            |
| ------------------------------ | ----------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| POST /auth/register            | Origin                  | email,username,display_name,password,agreement_accepted,agreement_version | 202 message, resend_after_seconds для всех принятых заявок. Без сессии, данных аккаунта и статуса отправки |
| POST /auth/login               | Origin                  | identifier,password                  | 200 access_token,csrf_token + refresh-cookie; 401 для неизвестного пользователя, неверного пароля и обязательного неподтверждённого email                 |
| POST /auth/verify-email        | Origin                  | token, password для обязательной верификации, username при конфликте | 200 без сессии. 400 при недействительной ссылке. С действующей ссылкой 400 verification password required запрашивает пароль, 409 verification username unavailable позволяет выбрать другое имя. В обоих случаях повторите запрос с тем же токеном                                                                    |
| POST /auth/resend-verification | Origin                  | identifier                           | 202 generic message,retry; неизвестный/verified/cooldown не различаются; 429 IP                                                |
| POST /auth/forgot-password     | Origin                  | email                                | 202 generic message,retry; только verified адрес может получить письмо; 429 IP                                                 |
| POST /auth/reset-password      | Origin                  | token,password                       | 200 message; 400 токен/пароль; отзыв всех сессий и access JWT, без auto-login                                                  |
| GET /auth/csrf                 | C, GET может без Origin | —                                    | 200 csrf_token; не ротирует сессию, 401 нет действующей cookie                                                                 |
| POST /auth/refresh             | C                       | {}                                   | 200 access_token,csrf_token + rotated cookie; 409 одновременная ротация, поздний replay отзывает сессию                        |
| POST /auth/logout              | C                       | {}                                   | 204 + очистка cookie; отзыв сессии и access при следующей проверке                                                             |
| GET /profile                   | B                       | —                                    | 200 Profile                                                                                                                    |
| GET /profile/statistics | B | — | 200 joined_at, days (полные сутки), purchases, favorites, subscriptions. Только текущий пользователь, без кеширования. |
| PATCH /profile                 | B                       | display_name                         | 200 Profile; avatar_url и поля идентичности запрещены                                                                          |

При регистрации обязательны `agreement_accepted: true` и `agreement_version: "2026-12-07"`. Без согласия или при неверной версии сервер возвращает 400. Версия и время принятия сохраняются при создании аккаунта.

JWT только в JS памяти, refresh HttpOnly. No-store; sensitive страницы no-referrer/CSP. Reset и verification — отдельные 256-bit токены, SHA-256, 30 минут, одноразовые; не JWT.

## Публичный каталог

[Параметры, ProductCard и пагинация](catalog-api.md). GET не требует входа.

| Метод и URL       | Запрос                                                                   | Успех / ограничения                                                                |
| ----------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| GET /health       | —                                                                        | 200 {status:"ok"}; состояние процесса, не глубокая проверка БД                     |
| GET /brands       | —                                                                        | 200 Brand[] только active                                                          |
| GET /brands/:slug | —                                                                        | 200 Brand с contacts/appearance/изображениями и опциональным page; 404 inactive/unknown                |
| POST /discovery/events | При выключенном сборе 404. При включённом требуются Origin и JSON, B необязателен. [Схема v1](discovery-analytics.md) | 204, до 20 клиентских событий и 8192 байт, 429/503 при перегрузке |
| GET /products     | category,brand_id,size,color,min_price,max_price,sort,page,limit в query | 200 ProductCard[]; X-Total-Count/X-Page/X-Limit/X-Total-Pages; 400 неверный фильтр |
| GET /products/:id | —                                                                        | 200 Product с colors/images/variants; 404 hidden/draft/inactive brand              |
| GET /projects     | —                                                                        | 200 фиксированный учебный список; legacy совместимость, frontend не использует     |

Фильтры AND, size+color относятся к одной комбинации в наличии. Limit 1–100, default20; sort id_asc/price_asc/price_desc/newest/oldest/recommended/relevance. По умолчанию API сохраняет id_asc или relevance при q. Каталог запрашивает recommended без текста. newest и oldest используют дату первой публикации. Подробности в [контракте каталога](catalog-api.md). Карточка включает preview_image_url, brand_name/slug, is_available, available_colors/sizes и цвета с собственными размерами. Общий размер не заменяет проверку конкретного цвета. Нулевой stock отображается, купить нельзя.

### Список брендов

`GET /brand-directory` доступен гостям. `GET /me/follows` требует Bearer и принимает `view=all|following` (по умолчанию all). Только второй маршрут ограничивает выдачу подписками текущего пользователя при `view=following`. Оба возвращают только активные бренды.

- `q` — необязательная буквальная подстрока имени без учёта регистра. До 100 символов до нормализации, без NUL. Пробелы Unicode White_Space по краям удаляются, внутренние серии заменяются одним ASCII-пробелом. Это включает U+0085, U+00A0 и U+202F. U+FEFF остаётся буквальным символом. Пустая строка снимает фильтр. Точное совпадение идёт первым, далее в подписках действует порядок по дате подписки от новых к старым, затем по ID бренда по возрастанию.
- `page` — от 1 до 1000, по умолчанию 1, по 24 записи. Некорректное кодирование, повтор параметров `q` или `page` и недопустимые значения возвращают 400.
- Ответ содержит `items` (brand, followers, для авторизованного маршрута также following), `total` после фильтрации и `subscriptions` по всем активным подпискам независимо от q (для гостя 0). Кэширование отключено. При исчерпании общего лимита параллельных поисков сервер возвращает 503 и Retry-After.

## Бренды и memberships

[Архитектура/RBAC и DTO](architecture.md). Brand: id,name,slug,description,logo_url,banner_url,status,contacts,appearance, timestamps. Membership содержит публичного участника/роль/статус без email/hash.

Шапка публичной витрины использует `logo_url` из обычного публичного Brand DTO; отдельного API логотипа витрины нет. Предпросмотр получает бренд через существующий manage-маршрут и читает непубличный managed-файл с Bearer. Выбор шапки на клиенте не расширяет доступ к draft или media. Загрузка, замена и удаление логотипа остаются операциями Media API с прежними owner-проверками; `logo_url` не записывается через PATCH бренда. [Отображение и совместимость](brand-page-compositions.md#логотип-в-шапке-витрины).

| Метод и URL                          | Доступ    | JSON                                      | Успех / ограничения                                                              |
| ------------------------------------ | --------- | ----------------------------------------- | -------------------------------------------------------------------------------- |
| POST /brands                         | B         | name,slug                                 | 201 draft Brand + owner в SQL                                                    |
| GET /me/brands                       | B         | —                                         | 200 [{brand,role,grants,permissions}], только свои active                                           |
| GET /me/brand-invitations            | B         | —                                         | 200 свои pending invitations                                                     |
| GET /brands/:id/manage               | active         | —                                         | 200 Brand, включая draft                                                         |
| PATCH /brands/:id                    | O         | name,slug,description,contacts,appearance | 200 Brand; logo_url/banner_url запрещены, contacts/appearance заменяются целиком |
| POST /brands/:id/publish             | O         | {}                                        | 200 Brand; 409 неполные данные                                                   |
| POST /brands/:id/unpublish           | O         | {}                                        | 200 Brand; опубликованные товары теряют публичную доступность                    |
| GET /brands/:id/members              | O         | —                                         | 200 membership DTO[]                                                             |
| POST /brands/:id/invitations         | O         | username, grants?                                  | 201 приглашение существующего пользователя                                       |
| POST /brands/:id/invitations/accept  | адресат B | {}                                        | 200 membership; нельзя принять чужое приглашение                                 |
| POST /brands/:id/invitations/decline | адресат B | {}                                        | 200 membership                                                                   |
| DELETE /brands/:id/members/:user_id  | O         | —                                         | 204; owner отозвать нельзя, editor теряет права на новые операции                |
| GET /brands/:id/products/manage      | E         | —                                         | 200 Product[], включая draft/hidden                                              |

Owner меняет наборы сотрудника через `PUT /brands/:id/members/:user_id/grants` с непустым массивом `grants` из `editor` и `support`. Пропущенный набор при приглашении означает `editor`. Отзыв всего доступа использует прежний DELETE. История сохраняет инициатора и наборы до и после. В JSON поле `role` сохраняет прежний формат, поэтому полномочия определяются по `permissions`, а наборы сотрудника передаются в `grants`. У ожидающих приглашений `permissions` пуст. При переходе на 021 нужно остановить старые backend-процессы. Роль сотрудника в БД меняется на `staff`, чтобы старый бинарник не мог наследовать права Editor через прежнюю проверку.

Внутренний wildcard GET назван :slug из-за Gin routing tree, но private endpoints выше принимают числовой ID. Чужой private ресурс даёт404, owner-only операция для editor —403, конфликт slug/перехода —409. Передача owner не реализована.

## Оформление страницы бренда

| Метод и URL | Доступ | JSON запроса | Успех |
| --- | --- | --- | --- |
| GET /brands/:id/page/manage | E | — | 200 состояние редактора |
| PUT /brands/:id/page/draft | E | `{revision, config}` | 200 сохранённый черновик и новая ревизия |
| POST /brands/:id/page/publish | O | `{revision}` | 200 опубликованный снимок и новая ревизия |

Состояние редактора содержит `draft`, `published`, `revision` и `published_revision`. До первого сохранения GET возвращает стартовый черновик с ревизией 0, а опубликованные поля равны `null`. Для публикации нужен сохранённый черновик. Устаревшая ревизия возвращает 409, некорректная конфигурация 400, тело больше 128 КиБ 413. Маршруты используют действующую JWT-аутентификацию и `Cache-Control: no-store`. Editor может читать и сохранять черновик и загружать editorial media. Публикация, настройки бренда, логотип и баннер требуют Owner. Support без Editor получает 403 на Studio. Владелец приостановленного бренда также получает 403. Чужой бренд и отозванный доступ дают 404.

Публичный `GET /brands/:slug` включает `page` только при наличии опубликованного снимка для активного бренда. Публикация оформления и статус бренда управляются отдельными операциями. [Исходная схема V1 и правила конфигурации](brand-page-builder-phase-1.md#architecture).

## Товары и PVM

[Полные DTO, 13 PVM маршрутов, ошибки и примеры](product-variant-management.md). Все операции требуют E. ProductInput: name,description,price_kopecks,category,materials; при создании также brand_id. Публикация требует active бренда и полного агрегата. Структурные изменения могут потребовать явного hide → edit → publish.

В таблице `P=/products/:id`, `C=P/colors/:color_id`, `V=C/variants/:variant_id`, `I=C/images/:image_id`; подставляются реальные IDs, не буквенные сокращения.

| Метод и URL           | JSON                                        | Успех / ограничения                                                           |
| --------------------- | ------------------------------------------- | ----------------------------------------------------------------------------- |
| POST /products        | brand_id + ProductInput                     | 201 draft Product                                                             |
| PATCH P               | частичный ProductInput, без brand_id/status | 200 Product                                                                   |
| POST P/publish        | {}                                          | 200 Product; 409 неполный агрегат                                             |
| POST P/hide           | {}                                          | 200 Product                                                                   |
| POST P/unpublish      | {}                                          | 200 Product                                                                   |
| POST P/colors         | color                                       | 201 ManagedColor                                                              |
| GET P/colors          | —                                           | 200 ManagedColor[]                                                            |
| PATCH C               | color                                       | 200 ManagedColor                                                              |
| DELETE C              | —                                           | 204; атомарно дочерние данные, не нарушает publication/inventory              |
| POST C/variants       | size,stock,sku                              | 201 ManagedVariant                                                            |
| GET C/variants        | —                                           | 200 ManagedVariant[]                                                          |
| PATCH V               | size/stock/sku                              | 200 ManagedVariant                                                            |
| DELETE V              | —                                           | 204; ограничения резервов/целостности                                         |
| POST C/images         | media_id, position                          | 200 ManagedImage; подтверждение ранее загруженного managed asset              |
| GET C/images          | —                                           | 200 ManagedImage[]                                                            |
| PATCH I               | media_id/position                           | 200 ManagedImage; внешние url отклоняются, привязка managed media проверяется |
| DELETE I              | —                                           | 204; ограничения публикации                                                   |
| POST C/images/reorder | image_ids полного списка                    | 200 ManagedImage[]; атомарная перестановка                                    |

ManagedColor: id,product_id,color,images. ManagedVariant: id,product_color_id,size,stock,sku. ManagedImage: id,product_color_id,url,position, опционально media_id. Stock неотрицателен; размер до20 символов; до10 изображений на цвет. Чужие вложенные ID404; некорректные значения400; дубликаты/нарушение публикации409. Media upload предпочтителен для новых изображений; произвольные приватные S3 URLs не поддерживаются.

## Media

[Полный контракт, проверки содержимого и GC/reconciliation](media-storage.md).

| Метод и URL                       | Доступ                                      | Запрос                                           | Успех / ограничения                                                                        |
| --------------------------------- | ------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| POST /media/uploads               | B + права на target                         | purpose,content_type,size_bytes + target IDs     | 201 {upload,content_url}; target/purpose whitelist                                         |
| PUT /media/uploads/:id/content    | B + права на upload/target                  | raw JPEG/PNG/WebP, Content-Type и Content-Length | 200 upload; финальная нормализация/привязка, 411 без длины, 413 size, 429 обработка занята |
| GET /media/assets/:id/content     | public либо B для доступного private target | —                                                | 200 binary с безопасными MIME/headers; 404 без доступа                                     |
| DELETE /profile/avatar            | B                                           | —                                                | 204                                                                                        |
| DELETE /brands/:id/media/:purpose | O                                           | —                                                | 204; purpose только brand_logo/brand_banner                                                |
| POST /media/uploads/:id/complete  | B                                           | retired                                          | 410; direct S3 flow запрещён                                                               |

Purpose: user_avatar/brand_logo/brand_banner/product_image. Target IDs: brand_id либо product_id/color_id/image_id по назначению. Backend ограничивает размер/декодирование/пиксели, проверяет MIME по содержимому, повторно проверяет RBAC и не выдаёт приватные S3 credentials. Браузер отправляет File через Go, не напрямую в bucket. Legacy HTTPS и managed `/media/assets/:id/content` поддерживаются фронтом; ошибка изображения даёт placeholder.

Для доставки готового файла временная недоступность объектного хранилища возвращает `503` и `Retry-After: 1`. Ответ имеет `Cache-Control: no-store`. Ограничение параллельной доставки возвращает `429` и тот же интервал. Таким образом UI может ограниченно повторить чтение при обоих сбоях.

## Покупатель

[DTO избранного, корзины и заказов, ошибки и конкуренция](buyer-shopping.md). Все маршруты B, владелец только из JWT. Клиентские цены/суммы/owner_id не принимаются.

| Метод и URL                   | JSON                        | Успех / ограничения                                       |
| ----------------------------- | --------------------------- | --------------------------------------------------------- |
| GET /favorites                | —                           | 200 [{product_id,product}], product nullable для скрытого |
| POST /favorites/:product_id   | без тела                    | 204 идемпотентно                                          |
| DELETE /favorites/:product_id | без тела                    | 204 идемпотентно                                          |
| GET /cart                     | —                           | 200 {items,total_kopecks}, серверные availability/цены    |
| POST /cart/items              | product_variant_id,quantity | 200 полная корзина; цвет/размер именно этого варианта     |
| PATCH /cart/items/:id         | quantity                    | 200 полная корзина; неизвестная/чужая404                  |
| DELETE /cart/items/:id        | —                           | 204                                                       |
| POST /orders                  | {}                          | 201 Order, атомарный **неоплаченный резерв на15 минут**   |
| GET /orders                   | —                           | 200 собственная история Order[]                           |
| GET /orders/:id               | —                           | 200 Order со snapshot items/cancel_before; чужой404       |
| POST /orders/:id/cancel       | {}                          | 200 Order; неоплаченный в срок, возврат stock атомарен    |

Корзина ничего не резервирует. При checkout backend повторно проверяет price/stock/publication и рассчитывает сумму. Ошибки availability/stock/transition409, bad quantity400. На истечении сервер переводит заказ и освобождает остатки; frontend только обновляет ответ. Оплаты, доставки и обработки оплаченного заказа нет. При неопределённом POST сначала проверяется история, автоматического повторного checkout нет.

## Вишлисты

[Полные DTO/JSON, лимиты, capability links и криптография](wishlists.md). Личные маршруты B, public GET использует только capability; cookie сама права не даёт.

| Метод и URL                          | JSON                                   | Успех / ограничения                                                |
| ------------------------------------ | -------------------------------------- | ------------------------------------------------------------------ |
| GET /wishlists                       | —                                      | 200 WishlistSummary[] с опциональным preview_urls (до 4 публичных изображений в порядке списка)                                              |
| POST /wishlists                      | title,description                      | 201 Wishlist                                                       |
| GET /wishlists/:id                   | —                                      | 200 Wishlist/items только владельцу                                |
| PATCH /wishlists/:id                 | title/description                      | 200 Wishlist                                                       |
| DELETE /wishlists/:id                | —                                      | 204                                                                |
| POST /wishlists/:id/items            | product_id,product_variant_id nullable | 201 полный Wishlist                                                |
| PATCH /wishlists/:id/items/:item_id  | product_variant_id nullable            | 200 полный Wishlist                                                |
| DELETE /wishlists/:id/items/:item_id | —                                      | 200 оставшийся Wishlist                                            |
| POST /wishlists/:id/items/reorder    | item_ids полного списка                | 200 список,409 stale set                                           |
| POST /wishlists/:id/share            | {}                                     | 200 новая owner share_path; предыдущий capability отозван          |
| DELETE /wishlists/:id/share          | —                                      | 200 private Wishlist, ссылка отозвана                              |
| GET /wishlists/shared/:token         | —                                      | 200 public DTO без владельца/private fields; недоступная ссылка404 |

До20 списков по200 элементов, один product на список. Foreign/hidden объекты не раскрываются, public выдача заново фильтрует hidden products/inactive brands. Hash capability хранится отдельно от encrypted owner recovery; ключ wishlist независим от Auth. URL capability нельзя журналировать; уже прочитанное гостем отозвать из его памяти невозможно.

## Редакционное оформление V2

Существующие маршруты управления оформлением принимают `schema_version: 1 | 2`. Поле `media_ids` в приватном ответе перечисляет готовые фото библиотеки выбранного бренда. Оно отсутствует в публичном Brand. Лимит запроса управления оформлением — 128 КиБ, максимум 20 блоков в V2. В V1 сохраняется набор из 3–4 блоков. Остальные правила ревизии и публикации действуют для обеих версий.

Новые типы V2: `image`, `photo-text`, `horizontal-gallery`, `vertical-gallery`, `editorial-grid` и `text`. Их `content.source` равно `editorial`. Изображение задаёт безопасный integer `media_id`, опциональные `ratio` и `alt`, и нормализованные пары `crop` и `mobile_crop` с `x` и `y` от 0 до 1. Состав, размеры, интервалы и число фото ограничены пресетами соответствующего блока. Текст хранится обычной строкой.

Для загрузки в библиотеку владелец отправляет в `POST /media/uploads` обычный запрос Media Storage с `purpose: "brand_editorial_image"` и `brand_id`, затем передаёт файл в выданный `content_url`. Готовый `media_id` доступен для повторного использования. Публичный `GET /media/assets/:id/content` выдаёт редакционное фото только пока оно находится в опубликованном оформлении активного бренда. Для непубличных фото требуется Bearer владельца.

При проверке файла Media API может вернуть 400 с кодом `unsupported image format`, `image resolution exceeds limit` или `damaged image`, 413 при превышении размера, 429 при занятости обработчика и 409 при заполнении редакционной библиотеки. Причины передаются в существующем поле `error`.

### Композиции V3

`schema_version: 3` использует те же маршруты и ревизии. Блок может содержать `composition` с пресетами `spacing` (`compact`, `default`, `spacious`), `vertical` (`top`, `center`, `bottom`) и `text_width` (`narrow`, `regular`, `wide`). Последние два поля применяются только к соответствующим текстовым блокам. История опциональна и поддерживает одно готовое редакционное фото текущего бренда. Новый пресет `text-first` относится к «Фото + текст», `unequal` и `staggered` относятся к сетке. V1 и V2 сохраняют прежнюю валидацию.

## Заказы бренда

`GET /workspace/brands/:id/orders` возвращает `{orders,next_cursor}`. Параметры:
`limit` (1–50, по умолчанию 20), `cursor`, `number` (точный ID заказа бренда),
`q` (буквальное вхождение в название купленного товара), `from` (включительно) и
`until` (исключительно) в формате YYYY-MM-DD UTC, `lifecycle` и `payment_state`.
Сортировка по дате и ID от новых к старым. Курсор принадлежит одному бренду.
При смене фильтров клиент начинает с первой страницы.

`GET /workspace/brands/:id/orders/:order_id` принимает ID заказа бренда и
возвращает `{order,items,next_item}`. До 100 позиций за запрос.
Если `next_item` положителен, передайте его как `after_item` для следующей страницы.
Медиа необязательно, URL выдаётся только для ещё публично доступного managed asset.

Оба маршрута требуют активного членства и `orders.read`. Чужой заказ скрывается.
Суммы относятся только к позициям своего бренда, в копейках. Lifecycle
(`unpaid`, `paid`, `cancelled`, `expired`) и состояние оплаты общего заказа
(`unpaid`, `pending`, `paid`, `refund_pending`, `partially_refunded`,
`refunded`, `manual_review`) передаются отдельно. Состояние возврата описывает
общий заказ, распределение возврата по брендам не выводится. Профиль покупателя,
общая сумма, суммы возвратов и данные провайдера отсутствуют. `sandbox` обозначает
тестовую сделку. `paid_recorded_at` отражает записанный в заказе момент оплаты.

До применения 022 на общей БД нужно согласовать номера 020–022 и остановить
предыдущие процессы, которые записывают checkout. После добавления составного FK
checkout должен создавать подзаказы в той же транзакции. Backfill сохраняет исторические
ID брендов, включая отсутствующие в каталоге, и останавливается при расхождении
сумм родительского заказа и снимков позиций. Отсутствующий бренд недоступен через Workspace.

Отменённая попытка возврата при неполном возмещении переводит проекцию в
`manual_review`. Активный повтор виден как `refund_pending`, подтверждённое полное
возмещение закрывает прежнюю отменённую попытку в проекции. Явное состояние
`manual_review` платёжной записи требует сверки. Компенсация и суммы бренда остаются
раздельными. При интеграции payment remediation изменения статусов или семантики
сверки нужно проверять совместно с этой проекцией, включая отмену, повтор и полный
возврат после ошибки.

## Снимок доставки и адресные подсказки

`POST /orders` принимает JSON-объект `{delivery:{region,city,street,no_street,house,building,structure,apartment,postal_code,recipient_name,phone,comment}}`.
Для РФ индекс содержит шесть цифр, телефон нормализуется к `+7` и десяти цифрам.
Для адресов без улицы нужен `no_street:true` с пустой либо пропущенной улицей.
Регион, корпус, строение, квартира/офис и комментарий необязательны.
Режим `SREZ_CHECKOUT_DELIVERY_MODE=compatibility` разрешает прежнее тело `{}`.
Режим `strict` требует снимок, а переданный неполный или некорректный снимок
отклоняется в обоих режимах. Успешный ответ и общая история заказов сохраняют
существующий формат. Снимок записывается вместе с заказом и резервами. У старых
заказов снимок может отсутствовать. API редактирования и вывода снимка в Brand Orders нет.

`POST /checkout/address-suggestions` требует bearer и принимает `{kind,query,city_scope?}`.
Для `city` поиск ведётся по населённым пунктам РФ. Для `street` необходим подписанный
`city_scope` для того же пользователя из ответа на поиск города. Ответ
`{suggestions:[{label,city?,region?,city_scope?,street?}]}` содержит до восьми
вариантов. В режиме отключённых подсказок или при отказе провайдера возвращается 503;
при исчерпании бюджета — 429. Checkout и ручной ввод остаются доступны.

DaData включается только при `SREZ_ADDRESS_SUGGESTIONS_ENABLED=true` и непустом
серверном `SREZ_DADATA_API_KEY`. Включение внешнего трафика и обработка реальных ПДн
требуют отдельного согласования. Перед постоянным применением 023 согласовать
нумерацию с цепочкой 020–022 и режим rollout. Production Compose настроен на strict.

Почтовый индекс покупатель вводит вручную. Подсказки города и улицы не
подтверждают индекс конкретного дома. Автоподстановка возможна после отдельной
проверки источника индекса на уровне дома и подтверждения покупателем
([документация DaData](https://dadata.ru/api/suggest/address/)).

Внешнему провайдеру передаётся только поисковый фрагмент города или улицы и,
для улицы, ФИАС-идентификатор населённого пункта. Фильтр отклоняет типичные
форматы телефонов, email и явные контактные маркеры. Имя без маркеров и другие
произвольные персональные сведения могут выглядеть как часть топонима, поэтому
фильтр не гарантирует обнаружение всех случайно вставленных ПДн.

UX backlog. Вынести оформление и адрес на отдельную страницу checkout,
оставив корзину страницей просмотра и редактирования состава заказа.

## Склад бренда · Phase 4A

Чтение доступно с `inventory.read` по префиксу `/workspace/brands/{brandId}/inventory`:

- `GET /variants` возвращает `{items,next_cursor}`. Параметры `q` (часть названия или SKU),
  `low_stock=true|false`, `reconciliation=unreconciled|active`, `limit` (1–50, по
  умолчанию 20), `cursor`. Низким считается доступный остаток до 5 включительно.
- `GET /variants/{variantId}` возвращает вариант. В ответе идентификаторы
  варианта и товара, название, цвет, размер, SKU, `available`, `on_hand`, `held`,
  `allocated`, `version`, `reconciliation` и `low_stock`. Для `unreconciled`
  доступный остаток берётся из каталога, физические количества и версия равны
  `null`.
- `GET /variants/{variantId}/movements` возвращает `{items,next_cursor}` с той же
  пагинацией. История содержит тип, дельты трёх количеств, категорию актёра,
  код причины и время. Внутренние ссылки, идентификаторы актёров, данные
  покупателя и платёжные данные остаются вне ответа.

Склад привязан к бренду. Owner и Editor имеют `inventory.manage`, Support
имеет доступ только на чтение, а совмещённые гранты дают объединение.
`inventory.reconcile` закреплён за Owner. В Phase 4A доступны только GET.
Активация запрещена ограничением БД, включая новые варианты. Числа для
несверенных вариантов не восстанавливаются из истории заказов. Удаление
варианта с записью складского баланса или неразрешённым резервом, включая
возможно неотгруженную аллокацию, возвращает 409. Удаление цвета проверяет все
его варианты в той же транзакции. Товар снимается с публикации или скрывается
через существующий API, отдельного удаления товара сейчас нет.

## Промокоды Brand Workspace · Phase 1

Base path — `/workspace/brands/{brandId}/promocodes`. Все ответы возвращают
`Cache-Control: no-store`. Доступ требует Bearer и актуального активного членства
владельца этого бренда. Разрешения владельца — `promocodes.manage` и
`promocodes.stats.read`. Статистика дополнительно требует `finance.read`.
Гранты Editor и Support сохраняют текущий набор прав.

| Метод | Контракт |
| --- | --- |
| `POST /` | Создаёт выключенную кампанию из `{code,name,terms}`. Требуется один `Idempotency-Key` длиной 16–128 символов из `A–Z a–z 0–9 . _ : -`. Возвращает 201, текущий ресурс и `Location`. Повтор нормализованного запроса владельцем с тем же ключом возвращает тот же ID и текущую ревизию. Тот же ключ с другими данными возвращает 409. |
| `GET /` | Возвращает `{items,next_cursor}`. Поиск `q` по части кода или имени без учёта регистра, фильтры `scope` и `status`, `limit` от 1 до 50 (по умолчанию 20). Передать `next_cursor` как `cursor` для следующей страницы в порядке убывания ID. Пустой cursor в ответе означает последнюю страницу. |
| `GET /{promoId}/stats?from=YYYY-MM-DD&until=YYYY-MM-DD` | Активное членство владельца, `promocodes.stats.read` и `finance.read`. Интервал UTC [from, until), 1–90 дней, по умолчанию 30 дней включая сегодня. |
| `GET /{promoId}` | Возвращает кампанию и `ETag`. |
| `PATCH /{promoId}` | Требует `If-Match`. Принимает `name`, полный объект `terms` или оба поля. Возвращает кампанию с актуальным `ETag`. Код закреплён за кампанией. |
| `PUT /{promoId}/activation` | Требует `If-Match` и `{enabled: true/false}`. Возвращает кампанию с актуальным `ETag`. Повтор состояния с актуальным тегом сохраняет ревизию. |

Статистика возвращает `from`, `until`, `commercial: null` и `demo` (Sandbox).
В `demo` поля `confirmed`, `buyers` и `discount_kopecks` учитывают только consumed
по времени принятой оплаты. Возврат не меняет статистику. Поля `held` и
`remaining` отражают текущую квоту вне диапазона дат. Без лимита остаток равен null.
Dashboard в финансовой сводке и по дням сохраняет `gross_kopecks` до скидки,
добавляет `discount_kopecks` и `net_kopecks` до возвратов. Все три суммы —
десятичные строки в копейках. Общий возврат по брендам не распределяется.

Пример создания

```json
{
  "code": "HELLO-20",
  "name": "Первая покупка",
  "terms": {
    "kind": "percent",
    "basis_points": 2000,
    "scope": "selected_products",
    "product_ids": [123, 124],
    "starts_at": "2027-01-01T10:00:00+03:00",
    "ends_at": "2027-01-15T10:00:00+03:00",
    "total_limit": 40,
    "buyer_limit": 1,
    "min_eligible_kopecks": "350000",
    "first_purchase_only": true
  }
}
```

- Код нормализуется в ASCII uppercase после trim внешних ASCII-пробелов.
  Длина 4–32, допустимы буквы, цифры и дефис после первого символа.
  Глобальная коллизия возвращает нейтральное `409 code unavailable`.
- Для `kind: fixed` передать `fixed_kopecks` вместо `basis_points`. Фиксированная
  скидка и минимум — десятичные строки в копейках. Пропущенный минимум равен нулю,
  пропущенный `first_purchase_only` равен false. `total_limit` и `buyer_limit`
  могут быть null. Остальные явные null, неизвестные и дублируемые ключи
  отклоняются. Максимальный размер тела — 8 КиБ.
- Окно действует с включённым началом и исключённым концом. API отдаёт UTC.
  `all_products` допускает пустой или пропущенный список товаров.
  Для `selected_products` при записи нужен список из 1–200 уникальных ID этого
  бренда. Удаление товара исключает его из live scope. При удалении последнего
  товара scope остаётся `selected_products`, а список становится пустым.
- В ответе есть `enabled`, `brand_status`, `status`, `revision`, UTC timestamps
  и `terms_locked_at`. Расчётные статусы Phase 1 — `disabled`, `scheduled`,
  `active`, `expired`. Они отражают ручное включение, окно и состояние бренда.
  При draft доступны подготовка кампаний и выключение, при active доступно
  включение, при suspended доступны чтение и выключение. Для включения требуется
  непрошедший конец окна и выбранные товары при `selected_products`.
- HTTP 400 используется для недопустимых данных, 401 для отсутствующей сессии, 403 для
  недостаточных полномочий или запрета операции состоянием бренда, 404 для
  отсутствующего или скрытого ресурса, 409 для конфликта кампании, 412 для
  устаревшего `If-Match`, 428 для его отсутствия. Владелец получает 429 и
  `Retry-After` при исчерпании бюджета новых попыток создания.
- Предел — 200 кампаний на бренд за всё время, включая выключенные и истёкшие.
  Каждое десятиминутное окно допускает 10 валидных новых запросов на бренд
  и 25 на владельца суммарно по брендам. Эти стартовые пределы рассчитаны на
  ручное создание кампаний. Они ограничивают массовое занятие общего
  пространства кодов. Окно начинается с первой учтённой попытки. Коллизии
  кода и ошибки привязки товаров учитываются. Успешный replay расхода не создаёт.

Миграция 041_promocode_core добавляет кампании, tenant-связи, append-only аудит, сохранённые
ключи запросов и бюджет создания. В Phase 2 writer первого резерва в той же
транзакции и под brand lock установит `promocodes.terms_locked_at` и повысит
ревизию. После установки маркера PostgreSQL защищает условия и выбор товаров
от правки, а FK каскад удаления каталожного товара продолжает работать.
Продолжение интеграции использует `entities.CalculatePromoDiscount` для
доступных товарных строк. Выбор промо, окно, лимиты и первую покупку проверяет
Commerce use case. В контракте Phase 1 доступны настройки кампаний; расход
квоты и подтверждение оплаты появятся вместе с redemption ledger.

## Commerce V2 · промокоды

Все маршруты требуют Bearer. Цены, gross, discount и net передаются
десятичными строками в копейках. Количества и идентификаторы остаются числами.
V2 возвращает `Cache-Control: no-store`.

| Маршрут | Контракт |
| --- | --- |
| `GET /v2/cart` | Согласованный preview. Возвращает `items`, `brands` по ID, `promocodes`, `quote_token`, `currency` и `block`. Суммы доступны для строки, бренда и заказа. Preview не создаёт hold. |
| `POST /v2/cart/items`, `PATCH/DELETE /v2/cart/items/{id}` | Принимают прежний формат мутации. Возвращают свежий preview, включая сохранённый выбор с причиной, если код перестал подходить. |
| `PUT /v2/cart/promocodes` | Принимает `{code,replace_promocode_id?}`. При замене передать ID текущего промокода бренда. Неприменимый новый код возвращает нейтральный 409 и сохраняет прежний выбор. |
| `DELETE /v2/cart/promocodes/{brandId}` | Удаляет выбор своего покупателя у этого бренда. Повтор безопасен. |
| `POST /v2/orders` | Принимает `{delivery?,quote_token}` и обязательный `Idempotency-Key`. Checkout повторно рассчитывает корзину под блокировками. При изменении или блокировке возвращает 409 `quote_changed` и новый `quote`. Тот же ключ и исходное тело после коммита возвращают тот же ID заказа, в том числе после истечения quote. |
| `GET /v2/orders`, `GET /v2/orders/{id}`, `POST /v2/orders/{id}/cancel` | Возвращают текущий lifecycle и исторические суммы заказа, позиций и брендов. Код берётся из исторического снимка. У позиции может быть image_url только для ещё публичного снимка фотографии на момент покупки. Недоступные фотографии не заменяются текущими. |
| `GET /v2/workspace/brands/{id}/orders`, `GET /v2/workspace/brands/{id}/orders/{orderId}` | Существующие filters/cursor и правила `orders.read`. Суммы собственного BrandOrder выводятся из снимков. Код видит владелец, суммы других брендов и разбивка общего возврата отсутствуют. |

Срок quote — пять минут. Причины сохранённого выбора включают выключение,
начало/окончание срока, отсутствие подходящих позиций, невыполненный минимум,
нулевую скидку, исчерпание лимита и недоступность первой покупки.
Успешная запись резервирует склад и промокоды в одной PostgreSQL-транзакции.
Повторная попытка оплаты сохраняет hold. Принятая оплата переводит его в
consumed, а терминальный переход неоплаченного заказа — в released.
Возврат использует сумму общего net-платежа и не восстанавливает квоту.

Legacy продолжает обслуживать данные без скидок. При выбранном промокоде
или discounted представлении legacy возвращает 409
`cart_pricing_version_required`. Legacy checkout также соблюдает существующий
first-only hold. Чтение и управление платежом сохраняют действующие маршруты.
Dashboard сохраняет gross-семантику текущего KPI, финансовые проверки платежа
используют net заказа.

Сначала применять 042 и выкатывать совместимые readers и обработчики
lifecycle. После обновления клиентов отдельный флаг
`SREZ_PROMOCODE_SANDBOX_CHECKOUT=true` разрешает промо в БД
`srez_payments_sandbox` при действующем создании тестовых платежей.
После миграции `053_demo_promocode_checkout.sql` флаг также разрешает скидки
в БД `srez` при включённом деморежиме и создании тестовых платежей.
В `compose.prod.yaml` флаг по умолчанию включён. Ограничения БД и тестовых платежей сохраняются.
Для отключения задайте `SREZ_PROMOCODE_SANDBOX_CHECKOUT=false`.
Реальные платежи исключены. Минимальный payable
заказа со скидкой в Sandbox — 100 копеек. При выключении флага уже созданные
заказы продолжают читаться и проходить lifecycle.

### Терминальное восстановление redemption ledger

Миграция 043 добавляет неизменяемое свидетельство в
`order_promocode_recoveries`. При отмене или expiry неоплаченного заказа с
несогласованным ledger сервис сохраняет исходные суммы по брендам и
наблюдаемые записи ledger до их перехода. В той же транзакции закрываются
заказ, складские резервы и оставшиеся held. PostgreSQL допускает исключение
только для зафиксированного терминального статуса без открытых held и при
сохранённых финансовых снимках. Списание на повреждённый заказ проходит
через существующий идемпотентный компенсационный возврат.

Обязательная проверка Phase 4 перед релизом — измерить длительность commit
и удержание brand locks на широких корзинах. Строчные deferred triggers
повторяют агрегации заказа, поэтому их стоимость может расти квадратично.

### Восстановление оформления и создания кампании

`/v2/checkout-operation` относится к текущему покупателю. Путь
`/workspace/brands/{id}/promocodes/creation-operation` относится к текущему
создателю в указанном бренде и требует действующего `promocodes.manage`.

| Метод | Поведение |
|---|---|
| POST без тела | Открывает попытку и возвращает `{key}`. При существующей попытке возвращает 409. Полученный ключ передаётся в `Idempotency-Key` исходной операции. |
| GET | Возвращает `{key:""}`, если открытой попытки нет. `{key}` означает открытое состояние без подтверждённого результата. `{key,result_id}` означает успешный commit. |
| DELETE с `Idempotency-Key` | Под блокировкой проверяет указанную попытку, возвращает её состояние и закрывает. Открытую попытку без результата можно закрыть, блокируя запоздавшее выполнение. Для подтверждённого результата требуется заголовок `X-Operation-Result` с уже полученным идентификатором заказа или кампании. Если результат появился между чтением и закрытием, сервер сохраняет попытку и возвращает 409. Устаревший ключ также получает 409. |

Открытая попытка сохраняется, пока покупатель или владелец не подтвердит
закрытие либо клиент не подтвердит получение успешного ответа. На покупателя
или пару создатель–бренд приходится максимум одна запись. Доступ к кампании
повторно проверяется при восстановлении. Попытка не хранит адрес, телефон,
токен расчёта или тело запроса. Пока исходный запрос доступен в памяти
страницы, его можно повторить с тем же ключом. После перезагрузки клиент
восстанавливает результат либо предлагает явно закрыть попытку и подтвердить
новое оформление. Успешные операции сохраняют идемпотентность и после закрытия.

Commerce V2 передаёт имя бренда для действующих позиций корзины и сохранённых
промокодов. Заказ сохраняет название бренда в момент оформления. Для старых
заказов без снимка имя отсутствует.

Миграция 044 добавляет таблицу попыток и поле снимка названия бренда.
В Phase 4 требуется согласовать порядок этой миграции после интеграции веток
с учётом пересечения номеров 040 и 041. Применённые миграции сохраняют контрольные суммы.

### Группы склада

GET `/workspace/brands/:id/inventory/groups` и GET `/workspace/brands/:id/inventory/groups/:color_id/sizes` используют те же права, фильтры q, low_stock, reconciliation и limit (20 по умолчанию, до 50), что и variants. Ответ содержит items, filtered, next_cursor и previous_cursor. При filtered=true все показатели относятся только к совпавшим размерам. При изменении фильтров курсор сбрасывается.

Группа содержит product_id, product_color_id, product_name, color, size_count, available (десятичная строка), active_count, low_stock (хотя бы один низкий остаток), has_zero и revision. Второй маршрут возвращает одну группу с полем sizes, next_cursor продолжает размеры по id. При отсутствии совпадений items пуст. Неизвестные физические количества остаются null.

Список читается по product_color_id в порядке возрастания. Курсоры обозначают границу, в том числе после удаления или переименования. Каждый запрос видит собственный снимок PostgreSQL. Изменения за пройденной границей видны при повторном чтении. При несовпадении revision или исчезновении группы клиент предлагает обновить список вместо объединения разных версий.

## Дропы

[Контракт дропов и автоматический релиз](drops.md). Публичные маршруты `GET /drops`, `GET /drops/:slug`. Подписки доступны через `GET /me/drops`. Управление находится в `/workspace/brands/:id/drops` и требует `products.manage`.


### Статистика покупателя

`GET /profile/statistics` считает родительский заказ один раз при подтверждённой оплате (финансовое состояние `paid`) и доставке всех частей без возврата. Резервы и неполные поставки исключены. Избранное включает все сохранённые позиции, подписки учитывают только активные бренды. Время регистрации и число полных суток возвращает сервер.
