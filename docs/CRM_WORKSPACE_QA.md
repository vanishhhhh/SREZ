# Локальная приёмка CRM в студии бренда

Для проверки нужны Go, Node.js, npm и локальный Docker с PostgreSQL. Тестовый backend создаёт отдельную схему PostgreSQL, владельца и бренд «Мастерская CRM». Он читает ассортимент из TLS-фикстуры МойСклад на loopback. У тестовых данных и ключей нет доступа к реальным аккаунтам.

## Запуск

Выполните из корня репозитория в PowerShell.

```powershell
docker run --rm -d --name srez-crm-workspace-pg -p 127.0.0.1:15436:5432 -e POSTGRES_USER=srez -e POSTGRES_PASSWORD=srez_crm_fixture_only -e POSTGRES_DB=srez postgres:16-alpine
docker exec srez-crm-workspace-pg pg_isready -U srez -d srez
$env:TEST_DATABASE_URL = 'postgres://srez:srez_crm_fixture_only@127.0.0.1:15436/srez?sslmode=disable'
$env:SREZ_CRM_FIXTURE_ADDR = '127.0.0.1:8086'
$env:SREZ_CRM_FIXTURE_ORIGIN = 'http://localhost:5176'
$env:GIN_MODE = 'release'
go test -tags crm_workspace_fixture ./internal/integration/moysklad -run '^TestCRMWorkspaceFixture$' -v -count=1 -timeout 45m
```

Дождитесь `CRM_WORKSPACE_FIXTURE_READY`. Во втором окне PowerShell запустите frontend.

```powershell
cd frontend
npm ci
$env:SREZ_FRONTEND_PORT = '5176'
$env:SREZ_API_TARGET = 'http://127.0.0.1:8086'
npm run dev
```

## Ручная проверка

1. Откройте [локальную студию](http://localhost:5176/studio/brands/1) и войдите как `crm_owner` с тестовым паролем `Local CRM fixture 2026!`.
2. В разделе «Интеграции» выберите «Подключить МойСклад». Вставьте токен фикстуры `00000000-0000-0000-0000-00000000f170` и нажмите «Проверить подключение».
3. Выберите «Основной склад» и тип цены `Retail`. Нажмите «Проверить настройки», затем «Сохранить подключение».
4. Запустите синхронизацию. Дождитесь статуса «Завершено» и откройте снимок. В предпросмотре есть варианты льняной рубашки и архивный шёлковый платок. Проверьте цену, остатки, поиск по `LINEN-S` и фильтр архива.
5. Нажмите «Отозвать токен» и подтвердите действие. Предпросмотр закроется, история заданий останется доступна.

На свежей фикстуре тот же сценарий выполняется в Chrome через Playwright. Команды запускаются из `frontend`.

```powershell
$env:SREZ_CRM_E2E = '1'
$env:SREZ_E2E_BASE_URL = 'http://localhost:5176'
npm run test:e2e -- e2e/crm-workspace.spec.ts --reporter=list
```

Чтобы сохранить скриншоты, перед прогоном задайте `SREZ_CRM_SCREENSHOTS` с абсолютным путём к папке. После приёмки остановите frontend и тестовый backend через Ctrl+C. Затем выполните `docker stop srez-crm-workspace-pg`.

## API студии

Маршруты доступны активному владельцу разрешённого бренда. Для запросов используйте Bearer access token SREZ. Базовый путь — `/workspace/brands/:id/crm`.

| Метод и путь | Операция |
| --- | --- |
| `POST /discovery` | Проверить токен из тела запроса и получить склады, типы цен и идентификаторы RUB |
| `GET /connections`, `POST /connections` | Список подключений с результатом последней синхронизации, создание подключения |
| `GET /connections/:connection_id` | Прочитать состояние и настройки подключения |
| `GET /connections/:connection_id/options` | Получить доступные настройки с сохранённым токеном |
| `POST /connections/:connection_id/check` | Проверить подключение |
| `PUT /connections/:connection_id/settings` | Обновить склады и тип цены |
| `PUT /connections/:connection_id/credentials`, `DELETE /connections/:connection_id/credentials` | Заменить или отозвать локально сохранённый токен |
| `POST /connections/:connection_id/disable` | Отключить интеграцию |
| `POST /connections/:connection_id/jobs` | Поставить ручное задание. Требуется заголовок `Idempotency-Key` |
| `GET /connections/:connection_id/jobs` | Получить историю заданий, курсор `before` |
| `GET /connections/:connection_id/jobs/:job_id`, `POST /connections/:connection_id/jobs/:job_id/cancel` | Получить статус и безопасную диагностику или отменить задание |
| `GET /connections/:connection_id/snapshots/latest` | Получить последний доступный полный снимок |
| `GET /connections/:connection_id/snapshots` | Перечислить доступные снимки, курсор `before` |
| `GET /connections/:connection_id/snapshots/:snapshot_id/assortment` | Получить страницу ассортимента с параметрами `offset`, `q` и `archive` |

## Параметры обычного backend

Для разрешённого контура CRM нужны `SREZ_CRM_ENABLED=true`, `SREZ_CRM_PILOT_BRANDS`, `SREZ_CRM_ACTIVE_KEY_ID` и `SREZ_CRM_KEYS`. Для запуска фоновой обработки также нужен `SREZ_CRM_WORKER_ENABLED=true`. По умолчанию worker выключен. PostgreSQL допускает до двух заданий с действующим lease на все реплики backend. Запросы к одному аккаунту выполняются по очереди. До подтверждения аккаунта первый запрос занимает общий слот МойСклад. Предпросмотр использует завершённые снимки PostgreSQL и не меняет каталог SREZ.
