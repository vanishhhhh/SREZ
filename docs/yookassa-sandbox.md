# Тестовые платежи ЮKassa в SREZ

Интеграция использует отдельный тестовый магазин, одностадийную оплату и переход на страницу ЮKassa. Заказы, пользователи и остатки тестируются в отдельном Compose-проекте. Тестовые заказы нельзя использовать для отгрузки. Платежи по умолчанию выключены.

## Настройка стенда

1. Создайте тестовый магазин в кабинете ЮKassa. Откройте **Интеграция → Ключи API** и скопируйте shopId и секретный ключ тестового магазина. [Инструкция ЮKassa](https://yookassa.ru/docs/support/merchant/payments/implement/test-store)
2. Скопируйте `.env.example` в локальный `.env.payments-sandbox`. Git игнорирует этот файл. Задайте отдельные значения для PostgreSQL, JWT, CSRF, wishlist и S3, как указано в шаблоне. Заполните `SREZ_YOOKASSA_SHOP_ID` и `SREZ_YOOKASSA_SECRET_KEY` и задайте `SREZ_PAYMENTS_ENABLED=true`. SREZ в этом режиме принимает только конфигурацию `test` и ключ с префиксом `test_`.
3. Если другой стек занял порты, задайте в этом файле свободные значения для `SREZ_FRONTEND_PORT`, `SREZ_API_PORT`, `SREZ_DB_PORT`, `SREZ_MEDIA_PORT`, `SREZ_SMTP_PUBLISH_PORT` и `SREZ_MAILPIT_PORT`. Для этого стенда Compose сам задаёт `SREZ_YOOKASSA_RETURN_ORIGIN` по порту фронтенда.

```powershell
docker compose --env-file .env.payments-sandbox -f compose.integration.yaml -f compose.payments-sandbox.yaml up -d --build
```

Команда создаёт проект `srez-payments-sandbox` и базу `srez_payments_sandbox` с собственным томом. Новые заказы этого стенда помечаются как тестовые. Обычные заказы и старые резервы не становятся тестовыми после включения флага.

Для пустого стенда создайте тестовый товар в Studio или загрузите штатный демонстрационный каталог.

```powershell
docker compose --env-file .env.payments-sandbox -f compose.integration.yaml -f compose.payments-sandbox.yaml exec -e SREZ_DEV_SEED=true app /seed
```

## Вебхуки и первая оплата

1. В кабинете тестового магазина откройте **Интеграция → HTTP-уведомления**. Укажите `https://<sandbox-host>/api/payments/yookassa/webhook`. Для локального стенда потребуется HTTPS-прокси только к этому маршруту. Через Nginx запрос попадёт на `/payments/yookassa/webhook` в Go. Локально можно проверить оплату и без входящего HTTPS, поскольку воркер опрашивает API. [Настройка уведомлений](https://yookassa.ru/developers/using-api/webhooks)
2. Подпишитесь на `payment.succeeded`, `payment.canceled`, `payment.waiting_for_capture` и `refund.succeeded`. Уведомление ускоряет сверку известного ID. Сервер получает актуальный статус с аутентификацией и проверяет магазин, тестовый режим, заказ, валюту и сумму.
3. Откройте `http://localhost:5174` или свой локальный порт. Создайте тестового покупателя и подтвердите почту через Mailpit. Оформите корзину из товаров стенда и на странице заказа нажмите **Оплатить заказ**. Используйте данные из [списка тестовых карт ЮKassa](https://yookassa.ru/developers/payment-acceptance/testing-and-going-live/testing).
4. После возврата на `/orders/<id>/payment` дождитесь подтверждения. При отменённом платеже повтор доступен до конца резерва. Когда резерв уже освобождён, поздний успешный платёж приводит к постановке полного возврата в очередь.

## Возвраты и сверка

Для ручного полного или частичного возврата задайте независимый случайный `SREZ_PAYMENT_OPERATOR_TOKEN` длиной от 32 символов. С локального API-порта выполните `POST /internal/payments/orders/<id>/refunds` с `Authorization: Bearer <operator-token>` и уникальным `Idempotency-Key`. Тело `{}` возвращает оставшуюся сумму. Для частичного возврата передайте `amount_kopecks` целым положительным числом. При неопределённом исходе повторите тот же запрос с тем же ключом и телом. Обычная сессия покупателя этот доступ не даёт. Nginx закрывает путь `/api/internal/`. Один токен идентифицирует роль оператора стенда, персональные учётные записи операторов в SREZ пока отсутствуют.

Воркер сохраняет ключи до внешнего запроса и использует их повторно в пределах 23 часов. Затем неопределённый запрос без ID переводится в `manual_review`. Сверьте операцию в тестовом кабинете по идентификатору попытки и истории `payment_operations`. Платежи с известным provider ID можно сверять через GET. При сверке успешная оплата и смена состояния резерва записываются одной транзакцией. [Правила идемпотентности ЮKassa](https://yookassa.ru/developers/using-api/interaction-format)
