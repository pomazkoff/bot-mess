# Threads-автопостер: «Олоид» и личный блог @pomazkof

Три раза в сутки личный блог Ильи (11:00, 16:00 и 21:00 МСК, аккаунт @pomazkof, пока только черновик в Telegram) и четыре раза «Олоид» (10:00, 15:00, 17:30 и 20:00 МСК, аккаунт @oloid.vn) Vercel Cron вызывает `/api/cron`. Бот:
1. Берёт проект аккаунта. У @pomazkof это блог студии, у @oloid.vn — только «Олоид». Если проектов несколько, они идут по очереди. Паспорт блога: `docs/pomazkof-studio.md`.
2. Выбирает рубрику по весам и не повторяет прошлую рубрику этого проекта.
3. Генерирует пост через Claude API строго по фактам из `lib/projects.ts`.
4. Прогоняет пост через три фильтра:
   - правила: длина, эмодзи, капс, хештеги, только «своя» ссылка с UTM, ссылка на сайт обязательна в каждом посте;
   - антиповтор: сравнение с последними 40 постами; у «Бюро» ещё мемная отсылка к детективу, которой не было в недавних постах;
   - фактчек: отдельный проход модели, который режет выдуманные цифры, отзывы и спойлеры.
5. Если вариант не прошёл, переписывает его с учётом причины (до 3 попыток). Если не прошли все три, **пропускает этот слот** и шлёт уведомление в Telegram.
6. Публикует пост через официальный Threads API и пишет отчёт в Telegram.

## Что нужно

| Что | Где взять |
|---|---|
| `ANTHROPIC_API_KEY` | console.anthropic.com |
| `THREADS_ACCESS_TOKEN` | долгоживущий токен Threads (см. ниже) |
| `THREADS_USER_ID` | id профиля Threads (можно не задавать, по умолчанию `me`) |
| `CRON_SECRET` | любая длинная случайная строка |
| `REDIS_URL` | Vercel → Storage → Marketplace → Redis (подключён Redis от Redis Inc.; Upstash тоже подойдёт). Бесплатного тарифа хватит |
| `TG_BOT_TOKEN`, `TG_CHAT_ID` | опционально, для отчётов: @BotFather + твой chat id |
| `PREVIEW_KEY` | секрет для холостых прогонов `/api/preview` (публиковать им нельзя) |
| `ANTHROPIC_MODEL` | опционально, по умолчанию `claude-sonnet-5-5` |

### Токен Threads
1. developers.facebook.com → Create App → сценарий **Access the Threads API**.
2. Добавь разрешения `threads_basic` и `threads_content_publish`.
3. Добавь свой аккаунт Threads тестировщиком приложения и прими приглашение в настройках Threads.
   Для постинга в собственный аккаунт App Review обычно не нужен. Проверь это по текущей документации Meta.
4. Получи токен пользователя: генератором в панели приложения или через OAuth.
5. Обменяй его на долгоживущий (~60 дней):
   ```
   GET https://graph.threads.net/access_token?grant_type=th_exchange_token&client_secret=APP_SECRET&access_token=SHORT_TOKEN
   ```
6. Положи результат в `THREADS_ACCESS_TOKEN`. Дальше бот сам продлевает токен раз в неделю и хранит его в Redis.

## Деплой
```bash
npm i
vercel link
vercel env add ...   # переменные из таблицы
vercel --prod
```

## Холостой прогон без публикации
```
https://<проект>.vercel.app/api/preview?key=$PREVIEW_KEY&project=buro   # можно добавить &rubric=<id> и &notify=1 (превью в Telegram); поле redis покажет, видна ли база
```
Эндпоинт вообще не подключает модуль публикации, поэтому запостить через него ничего нельзя.

## Первый запуск — сначала вхолостую
```bash
curl -H "Authorization: Bearer $CRON_SECRET" "https://<проект>.vercel.app/api/cron?dry=1&project=buro"
curl -H "Authorization: Bearer $CRON_SECRET" "https://<проект>.vercel.app/api/cron?dry=1&project=oloid"
```
Посмотри 5–10 сгенерированных текстов. Если тон не тот, правь `voice`, `facts` и `rubrics` в `lib/projects.ts`.
Потом запусти без `dry=1`.

## Репост в другой аккаунт
Ручной вызов, не крон. Тот же секрет, что у `/api/cron`. Канал `from` отдаёт пост, канал `to` репостит его через `POST /v1.0/{media_id}/repost`. Токену `to` нужны права `threads_basic` и `threads_content_publish`. Пауза канала (`paused` у @pomazkof) и общий `PAUSED` этот вызов не останавливают.

`dry=1` только находит пост и ничего не пишет в Redis. Без `id` берётся самый свежий свой пост `from`, кроме репостов (`REPOST_FACADE`). Ответы Threads отдаёт отдельным списком, в `/me/threads` их нет. Повтор того же поста тем же каналом возвращает `{ "skipped": "already reposted" }`. В ответе `text` — начало текста, до 140 символов. `dry=1&full=1` возвращает полный текст исходного поста, без обрезки. В `dry=1` поле `id` — пост источника. После репоста `id` — id нового репоста, `mediaId` — пост источника.

