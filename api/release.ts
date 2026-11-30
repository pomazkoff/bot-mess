import type { VercelRequest, VercelResponse } from "@vercel/node";
import { CHANNELS, type Channel } from "../lib/channels.js";
import { THREADS_TEXT_MAX } from "../lib/drafts.js";
import { notify } from "../lib/notify.js";
import {
  isReleaseDay,
  RELEASE_CHANNEL,
  RELEASE_WEEK_FROM,
  RELEASE_WEEK_UNTIL,
  releaseDayOf,
  releaseHistoryItem,
  releaseRedisKey,
  releaseTextFor,
} from "../lib/release.js";
import { claimReleaseKey, deleteReleaseKey, getReleaseKey, pushHistory, setReleaseKey } from "../lib/store.js";
import { briefThreadsError, findRecentPostByText, postAlreadyPublished, publishPost } from "../lib/threads.js";

// Неделя выхода «Олоида» в Steam: один готовый текст в @oloid.vn на каждый день МСК с 30.11 по 06.12.2026.
// Вызывает Vercel Cron в 09:00 UTC = 12:00 МСК; вручную — тот же адрес.
// Authorization: Bearer $CRON_SECRET, как у /api/cron, /api/post и /api/repost.
// GET /api/release          — опубликовать пост сегодняшнего дня МСК (один раз в сутки)
// GET /api/release?dry=1    — показать текст на сегодня, ничего не публикуя
// GET /api/release?dry=1&date=2026-12-03 — показать текст другого дня (date только вместе с dry=1)
// Дубль закрывает ключ Redis threads:release:oloid:<день>; draftOnly и очередь рубрик не участвуют.
// Останавливают: channel.paused, PAUSED=1, PAUSED_OLOID=1. DRY_RUN=1 — как dry=1.

const TOPIC_TAG = "Инди-игры";

async function rememberHistory(projectId: string, text: string, postId: string): Promise<boolean> {
  const item = releaseHistoryItem({ projectId, text, postId, at: new Date().toISOString() });
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await pushHistory(item);
      return true;
    } catch (error) {
      last = error;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }
  console.error("history", last);
  return false;
}

async function rememberExisting(channel: Channel, text: string, key: string): Promise<string | null> {
  const id = await findRecentPostByText(channel, text, null).catch((error) => {
    console.warn("поиск уже опубликованного поста о выходе не удался:", briefThreadsError(error));
    return null;
  });
  if (id) await setReleaseKey(key, id).catch((error) => console.error("release key", briefThreadsError(error)));
  return id;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    return res.status(401).json({ error: "unauthorized" });
  }
  if (req.method !== "GET" && req.method !== "POST") return res.status(405).json({ error: "только GET или POST" });

  const dry = req.query.dry === "1" || process.env.DRY_RUN?.trim() === "1";
  const dateParam = typeof req.query.date === "string" ? req.query.date.trim() : "";
  if (dateParam && !dry) return res.status(400).json({ error: "date — только вместе с dry=1" });
  if (dateParam && !/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) return res.status(400).json({ error: "date — YYYY-MM-DD" });
  const day = dateParam || releaseDayOf(new Date());

  const channel = CHANNELS.find((item) => item.id === RELEASE_CHANNEL);
  if (!channel) return res.status(500).json({ error: `нет канала ${RELEASE_CHANNEL}` });
  if (process.env.PAUSED?.trim() === "1") return res.json({ skipped: "PAUSED=1", day });
  const channelPause = `PAUSED_${channel.id.toUpperCase()}`;
  if (process.env[channelPause]?.trim() === "1") return res.json({ skipped: `${channelPause}=1`, day });
  if (channel.paused) return res.json({ skipped: `${channel.id} paused`, day });

  const text = isReleaseDay(day) ? releaseTextFor(day) : null;
  if (!text) return res.json({ skipped: "вне недели выхода", day, from: RELEASE_WEEK_FROM, until: RELEASE_WEEK_UNTIL });
  if (text.length > THREADS_TEXT_MAX) return res.status(500).json({ error: "длина больше 500", day, length: text.length });

  const key = releaseRedisKey(day);
  if (dry) {
    const stored = await getReleaseKey(key).catch(() => null);
    return res.json({ dry: true, channel: channel.id, day, key, alreadyPosted: stored ? stored : false, length: text.length, text });
  }

  let claimed = false;
  try {
    const stored = await getReleaseKey(key);
    if (stored) return res.json({ skipped: "already posted", day, id: stored });
    if (stored === "") return res.json({ skipped: "публикация уже идёт", day });

    claimed = await claimReleaseKey(key);
    if (!claimed) return res.json({ skipped: "already posted", day, id: (await getReleaseKey(key)) || null });

    // Пост мог выйти, а ключ не записаться: тогда второй раз не публикуем.
    const already = await rememberExisting(channel, text, key);
    if (already) return res.json({ skipped: "already posted", day, id: already });

    let postId: string;
    try {
      postId = (await publishPost(channel, text, TOPIC_TAG)).id;
    } catch (error) {
      if (!postAlreadyPublished(error)) throw error;
      const recovered = await findRecentPostByText(channel, text, null).catch(() => null);
      if (!recovered) throw error;
      postId = recovered;
    }

    await setReleaseKey(key, postId).catch((error) => console.error("release key", briefThreadsError(error)));
    const projectId = channel.projects[0];
    const history = projectId ? await rememberHistory(projectId, text, postId) : false;
    await notify(`✅ Threads-бот (${channel.name}): пост недели выхода в Steam за ${day} опубликован.\n\n${text}`).catch(() => "");
    return res.json({ posted: true, channel: channel.id, day, id: postId, length: text.length, history, text });
  } catch (error) {
    if (claimed && !postAlreadyPublished(error)) {
      await deleteReleaseKey(key).catch((releaseError) => console.error("release unlock", briefThreadsError(releaseError)));
    }
    const message = briefThreadsError(error);
    console.error(message);
    await notify(`❌ Threads-бот (${channel.name}): пост недели выхода в Steam за ${day} не опубликован: ${message}`).catch(() => "");
    return res.status(500).json({ error: message, day });
  }
}
