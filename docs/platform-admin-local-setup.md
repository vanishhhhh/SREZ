# СРЕЗ · Локальный стенд административной панели

Этап 0.1. [Архитектура и ограничения](platform-admin-architecture.md) · [Эталонные экраны](platform-admin-baseline/) · [Тестовая ЮKassa](yookassa-sandbox.md).

## Рабочая копия и исходная точка

Отдельный клон `srez-platform-admin` рядом с корневым планом. `origin` — [vanishhhhh/SREZ](https://github.com/vanishhhhh/SREZ). На момент клонирования удалённые `HEAD` и `refs/heads/main` указывали на `e013c7927c03a2239c8dc1cf009e84c2ac463847`, merge PR #88. Ветка `feat/platform-admin` создана локально от этого коммита, удалённой одноимённой ветки при проверке не было. Изменения этапа остаются локальными.

Среди 34 соседних Git-копий с тем же HTTPS origin у 10 обнаружены локальные изменения. В 29 копиях HEAD уже входит в историю main. В пяти есть коммиты вне её истории. Ниже приведены основные кандидаты и все пять разошедшихся историй. Числа получены через `git rev-list --left-right --count` и `git --no-optional-locks status --porcelain`. Уникальность здесь определяется по SHA, эквивалентные правки могли попасть в main при слиянии.

| Каталог | HEAD | Уникальных коммитов локально | Отставание от main | Записей в status |
|---|---|---:|---:|---:|
| srez-main | 9129c18 | 0 | 291 | 1 |
| crm05-check | d50b3ba | 0 | 171 | 0 |
| srez-sec01-pr | ee57f1e | 0 | 26 | 0 |
| team1-cycle | 9df1ed3 | 0 | 4 | 23 |
| srez-store-auth | 669748b | 0 | 3 | 1 |
| srez-resend-smtp | 605c76a | 0 | 1 | 0 |
| srez-1062 | ed82e51 | 1 | 154 | 0 |
| srez-ai-workflow | 822ecb6 | 1 | 260 | 14 |
| srez-dadata | b0b170d | 3 | 147 | 0 |
| srez-demo-catalog-git | 1788aad | 1 | 265 | 0 |
| srez-pr22 | 9166a1b | 7 | 246 | 0 |

Корневая папка сама по себе не является Git-репозиторием. Остальные копии не переключались, их файлы и индексы не использовались для сборки. Обновлять сведения о ревизии без переключения ветки можно из нового клона.

```powershell
git remote get-url origin
git ls-remote --symref origin HEAD refs/heads/main refs/heads/feat/platform-admin
git status -sb
git rev-parse HEAD
```

## Поднять стенд

Все команды ниже выполняются из `srez-platform-admin` в PowerShell 7. Проверено на Windows с Docker Desktop, локальным контекстом `desktop-linux`, Engine 29.9.3 и Compose 5.7.1. Для наложений Compose нужна поддержка `!reset` и `!override`. Системный Go 1.27.2 выбрал 1.27.5 по `go.mod`. Node.js 24.15.0, npm 11.12.1. На хосте есть PostgreSQL 17.12 вне PATH. Для всех данных использованы контейнеры PostgreSQL 16, на стенде 16.16. Служба БД Windows не нужна.

```powershell
docker context show
docker version
# Если Engine остановлен
docker desktop start
pwsh -NoProfile -File scripts/platform-admin.ps1 up
pwsh -NoProfile -File scripts/platform-admin.ps1 status
pwsh -NoProfile -File scripts/platform-admin.ps1 schema
Invoke-RestMethod http://127.0.0.1:5185/api/health
```

[Сценарий запуска](../scripts/platform-admin.ps1) проверяет локальный Docker Desktop, очищает переменные конфигурации в дочернем процессе и при первом запуске генерирует шесть независимых локальных значений в игнорируемом `.env.platform-admin`. Не копировать в него чужой `.env`, не публиковать его или вывод полного `docker compose config`. Для проверки конфигурации без вывода ключей использовать действие `check`. Файл связан с томами. Не удалять его при перезапуске.

| Сервис | Доступ |
|---|---|
| Frontend и API через Nginx | [Магазин](http://localhost:5185/), [кабинет](http://localhost:5185/studio), [health](http://localhost:5185/api/health). Для входа использовать именно localhost |
| Mailpit | [Письма тестовых пользователей](http://127.0.0.1:18095/). SMTP доступен внутри сети |
| SeaweedFS | `127.0.0.1:18485` для медиа, отдельный том |
| Go API, PostgreSQL, Elasticsearch | Без опубликованных портов. База `srez_payments_sandbox` на сервисе `db`. SQL через `docker --context desktop-linux exec srez-platform-admin-qa-db-1 psql -X -U srez -d srez_payments_sandbox` |

Остановить только этот стенд с сохранением данных и затем запустить снова можно следующими командами.

```powershell
pwsh -NoProfile -File scripts/platform-admin.ps1 stop
pwsh -NoProfile -File scripts/platform-admin.ps1 up
```

Команда `up` собирает текущие исходники, ждёт готовности сервисов и запрашивает API. Приложение при старте самостоятельно применяет миграции. Не требуется вызывать SQL-файлы вручную. Проверены чистая БД, остановка, повторный запуск и сохранение данных.

## Как обеспечена изоляция

- Проект `srez-platform-admin-qa` объединяет [integration](../compose.integration.yaml), [payments-sandbox](../compose.payments-sandbox.yaml) и [локальные настройки](../compose.platform-admin.yaml) в этом порядке. Отдельные имена проекта, томов и cookie. Существующий `srez-payments-sandbox` не используется. Простой запуск первых двух файлов без третьего создаст другую конфигурацию.
- Приложение подключено только к сети `internal: true` (10.245.85.0/24). Для публикации loopback-портов у Nginx, Mailpit и SeaweedFS есть дополнительная сеть 10.245.87.0/24. Внутренний префикс возвратов снаружи отвечает 404. Стенд не предназначен для публичного доступа.
- Создание платежей, сверка, CRM и подсказки адресов выключены. Идентификатор магазина, ключ ЮKassa и токен внутреннего шлюза пусты. На стенде нет соединения Go API с провайдером. Тестовые платежи проверяются на локальных заменителях внешней стороны.
- Проверки Go используют отдельный проект `srez-mvp-tests-platformadmin` на сети 10.245.86.0/24 без публикации портов. Специализированные тесты создают свои временные контейнеры. Не направлять `TEST_DATABASE_URL` на БД стенда.
- Локальные диапазоны заданы явно из-за исчерпания автоматического пула Docker. При конфликте с другой машиной выбрать свободные подсети в двух локальных наложениях. Не нужно чистить сети Docker или останавливать чужие проекты.

## Повторить проверки

### Backend и frontend

```powershell
go version
go mod verify
go build ./...
go vet ./...
go test -count=1 ./...
Push-Location frontend
npm.cmd ci --no-audit --no-fund
npm.cmd run lint
npm.cmd run format:check
npm.cmd test
npm.cmd run build
# Только если Chromium для Playwright отсутствует
npx.cmd playwright install chromium
Pop-Location
```

Для локального Go-прогона использовать чистый процесс без заданных `TEST_*`, `DATABASE_URL` и ключей внешних сервисов. Сборка frontend включает обе конфигурации TypeScript и Vite.

### Интеграционный набор

Запустить в отдельной сессии PowerShell после первого `up`. В командах ниже заданы контекст Docker Desktop, собственный образ из стадии `build` и тестовая сеть. Обычный набор исключает специализированные проверки по списку из [qa-go-lanes.mjs](../scripts/qa-go-lanes.mjs).

```powershell
$env:DOCKER_CONTEXT = 'desktop-linux'
$env:SREZ_TEST_PROJECT = 'srez-mvp-tests-platformadmin'
$env:SREZ_TEST_ENV_FILE = '.env.platform-admin'
$env:SREZ_TEST_GO_IMAGE = 'srez-platform-admin-go:local'
$dc = @('compose','-p',$env:SREZ_TEST_PROJECT,'--env-file',$env:SREZ_TEST_ENV_FILE,
        '-f','compose.tests.yaml','-f','compose.platform-admin-tests.yaml')
docker build --target build -t $env:SREZ_TEST_GO_IMAGE .
if ($LASTEXITCODE) { throw 'Ошибка сборки Go' }
docker @dc up -d --wait
if ($LASTEXITCODE) { throw 'Не удалось поднять тестовый проект' }
node scripts/qa-go.mjs full
if ($LASTEXITCODE) { throw 'Проверить mvp-go-full.log' }
```

Проверка сохранности медиа требует двух запусков с одинаковым именем новой схемы. После неё остановить только тестовые сервисы.

```powershell
$schema = 'media_restart_' + [guid]::NewGuid().ToString('N')
node scripts/qa-go.mjs persistence-write $schema
if ($LASTEXITCODE) { throw 'Ошибка записи' }
docker @dc stop
docker @dc up -d --wait
if ($LASTEXITCODE) { throw 'Ошибка повторного запуска' }
node scripts/qa-go.mjs persistence-verify $schema
docker @dc stop
```

Отдельные прогоны требуют локальный Go с поддержкой `-race`, CGO и GCC. Каждый проверяет список обязательных имён и отклоняет пропуски.

```powershell
foreach ($lane in 'payment','recovery','inventory','commerce','inventory-ordinary','activation','crm-simulator') {
    node scripts/qa-go-lanes.mjs $lane
    if ($LASTEXITCODE) { throw "Ошибка в наборе $lane" }
}
```

### Workspace и контрольный заказ

```powershell
node scripts/platform-admin-e2e.mjs
node scripts/platform-admin-e2e.mjs --order
```

[Запуск Playwright](../scripts/platform-admin-e2e.mjs) проверяет локальный контекст, привязки портов трёх контейнеров и health. Временные копии сценариев и конфигурации находятся в `frontend/test-results/platform-admin`. В них изменены адреса с 5175/18025 на 5185/18095, относительные импорты и добавлены ширины 720 и 800. Проверка допустимого origin сохранена. Исходные E2E-файлы не изменены. Снимки нового прогона попадают в `visual-results` внутри этой папки. Для сравнения учитывать меняющиеся имена, номера, даты и состояние фокуса.

| Экран | Desktop | Mobile |
|---|---|---|
| Обзор | [1440](platform-admin-baseline/dashboard-1440.png) | [390](platform-admin-baseline/dashboard-390.png) |
| Заказы | [1440](platform-admin-baseline/orders-1440.png) | [390](platform-admin-baseline/orders-390.png) |
| Доставка | [1440](platform-admin-baseline/delivery-detail-1440.png) | [390](platform-admin-baseline/delivery-detail-390.png) |
| Склад | [1440](platform-admin-baseline/inventory-1440.png) | [390](platform-admin-baseline/inventory-390.png) |
| Остатки варианта | [1440](platform-admin-baseline/inventory-detail-1440.png) | [390](platform-admin-baseline/inventory-detail-390.png) |
| Разделы кабинета | [Desktop](platform-admin-baseline/workspace-desktop.png) | [Mobile](platform-admin-baseline/workspace-mobile.png) |
| Подзаказы | [Desktop](platform-admin-baseline/brand-orders-desktop.png) | [Mobile](platform-admin-baseline/brand-orders-mobile.png) |

В каталоге 29 PNG, включая ширины 720, 768 и 800 для первых пяти экранов. Эталон снят на синтетических данных штатных тестов. [Контрольный сценарий](../scripts/platform-admin-order.ts) отдельно создаёт четыре учётные записи, три бренда с товарами и один неоплаченный заказ. Повторный запуск добавляет новые записи. Для ручного входа можно зарегистрироваться через браузер и подтвердить адрес через локальный Mailpit.

В первом контрольном заказе № 4 общая сумма 30 000 ₽. Владелец каждого бренда получил только свою строку. Чужой доступ по прямому запросу вернул 404.

| Бренд | Подзаказ | Товар | Сумма |
|---|---|---|---:|
| 8 | 5 | Футболка | 5 000 ₽ |
| 9 | 6 | Джинсы | 10 000 ₽ |
| 10 | 7 | Куртка | 15 000 ₽ |

После перезапуска SQL подтвердил три связи и 3 000 000 копеек. При замере статус `unpaid`, `payment_sandbox=false`, записей `payment_attempts` нет. Резерв ограничен по времени, заказ может перейти в `expired`. Эти данные проверяют разбиение заказа. Начисления и перевод денег не производились.

## Результаты исходного замера

Проверки 21 декабря 2026 года по UTC, 22 декабря по Москве. Код приложения, миграции и зафиксированные зависимости соответствуют исходному коммиту.

| Проверка | Результат |
|---|---|
| Go | `go mod verify`, сборка всех пакетов и `go vet` прошли. Без инфраструктуры прошли 255 тестов верхнего уровня, пропущены 205, ошибок нет |
| PostgreSQL | 57 из 57 имён и SHA-256 совпали с журналом после повторного запуска, последняя запись `055_defer_username.sql` |
| Общий набор Go в Docker | `qa-go.mjs full` завершился с кодом 0. Прошли 415 тестов верхнего уровня (1 344 с подтестами). Единственный штатный пропуск — `TestSeaweedPersistenceAfterRestart`, для него предусмотрен отдельный прогон |
| Сохранность медиа | `persistence-write` и `persistence-verify` прошли без пропусков. Подтверждено чтение после остановки и запуска PostgreSQL и SeaweedFS. Интеграционный проект после проверки остановлен |
| PostgreSQL с `-race` | 55 обязательных тестов верхнего уровня, все прошли без пропусков. Payment 5, recovery 3, inventory 19, inventory-ordinary 1, activation 6, commerce 10, crm-simulator 11 |
| Frontend | Oxlint, Prettier, обе проверки TypeScript и сборка Vite прошли. Vitest прошёл 210 из 210 тестов в 37 файлах |
| Chromium | Два успешных прогона пяти выбранных сценариев из 53 файлов спецификаций. Workspace, визуальная проверка и изоляция подзаказов работают с локальным API. Dashboard и платежи используют перехват запросов. Дополнительно прошёл сценарий трёх брендов |
| Изоляция | Ответ API 200, внутренний путь через Nginx 404, API состоит только в закрытой сети, значения платёжных флагов и отсутствие ключей проверены в запущенном контейнере |

Счётчики разных прогонов перекрываются. Складывать их в общее количество тестов нельзя.

### Обнаруженные ранее расхождения и ограничения

В выполненных наборах воспроизводимых ошибок приложения не обнаружено. Ниже перечислены расхождения документации, особенности среды и границы покрытия.

- В `docs/workspace-phase8b.md` для оператора возврата и очереди восстановления указаны 031/032. Фактически это 033/034. Исходная документация оставлена без изменений.
- Docker Desktop изначально был остановлен. После старта порты 5175, 18025 и 28025 оказались заняты прежними QA-проектами. Автоматический пул сетей был исчерпан. Применены отдельные порты и подсети без удаления сетей и контейнеров соседних проектов.
- В кэше npm не хватало зависимостей для полностью автономной установки. Обычная установка по lock-файлу прошла. Предупреждение Node о переменных цвета в выводе Playwright не повлияло на проверки.
- В мобильной шапке часть пунктов видна после горизонтальной прокрутки меню. На проверенных ширинах тест переполнения документа прошёл. Полного прогона всех браузерных сценариев, Firefox и WebKit не было.

## Переход к 0.2

Контрольный заказ можно воспроизвести без внешних вызовов. Для подтверждённой оплаты потребуется отдельный тестовый магазин ЮKassa и новый заказ. Текущий режим 0.1 специально блокирует сеть Go API и переопределяет платёжные ключи пустыми значениями. Для следующего шага подготовить отдельный платёжный профиль по [инструкции](yookassa-sandbox.md), с собственными томами, портами и исключительно тестовыми реквизитами. Проверить захват, сумму, время, принадлежность строк трём брендам и повтор обработки. Не исправлять существующий заказ SQL-командой. До подтверждения захвата условие завершения всего этапа 0 из плана остаётся открытым.

## Профили повторной приёмки

[Инструкция и результаты](platform-admin-reacceptance.md). На 5186 используется автономный market02 с миграцией 057 и симулятором. Для тестовой ЮKassa выделен другой Compose-проект на 5187. Настройки и данные исходного стенда 5185 сохраняются отдельно.