```bash
curl -H "Authorization: Bearer $CRON_SECRET" \
  "https://<проект>.vercel.app/api/repost?from=pomazkof&to=oloid&dry=1"

curl -H "Authorization: Bearer $CRON_SECRET" \
  "https://<проект>.vercel.app/api/repost?from=pomazkof&to=oloid&dry=1&full=1"

curl -H "Authorization: Bearer $CRON_SECRET" \
  "https://<проект>.vercel.app/api/repost?from=pomazkof&to=oloid"
```

Конкретный пост: добавь `&id=<media id>`.

## Готовый текст в Threads
Ручной вызов, не крон. Тот же секрет, что у `/api/cron`. `POST /api/post` публикует присланный `text` как есть токеном канала: без модели, проверок и переписывания. `dry: true` в JSON ничего не публикует и возвращает текст и длину. Текст длиннее 500 символов — ответ 400 и поле `length`. Повтор того же текста тем же каналом в течение 7 суток возвращает `{ "skipped": "already posted", "id" }`. Канал с `paused` (сейчас @pomazkof) отвечает `{ "skipped": "<id> paused" }`. `draftOnly` этот вызов не останавливает.

```bash
curl -X POST -H "Authorization: Bearer $CRON_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"channel":"oloid","text":"текст поста","dry":true}' \
  "https://<проект>.vercel.app/api/post"

curl -X POST -H "Authorization: Bearer $CRON_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"channel":"oloid","text":"текст поста","imageUrl":"https://example.com/frame.jpg"}' \
  "https://<проект>.vercel.app/api/post"
```

`dry` — именно JSON-boolean `true`. Картинка — необязательный `https`-адрес.

## Неделя выхода в Steam
`GET /api/release` — пост @oloid.vn о выходе «Олоида» в Steam, один в день с 30.11 по 06.12.2026 МСК. Крон `0 9 * * *` UTC = 12:00 МСК (на Hobby — в пределах часа). Тексты готовые, по одному на день, в `lib/release.ts`; ссылка `https://store.steampowered.com/app/5575840/`. Генерации, фактчека, `draftOnly` и очереди рубрик нет. Тот же секрет, что у `/api/cron`.

Дубль закрывает ключ Redis `threads:release:oloid:<YYYY-MM-DD>`: повтор в тот же день отвечает `{ "skipped": "already posted", "id" }`. Останавливают `paused` у канала, `PAUSED=1` и `PAUSED_OLOID=1`. `DRY_RUN=1` работает как `dry=1`. В историю пост ложится с рубрикой `steam-release`. Вне недели ответ `{ "skipped": "вне недели выхода" }`.

```bash
# текст на сегодня, без публикации
curl -H "Authorization: Bearer $CRON_SECRET" "https://<проект>.vercel.app/api/release?dry=1"
# текст другого дня, без публикации
curl -H "Authorization: Bearer $CRON_SECRET" "https://<проект>.vercel.app/api/release?dry=1&date=2026-12-03"
# опубликовать пост сегодняшнего дня вручную (если крон не сработал)
curl -H "Authorization: Bearer $CRON_SECRET" "https://<проект>.vercel.app/api/release"
```

## Управление
- `PAUSED=1` — стоп-кран крона: слоты ничего не публикуют. `/api/post` смотрит только поле `paused` у канала.
- `DRY_RUN=1` — крон генерирует посты, но не публикует их. `/api/post` публикует, пока в JSON нет `"dry": true`.
- Расписание — отдельные кроны в `vercel.json`, каждый раз в сутки. МСК = UTC+3. На Hobby запуск в пределах часа.
  @pomazkof (личный блог, `draftOnly`): `0 8`, `0 13`, `0 18` UTC = 11:00, 16:00, 21:00 МСК.
  @oloid.vn (только «Олоид»): `0 7`, `0 12`, `30 14`, `0 17` UTC = 10:00, 15:00, 17:30, 20:00 МСК. С 30.11 по 06.12.2026 ещё `/api/release` в `0 9` UTC = 12:00 МСК.
  На тарифе Hobby один крон запускается не чаще раза в сутки. Несколько постов в день — это отдельные записи. Провокация «Олоида» — `30 14 * * *`, остальные слоты — `0 <час> * * *`. Одна запись с несколькими часами на Hobby не сработает.
- Новые факты (дата релиза, цена Олоида, акции Бюро) добавляй в `facts`. Без этого бот о них не напишет: так задумано.

## Ограничения Threads API
- Текстовый пост — до 500 символов. Бот держит 450, потому что эмодзи считаются по байтам.
- До 250 постов через API за скользящие 24 часа.
- Если тема (`topicTag`) не проходит валидацию, бот повторяет публикацию без неё.
