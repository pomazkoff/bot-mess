import Anthropic from "@anthropic-ai/sdk";
import { OLOID_DEV_NUMBERS_RUBRIC, devNumberProblem, numberTokens } from "./devFacts.js";
import { oloidColorSteer, oloidPromptFacts, recentDetailNote, spatulaProblem, tiredOloidCopyProblem, type OloidPromptFacts } from "./oloidFacts.js";
import { isOloidRotationRubric, provocationProblem, quietProblem, rotationSafetyProblem } from "./oloidRotation.js";
import { BURO_DETECTIVE_LOOKBACK, BURO_DETECTIVE_REFS, factsFor, forbiddenFor, mentionsPrice, mskCalendarDay, OLOID_APP_STORE_CODES, OLOID_APP_STORE_PROMO_RUBRIC, OLOID_APP_STORE_RUBRIC, OLOID_PROVOCATION_RUBRIC, OLOID_STEAM_URL, OLOID_VKPLAY_FROM, OLOID_VKPLAY_RUBRIC, oloidRedeemUrl, promoActive, redactAppStoreCodes, type DetectiveRef, type Project, type Rubric } from "./projects.js";
import { OLOID_STEAM_RUBRIC, foreignSteamLinkProblem, steamReleaseProblem } from "./steam.js";
import type { HistoryItem } from "./store.js";

const client = new Anthropic(); // ANTHROPIC_API_KEY из env
const MODEL = process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
// Лимит Threads — 500 символов поля text. Адрес считается целиком: Threads его не сокращает.
// Эмодзи считаются по байтам UTF-8, поэтому держим запас и режем обычную длину на 450.
const MAX_LEN = 450;
// У Sonnet 5.5 thinking включён по умолчанию и расходует тот же max_tokens:
// с маленьким лимитом ответ обрезается или приходит пустым.
const MAX_TOKENS = 16000;

// Ответ строго по JSON-схеме (structured outputs). Обрыв или отказ модели — ошибка, а не «пустой» пост.
async function askJson<T>(system: string, user: string, schema: Record<string, unknown>): Promise<T> {
  const r = await client.messages.create({
    model: MODEL,
    max_tokens: MAX_TOKENS,
    system,
    messages: [{ role: "user", content: user }],
    output_config: { format: { type: "json_schema", schema } },
  });
  if (r.stop_reason !== "end_turn") throw new Error(`Claude остановился: ${r.stop_reason}`);
  return JSON.parse(r.content.map((b) => (b.type === "text" ? b.text : "")).join(""));
}

// ---------- Генерация ----------

export type DraftHints = {
  quiet?: boolean; // без ссылки и без призыва
  toneNote?: string;
  dateSteer?: string;
  devFact?: string; // единственный числовой факт рубрики dev-numbers
  wantPoll?: boolean;
  characterLine?: string;
  shownNote?: string; // карусель или ролик: описать видимое
  provocation?: boolean;
  formatNote?: string; // формат провокации: спор, сторона, непопулярное мнение, «а вы бы»
  promoAngle?: PromoAngle; // угол поста appstore-promo (pickPromoAngle)
  promoAttempt?: number; // номер попытки appstore-promo: у каждой свой приём начала и финала
  promoRejected?: string[]; // отклонённые варианты этого запуска — не повторять
  extraTheme?: string; // внеплановый пост «Олоида» на заданную тему (/api/cron?theme=…)
  extraLink?: string; // единственная ссылка внепланового поста вместо utm-ссылки (/api/cron?link=…)
  extraCode?: string; // код, который внеплановый пост содержит дословно, заглавными (/api/cron?code=…)
  vkAngle?: VkPlayAngle; // угол поста vkplay (pickVkPlayAngle)
  vkAttempt?: number; // номер попытки vkplay: у каждой свой приём начала
  vkRejected?: string[]; // отклонённые варианты vkplay этого запуска
  factPack?: OloidPromptFacts | null; // факты «Олоида», выбранные makeDraft (id уходят в историю)
  editorialSteer?: string; // дневник, кадр или отзыв: единственный одобренный источник
  suppressLink?: boolean; // отзыв: ссылку и цитату ставит код, не модель
  copySteer?: string; // заход и вариант последней строки «Олоида»
  studioFacts?: string[]; // паспорт личного блога: кто говорит и один факт
  studioSteer?: string;
  studioLink?: string; // единственная ссылка поста @pomazkof
  studioNoLink?: boolean;
};

/** Внеплановый пост с заданным кодом: код должен стоять ровно так, заглавными. */
export function extraCodeProblem(text: string, code: string): string | null {
  return text.includes(code) ? null : `нет кода ${code} — вставь его ровно так, заглавными, без изменений`;
}

/** Любое написание кода (без учёта регистра) — ровно заданный код. */
export function restoreExtraCode(text: string, code: string): string {
  return text.replace(new RegExp(code, "gi"), code);
}

/** Текст без заданного кода — для антиповтора. */
export function stripExtraCode(text: string, code: string): string {
  return text.replace(new RegExp(code, "gi"), " ");
}

// ---------- appstore-promo: углы, заходы, концовки ----------

/** Угол поста с кодом. fact — допустимый факт только для этого угла, checkNote — поправка фактчека. Без спойлеров. */
export type PromoAngle = { id: string; label: string; steer: string; mark: RegExp; fact?: string; checkNote?: string };

export const PROMO_ANGLES: PromoAngle[] = [
  { id: "spb", label: "Угол: настоящий Петербург", mark: /петербург|питер|двор|доходн|улиц/iu,
    steer: "настоящий Петербург: действие идёт в Санкт-Петербурге 2018 года — дворы-колодцы, доходные дома, мокрые улицы. одна городская деталь, без сюжета." },
  { id: "painting", label: "Угол: визуал в стиле масляной живописи", mark: /живопис|охр|маслян|визуал/iu,
    steer: "визуал в стиле масляной живописи: приглушённая тёплая охра, интерфейс теплеет или холодеет по свету сцены. пиши только «в стиле масляной живописи», не «нарисовано маслом»." },
  { id: "voice", label: "Угол: озвучка актёрами", mark: /озвуч|актёр|актер|голос/iu,
    steer: "озвучка: персонажей озвучили актёры, большая часть текста — внутренний голос Егора. не пиши про наушники, шаги и про то, что звук — половина игры или работы." },
  { id: "guitar", label: "Угол: саундтрек на сольной акустической гитаре", mark: /гитар|tlenum|саундтрек|музык/iu,
    steer: "саундтрек: только сольная акустическая гитара, других инструментов нет. имя автора музыки не называй. одна фраза, как это слышится вечером. про шаги и про «половину игры» не пиши.",
    fact: "Саундтрек «Олоида» — только сольная акустическая гитара, других инструментов нет.",
    checkNote: "Допустимо, что саундтрек — только сольная акустическая гитара. Имя автора музыки отклоняй. Шаги и формулировку, что звук — половина игры или работы, отклоняй.\n" },
  { id: "kommunalki", label: "Угол: экскурсии по коммуналкам", mark: /экскурси|коммунал/iu,
    steer: "ради игры команда ходила на экскурсии по петербургским коммуналкам: одна бытовая деталь оттуда (кухня, коридор, звонки у двери), без сюжета." },
  { id: "choices", label: "Угол: решения игрока", mark: /выбор|решени|концовк/iu,
    steer: "решения игрока: выборы запоминаются и переходят в следующие эпизоды. одной общей фразой, не называя ни одного выбора, его последствий и концовок.",
    checkNote: "В этом посте допустима одна общая фраза, что выборы игрока запоминаются и переходят в следующие эпизоды — это факт. Конкретные выборы, их последствия и концовки — отклоняй.\n" },
  { id: "mystery", label: "Угол: мистический детектив", mark: /мисти|загадк|тайн|детектив/iu,
    steer: "мистический детектив: одна странная деталь или вопрос без разгадки. не хоррор, без поворотов сюжета, тайной комнаты и природы артефакта." },
  { id: "plot", label: "Угол: многослойный сюжет", mark: /не одно дно|под каждым ответом|многослойн/iu,
    steer: "сюжет многослойный: под ответом новый вопрос. одна фраза, без поворотов, убийцы и разгадки.",
    fact: "Сюжет многослойный: под каждым ответом прячется новый вопрос.",
    checkNote: "Допустима одна фраза, что сюжет многослойный и под ответом прячется новый вопрос. Повороты, убийц и разгадки отклоняй.\n" },
  { id: "characters", label: "Угол: объёмные герои", mark: /своя причина молчать|свои страхи|объ[её]мн\p{L}*\s+геро/iu,
    steer: "герои объёмные: у каждого своя правда, страх и причина молчать. биографии и секреты не выдумывай.",
    fact: "Герои необычные и объёмные: у каждого своя правда, свои страхи и своя причина молчать.",
    checkNote: "Допустимо, что герои объёмные: своя правда, страхи и причина молчать. Биографии, которых нет в фактах, отклоняй.\n" },
  { id: "gripping", label: "Угол: сел на полчаса", mark: /полчаса|встаёшь через три|думать о нём будете/iu,
    steer: "шутка: садишься на полчаса, а встаёшь через три. это факт прохождения около 2–3 часов, не новая цифра. цену не называй.",
    fact: "Прохождение занимает около 2–3 часов.",
    checkNote: "«Полчаса» и «через три» — шутка про факт прохождения около 2–3 часов. Другие длительности и цену отклоняй.\n" },
  { id: "family-time", label: "Угол: семья и время", mark: /семья, время и одна старая|помнит больше, чем все/iu,
    steer: "семья, время и старая квартира, которая помнит больше, чем жильцы. что именно она помнит и как устроено время — не объясняй. цену не называй.",
    fact: "Старая квартира в истории связана с семьёй и со временем.",
    checkNote: "Допустима фраза про семью, время и старую квартиру, которая помнит больше, чем жильцы. Что именно она помнит, механизм времени и разгадки — отклоняй. Цену отклоняй.\n" },
];

// Описания приёмов, не текст: ни повелительного наклонения, ни готовых фраз — модель их не копирует.
const PROMO_OPENINGS = [
  "приём «город»: первая строка — обращение к Петербургу или к любителям медленных историй, сразу за ним деталь угла",
  "приём «вопрос»: первая строка — вопрос читателю, связанный с углом",
  "приём «сцена»: одно место, звук или свет из угла; о коде — только во втором абзаце",
  "приём «новость команды»: короткая новость от лица команды («мы…»), без слов «дарим» и «раздаём»",
  "приём «наблюдение»: бытовая деталь (вечер, старый дом, дорога домой) и мостик к игре",
  "приём «странная деталь»: одна необъяснённая деталь из угла, без разгадки",
];
const PROMO_CLOSINGS = [
  "финал-вопрос по теме угла вместе с просьбой об отзыве",
  "финал о скорости: код у того, кто успел, и просьба рассказать о впечатлениях",
  "финал «на вечер»: сыграть сегодня и вернуться с отзывом",
  "финал «первая глава»: честный отзыв после первой главы",
  "финал одной короткой фразой: тот, кто забрал код, пишет пару слов",
  "финал близко к смыслу «глубокий сюжет, живые герои и гитара», без цены и без имени автора музыки",
  "финал про длительность: первый эпизод около 2–3 часов и думать об этом дольше, без цены",
];

const dayIndex = (now: Date) => Math.floor(Date.parse(`${mskCalendarDay(now)}T00:00:00Z`) / 86_400_000);
const isAppStorePost = (h: HistoryItem) => h.project === "oloid" && (h.rubric === OLOID_APP_STORE_RUBRIC || h.rubric === OLOID_APP_STORE_PROMO_RUBRIC);

/** Угол, который дольше всех не был в постах App Store (по теме или по словам текста); ничья — по дате МСК. */
export function pickPromoAngle(history: HistoryItem[], now: Date, exclude: string[] = [], wanted?: string): PromoAngle {
  const pool = PROMO_ANGLES.filter((a) => !exclude.includes(a.id));
  const list = pool.length ? pool : PROMO_ANGLES;
  const forced = wanted && list.find((a) => a.label.toLowerCase().includes(wanted) || a.id === wanted);
  if (forced) return forced;
  const posts = history.filter(isAppStorePost);
  const age = (a: PromoAngle) => {
    const i = posts.findIndex((h) => h.topic === a.label || a.mark.test(stripPromoBoilerplate(h.text)));
    return i < 0 ? Infinity : i;
  };
  const start = dayIndex(now) % list.length;
  const rotated = [...list.slice(start), ...list.slice(0, start)];
  return rotated.reduce((best, a) => (age(a) > age(best) ? a : best));
}

// ---------- vkplay: углы и приёмы начала ----------

/** Угол поста VK Play. Только то, что есть в фактах; без спойлеров. Не новость о выходе. */
export type VkPlayAngle = { id: string; label: string; steer: string; mark: RegExp };

export const VK_PLAY_ANGLES: VkPlayAngle[] = [
  { id: "spb", label: "VK Play: Петербург 2018 года", mark: /петербург|питер|двор|доходн|улиц/iu,
    steer: "Петербург: действие идёт в Санкт-Петербурге 2018 года. одна городская деталь из фактов или кадра, без сюжета." },
  { id: "kommunalka", label: "VK Play: коммуналка", mark: /коммунал|кухн|коридор|сосед/iu,
    steer: "коммуналка: одна бытовая деталь старой квартиры из фактов или кадра (кухня, коридор, комната), без сюжета." },
  { id: "painting", label: "VK Play: визуал в стиле масляной живописи", mark: /живопис|маслян|охр|визуал/iu,
    steer: "визуал в стиле масляной живописи: тёплый приглушённый свет. пиши только «в стиле масляной живописи», не «нарисовано маслом»." },
  { id: "voice", label: "VK Play: озвучка актёрами", mark: /озвуч|актёр|актер|голос/iu,
    steer: "озвучка: персонажей озвучили актёры, большая часть текста — внутренний голос Егора. без наушников, без шагов и без формулы, что звук — половина игры или работы." },
  { id: "hands", label: "VK Play: мини-игра движением руки", mark: /мини-игр|движени\p{L}* рук|рукой/iu,
    steer: "мини-игра движением руки — только как в фактах, одной фразой, без того, что в ней найдено." },
  { id: "mystery", label: "VK Play: мистический детектив", mark: /мисти|загадк|тайн|детектив/iu,
    steer: "мистический детектив: одна странная деталь или вопрос без разгадки. не хоррор, без поворотов сюжета, тайной комнаты и природы артефакта." },
  { id: "evening", label: "VK Play: история на один вечер", mark: /вечер|не спеша|медленн|спокойн/iu,
    steer: "медленная история на вечер: настроение, а не список фич. длительность — только если факт про 2–3 часа есть в этом посте." },
  { id: "who", label: "VK Play: кому зайдёт", mark: /кому зайд|если вы любите|если любите|для тех, кто/iu,
    steer: "кому зайдёт: тем, кто любит медленные истории, старые дома или петербургские дворы. одна-две приметы читателя, без рекламных слов." },
  { id: "guitar", label: "VK Play: сольная акустическая гитара", mark: /гитар|саундтрек/iu,
    steer: "саундтрек: только сольная акустическая гитара, других инструментов нет. имя автора музыки не называй. цену не называй." },
  { id: "plot", label: "VK Play: многослойный сюжет", mark: /не одно дно|под каждым ответом|многослойн/iu,
    steer: "сюжет многослойный: под ответом новый вопрос. одна фраза, без поворотов и разгадки. цену не называй." },
  { id: "characters", label: "VK Play: объёмные герои", mark: /своя причина молчать|свои страхи|объ[её]мн/iu,
    steer: "герои объёмные: своя правда, страх и причина молчать. биографии не выдумывай. цену не называй." },
  { id: "gripping", label: "VK Play: сел на полчаса", mark: /полчаса|встаёшь через три/iu,
    steer: "шутка: садишься на полчаса, а встаёшь через три. это прохождение около 2–3 часов, если этот факт есть в посте. цену не называй." },
  { id: "family-time", label: "VK Play: семья и время", mark: /семья, время|помнит больше, чем все/iu,
    steer: "семья, время и старая квартира. что именно она помнит — не раскрывай. цену не называй." },
];

// Описания приёмов, не текст: модель их не копирует. Ни одного «вышел/теперь на VK Play».
const VK_PLAY_OPENINGS = [
  "приём «вопрос»: первая строка — вопрос читателю по углу; VK Play — дальше, не в первой строке",
  "приём «сцена»: первая строка — одно место, звук или свет из угла, без названия игры",
  "приём «наблюдение»: бытовая деталь (вечер, старый дом, дорога домой) и мостик к игре",
  "приём «странная деталь»: одна необъяснённая деталь из угла, без разгадки",
  "приём «читатель»: первая строка описывает читателя, которому зайдёт игра, без слова «если» в начале",
  "приём «короткая фраза»: первая строка — два-четыре слова про угол, без глаголов выхода и без названия площадки",
];

const isVkPlayPost = (h: HistoryItem) => h.project === "oloid" && h.rubric === OLOID_VKPLAY_RUBRIC;

/** Сколько последних постов VK Play сверяем по началу. */
export const VK_PLAY_OPENING_LOOKBACK = 10;

/** Угол VK Play: дольше всех не выходивший (по vkAngle, теме или словам текста); ничья — по дате МСК. */
export function pickVkPlayAngle(history: HistoryItem[], now: Date, exclude: string[] = [], wanted?: string): VkPlayAngle {
  const pool = VK_PLAY_ANGLES.filter((a) => !exclude.includes(a.id));
  const list = pool.length ? pool : VK_PLAY_ANGLES;
  const forced = wanted && list.find((a) => a.label.toLowerCase().includes(wanted) || a.id === wanted);
  if (forced) return forced;
  const posts = history.filter(isVkPlayPost);
  const age = (a: VkPlayAngle) => {
    const i = posts.findIndex((h) => h.vkAngle === a.id || h.topic === a.label || (!h.vkAngle && a.mark.test(h.text)));
    return i < 0 ? Infinity : i;
  };
  const start = dayIndex(now) % list.length;
  const rotated = [...list.slice(start), ...list.slice(0, start)];
  return rotated.reduce((best, a) => (age(a) > age(best) ? a : best));
}

/** Первая непустая строка поста без ссылок, в нижнем регистре. */
export function firstLine(text: string): string {
  const line = text
    .replace(/https?:\/\/\S+/g, " ")
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  return (line ?? "").toLowerCase().replace(/\s+/g, " ");
}

const openingWords = (line: string) => line.replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);

// Новостная рамка «вышел на VK Play» — то, от чего уходим.
const VK_PLAY_NEWS = /(?<![\p{L}])(?:выш(?:ел|ла|ло|ли)|выкатил\p{L}*|довезл\p{L}*|привезл\p{L}*|добрал\p{L}*|выпустил\p{L}*|дождал\p{L}*|приехал\p{L}*|релиз\p{L}*|теперь\s+(?:и\s+)?на)(?![\p{L}])/iu;

/** Пост VK Play: новостная рамка или начало, как у одного из последних постов VK Play. */
export function vkPlayOpeningProblem(text: string, history: readonly HistoryItem[]): string | null {
  const first = firstLine(text);
  if (!first) return null;
  if (VK_PLAY_NEWS.test(first)) return "первая строка — не новость о выходе: без «вышел», «выкатили», «довезли», «теперь на VK Play». Начни с угла поста";
  const words = openingWords(first);
  const lead = words.slice(0, 3).join(" ");
  const a = trigrams(first);
  for (const h of history.filter(isVkPlayPost).slice(0, VK_PLAY_OPENING_LOOKBACK)) {
    const prev = firstLine(h.text);
    if (!prev) continue;
    const prevWords = openingWords(prev);
    if (words.length >= 3 && prevWords.length >= 3 && prevWords.slice(0, 3).join(" ") === lead) {
      return `начало «${lead}…» уже было у поста VK Play от ${h.at.slice(0, 10)}. Начни по-другому`;
    }
    const b = trigrams(prev);
    let inter = 0;
    for (const x of a) if (b.has(x)) inter++;
    if (inter / (a.size + b.size - inter || 1) >= 0.5) return `первая строка похожа на начало поста VK Play от ${h.at.slice(0, 10)}. Начни по-другому`;
  }
  return null;
}

function vkPlayNote(angle: VkPlayAngle | undefined, history: HistoryItem[], now: Date, attempt = 0, rejectedDrafts: string[] = []): string {
  const opening = VK_PLAY_OPENINGS[(dayIndex(now) + attempt * 2) % VK_PLAY_OPENINGS.length];
  const starts = history
    .filter(isVkPlayPost)
    .slice(0, VK_PLAY_OPENING_LOOKBACK)
    .map((h) => firstLine(h.text))
    .filter(Boolean)
    .map((l) => `— ${l}`)
    .join("\n");
  const tried = rejectedDrafts.slice(-3).map((t) => `— ${firstLine(t)}`).join("\n");
  return `${angle ? `Угол этого поста: ${angle.steer}\n` : ""}Построение начала: ${opening}.
Это описание построения, не текст: слова «угол», «приём», «построение» в пост не переносить.
Не начинай с новости о выходе и не пиши «вышел», «выкатили», «довезли», «теперь на VK Play».
${starts ? `Начала недавних постов VK Play — первая строка должна быть другой по словам и по построению:\n${starts}\n` : ""}${tried ? `Отклонённые начала этого запуска:\n${tried}\n` : ""}`;
}

function promoCodeNote(code: string, angle: PromoAngle | undefined, history: HistoryItem[], now: Date, attempt = 0, rejectedDrafts: string[] = []): string {
  const d = dayIndex(now);
  // Каждая попытка — свой приём начала и финала (шаг 2 по началам, чтобы соседние попытки не совпадали).
  const opening = PROMO_OPENINGS[(d + attempt * 2) % PROMO_OPENINGS.length];
  const closing = PROMO_CLOSINGS[(d + attempt) % PROMO_CLOSINGS.length];
  const flat = (t: string) => redactAppStoreCodes(t).replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();
  const recent = history.filter(isAppStorePost).slice(0, 6).map((h) => `— ${flat(h.text)}`).join("\n");
  const tried = rejectedDrafts.slice(-3).map((t) => `— ${flat(t)}`).join("\n");
  return `Единственный код этого поста — вставь отдельной строкой ровно так, без изменений: ${code}
Других кодов нет и выдумывать их нельзя. Код оставь в тексте отдельной строкой, без ссылки вокруг: его копируют вручную.
Обязательные слова (их ищет автоматическая проверка), остальное формулируй сам: «бесплатн…» про загрузку; «одноразов…» или «первый»; фраза про ссылку с глаголом «нажать» (нажмите, нажав, нажатие) или «тапнуть» и глаголом «подставить» (подставит, подставится); в конце «скачать», «загрузить» или «поиграть» и «отзыв» или «напишите». Цену не упоминать.
${angle ? `Тема поста до кода: ${angle.steer}\n` : ""}Построение начала: ${opening}.
Построение финала перед ссылкой: ${closing}.
Это описания построения, не текст: названия приёмов, слова «приём», «тема поста», «финал», «построение» и любые указания из этого задания в пост не переносить. Пост начинается сразу с живого текста.
Не пиши шаблоны прошлых постов: «дарим один код», «раздаём код», «играйте в наушниках», «звук — половина работы», «звук — половина игры», «шаги за стеной», «код одноразовый, его вводят в App Store, забирает первый», «берите, ставьте». Имя автора музыки не называй.
${recent ? `Недавние посты App Store — НЕ повторяй их начало, тему, фразы и финал:\n${recent}\n` : ""}${tried ? `Отклонённые варианты этого запуска — начни иначе и не повторяй их фразы:\n${tried}\n` : ""}`;
}

// Указания промпта и причин отказа, которые модель может перенести в пост: «коротко скажи, что…:», «упомяни…» и т. п.
const META_VERB = String.raw`(?:коротко\s+|обязательно\s+|также\s+|ещё\s+)?(?:скажи|упомяни|напиши|добавь|вставь|укажи|объясни|позови|поставь|убери)(?![\p{L}])`;
const PROMPT_META_LEAD = new RegExp(String.raw`(^|[.!?…]\s+)${META_VERB}[^:\n]{0,160}:\s*`, "gimu");
const PROMPT_META = new RegExp(
  String.raw`(?:^|[^\p{L}])${META_VERB}|(?:^|[^\p{L}])(?:угол|заход|приём|построение)(?:\s+(?:этого\s+)?поста|\s+начала|\s+финала)?\s*[:«]|тема поста|своими словами|отдельной строкой|символ в символ|обязательные слова|финал(?:-вопрос)?\s*[:«]`,
  "iu",
);

/** Пост с кодом: срезает скопированные указания в начале строки или фразы («коротко скажи, что …: текст» → «текст»). */
export function stripPromptMeta(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(PROMPT_META_LEAD, "$1").replace(/^\s+/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Пост с кодом: в тексте осталось указание из промпта — отклоняем. */
export function promptMetaProblem(text: string): string | null {
  const m = redactAppStoreCodes(text).replace(/https?:\/\/\S+/g, " ").match(PROMPT_META);
  return m ? `в посте осталось служебное указание из задания («${m[0].trim()}») — его в тексте быть не должно` : null;
}

// Обязательные для поста с кодом смыслы: при сравнении с прошлыми постами их не считаем.
const PROMO_REQUIRED = /бесплатн|одноразов|перв(?:ый|ым|ой)|подстав|примен|окаж|нажм|нажат|нажим|нажав|тапн|ссылк|скач|загруз|поигра|отзыв|пару слов|как вам|app\s*store|iphone|ipad|айфон/iu;

/** Текст поста App Store без кода, ссылок и коротких обязательных фраз — то, что остаётся для антиповтора. */
export function stripPromoBoilerplate(text: string): string {
  return redactAppStoreCodes(text)
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\[код\]/g, " ")
    .split(/(?<=[.!?…])\s+|\n+/u)
    .map((s) => s.trim())
    .filter((s) => s && !(PROMO_REQUIRED.test(s) && s.length <= 90))
    .join("\n");
}

export async function draftPost(
  p: Project,
  rubric: Rubric,
  history: HistoryItem[],
  now: Date,
  feedback?: string,
  topic?: string,
  voiceNote?: string, // поправка голоса для аккаунта (см. lib/channels.ts)
  linkContent?: string, // utm_content: аккаунт-рубрика
  pictureNote?: string, // что на приложенной картинке
  detectiveHint?: string, // заданная мемная отсылка «Бюро» (стиль, не факт)
  promoCode?: string, // один код только этого поста; в систему и в другие рубрики не попадает
  hints?: DraftHints,
): Promise<{ text: string; options?: string[] }> {
  // Код и redeem-ссылка — только у appstore-promo. В остальные рубрики код не попадает, даже если его передали.
  const code = rubric.id === OLOID_APP_STORE_PROMO_RUBRIC ? promoCode : undefined;
  const link = code ? oloidRedeemUrl(code) : hints?.extraLink ?? (rubric.link ?? p.link)(now, linkContent);
  const recent = history
    .filter((h) => h.project === p.id)
    .slice(0, 12)
    .map((h) => `— ${redactAppStoreCodes(h.text)}${h.pollOptions?.length ? ` [опрос: ${h.pollOptions.join(" | ")}]` : ""}`)
    .join("\n");
  const season = p.seasonalHint?.(now);
  const quiet = hints?.quiet === true;
  const wantPoll = hints?.wantPoll === true;
  const provocation = hints?.provocation === true;
  const jsonShape = wantPoll ? '{"text": "текст поста", "options": ["вариант", "вариант"]}' : '{"text": "текст поста"}';

  const passport = hints?.studioFacts?.length ? hints.studioFacts : factsFor(p, now, rubric.id);
  const factPack = hints?.studioFacts?.length ? null : hints?.factPack !== undefined ? hints.factPack : p.id === "oloid" ? oloidPromptFacts(passport, history, now, { rubricId: rubric.id, topic }) : null;
  const system = `Ты пишешь посты для Threads от лица автора проекта «${p.name}». Пишешь по-русски.

ГОЛОС:
${p.voice}
${voiceNote ? `\nАККАУНТ:\n${voiceNote}\n` : ""}
ФАКТЫ (единственный допустимый источник утверждений о проекте):
${[...(factPack?.facts ?? passport), ...(code && hints?.promoAngle?.fact ? [hints.promoAngle.fact] : [])].map((f) => `• ${f}`).join("\n")}

ЗАПРЕЩЕНО:
${forbiddenFor(p, rubric.id, now).map((f) => `• ${f}`).join("\n")}
• Любые утверждения о проекте, которых нет в фактах. Если не уверен — не пиши.
${p.id === "buro" ? "\nМемная отсылка к детективному фильму, сериалу или персонажу — шутка в голосе, не утверждение о проекте. Цитату не выдавай за факт о «Бюро», не приписывай чужому герою и не намекай, что сервис сделан по этому фильму.\n" : ""}

ФОРМАТ: до ${MAX_LEN} символов вместе со ссылкой${p.id === "oloid" ? " (пустые строки между абзацами тоже считаются — пиши короткими абзацами по одной-две связанные фразы, не разбивай каждую фразу отдельной строкой)" : p.id === "studio" ? " (пиши коротко: обычно 100–250 символов без ссылки, один-два абзаца)" : ""}. Живой текст, не пресс-релиз. Ответь ТОЛЬКО JSON без markdown:
${jsonShape}`;

  const linkLine = hints?.studioLink
    ? `В самом конце, после пустой строки, поставь ссылку ровно так, без точки и без других адресов: ${hints.studioLink}`
    : hints?.studioNoLink
      ? "Ссылку не ставь и не пиши адрес сайта или магазина. Вопрос читателю можно."
      : hints?.suppressLink
    ? "Ссылку не ставь и не пиши адрес. Не ставь ёлочки и не цитируй чужой текст: цитату, ник и ссылку добавит код."
    : provocation && quiet
    ? "Ссылку не ставь и не показывай адрес. Не зови скачать, зайти на сайт, перейти или поиграть по ссылке. Это спор, не реклама. Последняя строка — вопрос или тезис, с которым хочется поспорить, даже если голос выше просит приглашение на сайт."
    : provocation
      ? `В самом конце, после пустой строки, поставь ссылку ровно так, без изменений: ${link} Это не реклама: не зови скачать, не пиши «переходи» и «по ссылке», цену не называй. Последняя строка перед ссылкой — вопрос для спора, новыми словами.`
    : quiet
    ? "Ссылку не ставь и не показывай адрес. Не зови скачать, зайти на сайт, перейти или поиграть по ссылке. Это разговор: наблюдение или вопрос читателю. Последняя строка — не приглашение на сайт, даже если голос выше просит приглашение."
    : p.requireLink
      ? `Обязательно поставь в конце ссылку ровно так, без изменений: ${link}`
      : rubric.id === "question"
        ? "Ссылку не ставь."
        : `Если уместно, поставь в конце ссылку ровно так, без изменений: ${link}`;

  const user = `Рубрика: ${rubric.brief}
${topic ? `Тема поста: ${topic}` : ""}
${factPack ? oloidColorSteer(factPack.color, rubric.id) : ""}${factPack && !hints?.editorialSteer ? recentDetailNote(history) : ""}
${hints?.editorialSteer ?? ""}
${hints?.formatNote ? `Формат этого поста: ${hints.formatNote}` : ""}
${hints?.toneNote ? `Тон слота: ${hints.toneNote}` : ""}
${hints?.copySteer ? `${hints.copySteer}\n` : ""}${hints?.studioSteer ? `${hints.studioSteer}\n` : ""}
${hints?.extraTheme ? `Тема этого внепланового поста: ${hints.extraTheme}; свяжи её с фактами об игре, ничего не выдумывай.` : ""}
${hints?.extraCode ? `Обязательно вставь в пост код ровно так, заглавными, без изменений и без ссылки вокруг: ${hints.extraCode}` : ""}
${hints?.extraLink ? `Единственная ссылка этого поста — ${hints.extraLink}, отдельным абзацем в конце. Других ссылок и адресов не ставь.` : ""}
${hints?.dateSteer ? `Повод дня (одна обычная публикация, без новых фактов): ${hints.dateSteer}` : ""}
${hints?.devFact ? `ЕДИНСТВЕННЫЙ числовой факт этого поста. Другие числа из фактов проекта не копируй:\n• ${hints.devFact}` : ""}
${hints?.characterLine ? `Единственная допустимая реплика, дословно и в кавычках: ${hints.characterLine}` : ""}
${hints?.shownNote ? `${hints.shownNote} Если в кадре есть деталь из списка недавних — не называй её, опиши другую видимую.` : pictureNote ? `К посту будет приложена картинка из игры: ${pictureNote}. Можно опереться на одну её деталь, если её нет в списке недавних деталей. Не описывай картинку целиком, не пиши «на картинке» и не добавляй того, чего на ней нет.` : ""}
${wantPoll ? (provocation
  ? "К посту будет опрос Threads: 2–4 варианта, каждый от 1 до 25 символов и не длиннее 25 байт UTF-8 (кириллица — два байта, держи вариант короче 13 букв), без цифр, ссылок, цены, политики, религии и оскорблений. Варианты — короткие стороны спора, не факты об игре. В тексте задай вопрос и не перечисляй варианты списком."
  : "К посту будет опрос Threads: 2–4 варианта, каждый от 1 до 25 символов и не длиннее 25 байт UTF-8 (кириллица — два байта, держи вариант короче 13 букв), без цифр, ссылок, цены и спойлеров. Варианты — короткие ответы читателя, не факты об игре. В тексте задай вопрос и не перечисляй варианты списком.") : ""}
${linkLine}
${code ? promoCodeNote(code, hints?.promoAngle, history, now, hints?.promoAttempt, hints?.promoRejected) : ""}
${rubric.id === OLOID_VKPLAY_RUBRIC && p.id === "oloid" ? vkPlayNote(hints?.vkAngle, history, now, hints?.vkAttempt, hints?.vkRejected) : ""}
${season ? `Сезонный повод (по желанию): ${season}` : ""}
${detectiveHint ? `Обязательная отсылка в этом посте (мем, не факт о проекте и не связь с фильмом): ${detectiveHint}` : ""}

Недавние посты — НЕ повторяй их заходы, формулировки, структуру${p.id === "buro" ? " и мемную детективную отсылку" : ""}${p.id === "oloid" ? (quiet ? " и последнюю строку" : " и последнюю строку перед ссылкой") : ""}:
${recent || "(пока нет)"}
${oloidEndingHint(p.id, history)}
${feedback ? `\nПредыдущий вариант отклонён: ${feedback}. Исправь.` : ""}`;

  const parsed = await askJson<{ text: string; options?: string[] }>(
    system,
    user,
    wantPoll
      ? {
          type: "object",
          properties: { text: { type: "string" }, options: { type: "array", items: { type: "string" } } },
          required: ["text", "options"],
          additionalProperties: false,
        }
      : {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
          additionalProperties: false,
        },
  );
  const trimmed = parsed.text.trim();
  // Формат — до ruleCheck: пустые строки входят в лимит 450.
  // Сначала вёрстка (края строк), потом строчные: заглавная должна стоять в начале строки, а не после пробелов.
  const formatted = p.id === "oloid" ? lowercaseSentenceStarts(normalizeOloidParagraphs(trimmed)) : p.id === "studio" ? normalizeOloidParagraphs(trimmed) : trimmed;
  // Строчный стиль не трогает заданный код: возвращаем его ровно в исходном виде.
  const text = hints?.extraCode ? restoreExtraCode(formatted, hints.extraCode) : formatted;
  const options = wantPoll ? parsed.options?.map((option) => option.trim()).filter(Boolean) : undefined;
  return { text, options };
}

// Строчный стиль «Олоида»: первая буква поста, строки и фразы — строчная.
// Имена собственные из короткого списка не трогаем. Середину фразы не переписываем.
const OLOID_PROPER =
  /^(?:олоид\p{L}*|егор\p{L}*|яковлев\p{L}*|вер(?:а|ы|е|у|ой)|алик(?:а|у|ом|е)?|фед(?:я|и|е|ю|ей)|следовател\p{L}*|следак(?:а|у|ом|е)?|старушк\p{L}*|бабушк\p{L}*|сон(?:я|и|е|ю|ей)|disco|elysium|steam|android|ios|app|серафим\p{L}*|павловн\p{L}*|конюшенн\p{L}*|исаакиевск\p{L}*|зайчик\p{L}*|петербург(?:а|у|е|ом)?|санкт-петербург(?:а|у|е|ом)?|питер(?:а|у|е|ом)?|лиза|лизы|лизе|лизу|лизой|витя|вити|вите|витю|витей|тонет(?:а|у|е|ом)|ren|vk|mazkof)$/iu;

export function lowercaseSentenceStarts(text: string): string {
  const urls: string[] = [];
  const codes: string[] = [];
  let masked = text.replace(/https?:\/\/\S+/g, (u) => {
    urls.push(u);
    return `\uE000${urls.length - 1}\uE000`;
  });
  if (OLOID_APP_STORE_CODES.length) {
    masked = masked.replace(new RegExp(OLOID_APP_STORE_CODES.join("|"), "g"), (c) => {
      codes.push(c);
      return `\uE001${codes.length - 1}\uE001`;
    });
  }
  const fixed = masked.replace(
    /(^|[\n\r]|[.!?…]+[^\S\n]*)([«"„“']*)(\p{Lu})(\p{Lu}*)/gu,
    (full, lead: string, quotes: string, first: string, restCaps: string, offset: number, whole: string) => {
      const rest = whole.slice(offset + lead.length + quotes.length);
      if (/^Что было, то и будет/iu.test(rest)) return full;
      const word = rest.match(/^\p{L}+(?:-\p{L}+)?/u)?.[0] ?? first;
      // Фраза «ИИ использовался как инструмент» должна остаться с заглавными ИИ, не «Ии».
      if (/^ии$/iu.test(word)) return lead + quotes + "ИИ";
      const head = first + restCaps;
      if (OLOID_PROPER.test(word)) {
        // «ПЕТЕРБУРГ» → «Петербург»; латиницу вроде VK не трогаем
        if (head === word && /^[А-ЯЁ]{2,}$/.test(word)) return lead + quotes + word[0] + word.slice(1).toLowerCase();
        return full;
      }
      // целиком, иначе первая буква даёт «чМ»
      if (head === word && /^\p{Lu}{2,}$/u.test(word)) return lead + quotes + word.toLowerCase();
      return lead + quotes + first.toLowerCase() + restCaps;
    },
  ).replace(
    // Строчное «ии» в начале фразы тоже поднимаем до «ИИ»: regex выше ловит только заглавную.
    /(^|[\n\r]|[.!?…]+[^\S\n]*)([«"„“']*)ии(?![\p{L}])/giu,
    (_full, lead: string, quotes: string) => `${lead}${quotes}ИИ`,
  );
  return fixed
    .replace(/\uE000(\d+)\uE000/g, (_m, i: string) => urls[Number(i)])
    .replace(/\uE001(\d+)\uE001/g, (_m, i: string) => codes[Number(i)]);
}

// «Олоид»: абзацы не режем. Подравниваем только вёрстку:
// обрезаем края строк, одиночный перенос между абзацами делаем пустой строкой,
// три и больше переносов схлопываем в одну пустую, ссылку ставим после ровно одной пустой строки.
export function normalizeOloidParagraphs(text: string): string {
  let s = text.replace(/\r\n?/g, "\n").trim();
  const urls: string[] = [];
  s = s.replace(/https?:\/\/\S+/g, (u) => {
    urls.push(u);
    return "";
  });
  const paragraphs = s
    .split("\n")
    .map((line) => line.replace(/[ \t]{2,}/g, " ").trim())
    .filter(Boolean);
  let out = paragraphs.join("\n\n");
  for (const u of urls) out = out ? `${out}\n\n${u}` : u;
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

// ---------- Механические правила ----------

const EMOJI = /\p{Extended_Pictographic}/gu;
// Названия детективных фильмов и персонажей сюда не входят: для «Бюро» это стиль (BURO_DETECTIVE_REFS).
const BANNED = [
  /уникальн\w* предложени/i, /успей/i, /только сегодня/i, /#\S/, /[А-ЯЁ]{6,}/, /прикрепл/i, /тарковск/i, /звягинцев/i,
  // «Бруклин 9-9»: гэги про sex tape в пост не пускаем
  /sex\s*tape/i, /секс[-\s]?тейп/iu, /(?<![\p{L}])порн/iu,
];

export function ruleCheck(
  text: string,
  p: Project,
  now: Date,
  rubric?: Rubric,
  linkContent?: string,
  promoCode?: string,
  quiet = false,
  devFact?: string,
  extraLink?: string, // внеплановый пост: единственная разрешённая ссылка вместо utm-ссылки
): string | null {
  if (!text) return "пустой текст";
  if (p.id === "oloid") {
    const tool = spatulaProblem(text) ?? tiredOloidCopyProblem(text);
    if (tool) return tool;
  }
  if (text.length > MAX_LEN) return `длина ${text.length} > ${MAX_LEN}`;
  if ((text.match(EMOJI) || []).length > 1) return "больше одного эмодзи";
  if ((p.id === "buro" || p.id === "studio") && /жеглов|штирлиц|пуаро/iu.test(text)) return "Жеглов, Штирлиц и Пуаро не упоминать";
  const withoutUrls = text.replace(/https?:\/\/\S+/g, " ");
  for (const re of BANNED) if (re.test(re.source === "#\\S" ? withoutUrls : text)) return `запрещённый паттерн ${re}`;
  if (p.promo && text.toUpperCase().includes(p.promo.code)) {
    if (!promoActive(p, now)) return `промокод ${p.promo.code} больше не действует — убери его`;
    if (!rubric || !p.promo.rubrics.includes(rubric.id)) return `промокод ${p.promo.code} — только в постах-предложениях, здесь убери`;
  }
  // «помнит больше, чем все её жильцы» — одобренный заход. Остальные «помнит/хранит больше, чем» по-прежнему штамп.
  for (const re of p.stopList ?? []) {
    const sample = re.source.includes("помн") ? text.replace(/помнит больше, чем все е[её] жильц\p{L}*/giu, " ") : text;
    if (re.test(sample)) return `штамп ${re} — перепиши фразу целиком, не синонимом`;
  }
  if (rubric?.id === OLOID_PROVOCATION_RUBRIC) {
    const provocationIssue = provocationProblem(text) ?? provocationNumberProblem(text, factsFor(p, now, rubric.id).join("\n"));
    if (provocationIssue) return provocationIssue;
  }
  if (rubric) {
    const safety = rotationSafetyProblem(text, rubric.id);
    if (safety) return safety;
    const steam = steamWishlistProblem(text, rubric.id);
    if (steam) return steam;
  }
  if (devFact) {
    const numbers = devNumberProblem(text, devFact);
    if (numbers) return numbers;
  }
  // Тихий обычный пост и провокация без ссылки: URL и призыв запрещены. Остальные посты — как раньше.
  if (quiet) {
    const quietIssue = quietProblem(text);
    if (quietIssue && rubric?.id === OLOID_PROVOCATION_RUBRIC && quietIssue.includes("без ссылки")) return "провокация без ссылки: URL нельзя";
    return quietIssue;
  }
  const urls = text.match(/https?:\/\/\S+/g) || [];
  // Белый список — ровно одна ссылка. Обычный App Store: страница приложения.
  // Redeem-ссылка разрешена только рубрике appstore-promo и только с заданным кодом. В остальные посты не пускаем.
  const allowed =
    rubric?.id === OLOID_APP_STORE_PROMO_RUBRIC && promoCode
      ? oloidRedeemUrl(promoCode)
      : extraLink ?? (rubric?.link ?? p.link)(now, linkContent);
  if (urls.some((u) => u.replace(/[.,)]+$/, "") !== allowed)) return `посторонняя или искажённая ссылка — вставь ровно эту: ${allowed}`;
  if (extraLink && urls.length !== 1) return `ссылка должна быть ровно одна: ${extraLink}`;
  if (p.requireLink && urls.length === 0) return "нет обязательной ссылки";
  return null;
}

const APP_STORE_RUBRICS = new Set<string>([OLOID_APP_STORE_RUBRIC, OLOID_APP_STORE_PROMO_RUBRIC]);
const NO_PRICE_RUBRICS = new Set<string>([OLOID_APP_STORE_RUBRIC, OLOID_APP_STORE_PROMO_RUBRIC, OLOID_VKPLAY_RUBRIC, OLOID_PROVOCATION_RUBRIC, OLOID_STEAM_RUBRIC]);
// Эксклюзив App Store: такие формулировки пост отклоняют. «Уже в App Store» и «на iPhone и iPad» без «только» — можно.
// «только раз», «только один раз», «только одному», «только первому» — про одноразовый код, не эксклюзив.
const APP_STORE_EXCLUSIVITY =
  /эксклюзив|ios[-\s]?only|только(?!\s+(?:один\s+)?раз|\s+(?:одн|перв)\p{L}*)[^.\n]{0,50}(?:app\s*store|ios|iphone|ipad|айфон)|(?:app\s*store|ios)[^.\n]{0,60}только(?!\s+(?:один\s+)?раз|\s+(?:одн|перв)\p{L}*)|других\s+платформ|других\s+площадк|больше\s+нигде|нигде\s+больше|единственн\p{L}*\s+(?:площадк|платформ)/iu;

/** Коды «Олоида»: в промо-посте ровно один заданный, в остальных постах — ни одного. «Бюро» не касается. */
export function appStoreCodeProblem(text: string, projectId: string, rubricId: string, promoCode?: string): string | null {
  if (projectId !== "oloid") return null;
  const found = OLOID_APP_STORE_CODES.filter((c) => text.includes(c));
  if (rubricId !== OLOID_APP_STORE_PROMO_RUBRIC) {
    return found.length ? `промокод ${found[0]} в этом посте не нужен — убери его` : null;
  }
  if (!promoCode) return "промокод не задан";
  const lines = text.split("\n").map((l) => l.trim());
  if (!lines.includes(promoCode)) return `нет промокода ${promoCode} — вставь его ровно так, отдельной строкой`;
  if (found.some((c) => c !== promoCode)) return "лишний промокод — оставь только заданный";
  if (!/бесплатн/iu.test(text)) return "напиши, что код даёт бесплатную загрузку в App Store";
  if (!/одноразов|первый/iu.test(text)) return "напиши, что код одноразовый и его забирает первый";
  if (!/скач|загруз|поигра/iu.test(text) || !/отзыв|напиш|пару слов|как вам/iu.test(text))
    return "призыв своими словами: скачать, поиграть и оставить отзыв";
  // «нажмите — подставится» или «по ссылке код сам окажется в App Store» — одно и то же.
  if (!/(?:наж|тап|ссылк)/iu.test(text) || !/(?:подстав|примен|окаж|автоматическ)/iu.test(text))
    return "нет фразы о том, что нажатие на ссылку само подставит код в App Store";
  return null;
}

/**
 * Провокация: чисел может не быть. Если они есть — каждое должно быть в фактах этого поста.
 * Цена, часы прохождения и лишние числа режет devNumberProblem.
 */
export function provocationNumberProblem(text: string, allowedFacts: string): string | null {
  const problem = numberTokens(text).length ? devNumberProblem(text, allowedFacts) : devNumberProblem(text, "");
  if (!problem) return null;
  if (problem.startsWith("цену")) return "Цену не упоминать";
  if (problem.startsWith("число ")) return problem.replace("не из выбранного факта", "не из фактов");
  if (problem.startsWith("в посте нет числа")) return "число не из фактов";
  if (problem.startsWith("часы в этом посте")) return "числа и часы в провокации только если они есть в фактах";
  return problem;
}

/** Посты App Store, VK Play и провокации: цена в тексте отклоняется и пост пишется заново. Одно и то же правило mentionsPrice.
 *  Код (цифры и латиница, без ₽) не цена. */
export function appStorePriceProblem(text: string, projectId: string, rubricId: string): string | null {
  if (projectId !== "oloid" || !NO_PRICE_RUBRICS.has(rubricId)) return null;
  // Код вырезаем до проверки: в нём цифры и буквы, знака ₽ нет, но так цифра кода не склеится с «р» из текста.
  if (mentionsPrice(redactAppStoreCodes(text))) return "Цену не упоминать";
  return null;
}

/** Посты App Store: без скелета / кадра на ладони и без эксклюзива. */
export function appStoreMomentProblem(text: string, projectId: string, rubricId: string): string | null {
  if (projectId !== "oloid" || !APP_STORE_RUBRICS.has(rubricId)) return null;
  if (/скелет/iu.test(text)) return "скелет не упоминать";
  if (/на\s+ладон/iu.test(text)) return "кадр с олоидом на ладони не описывать";
  if (APP_STORE_EXCLUSIVITY.test(text)) return "не пиши, что «Олоид» только в App Store, эксклюзив или что на других платформах релиза не было";
  return null;
}

const VK_PLAY_MENTION = /vk\s*play|вк\s*плей|vkplay/iu;
const VK_PLAY_HORROR = /хоррор|horror|ужастик|игра\s+ужасов/iu;
const VK_PLAY_FIRE = /пожар|(?<![\p{L}])огон(?:ь|я|ю|ем|и)(?![\p{L}])/iu;
const VK_PLAY_FINALE = /финал|концовк|развязк/iu;
const VK_PLAY_AI = /нейросет|искусственн\p{L}*\s+интеллект|(?<![\p{L}])ии(?![\p{L}])|(?<![\p{L}])ai(?![\p{L}])/iu;
const VK_PLAY_AI_ALLOWED = /ии использовался как инструмент/iu;

const STEAM_STORE_SILENT = new Set<string>([OLOID_APP_STORE_RUBRIC, OLOID_APP_STORE_PROMO_RUBRIC, OLOID_VKPLAY_RUBRIC, OLOID_PROVOCATION_RUBRIC]);

/**
 * Вишлист Steam: ровно ссылка OLOID_STEAM_URL, призыв в вишлист, без релиза, даты и цены.
 * Магазины и провокация Steam не упоминают. Остальные рубрики не ставят ссылку и не объявляют выход.
 */
export function steamWishlistProblem(text: string, rubricId: string): string | null {
  if (STEAM_STORE_SILENT.has(rubricId)) {
    if (/steam|s\.team/iu.test(text)) return "в этом посте Steam не упоминай";
    return null;
  }
  const leaked = foreignSteamLinkProblem(text, rubricId);
  if (leaked) return leaked;
  const release = steamReleaseProblem(text);
  if (rubricId !== OLOID_STEAM_RUBRIC) return release;
  if (!/вишлист|wishlist|желаем/iu.test(text)) return "позови добавить в вишлист";
  if (!/steam/iu.test(text)) return "назови Steam";
  if (release) return release;
  if (mentionsPrice(text)) return "цену в посте Steam не называть";
  if (!text.includes(OLOID_STEAM_URL)) return `ссылка должна быть ровно ${OLOID_STEAM_URL}`;
  return null;
}

/** Пост VK Play: VK Play назван, без хоррора, пожара, финала и цены. Жанр называть не обязательно. */
export function vkPlayProblem(text: string, projectId: string, rubricId: string): string | null {
  if (projectId !== "oloid" || rubricId !== OLOID_VKPLAY_RUBRIC) return null;
  if (!VK_PLAY_MENTION.test(text)) return "назови VK Play в тексте";
  if (VK_PLAY_HORROR.test(text)) return "не называй «Олоид» хоррором: это мистическая новелла";
  if (VK_PLAY_FIRE.test(text)) return "пожар и огонь не упоминать";
  if (VK_PLAY_FINALE.test(text)) return "финал и концовку не упоминать";
  if (/скелет/iu.test(text)) return "скелет не упоминать";
  if (/на\s+ладон/iu.test(text)) return "кадр с олоидом на ладони не описывать";
  const withoutAllowed = text.replace(new RegExp(VK_PLAY_AI_ALLOWED.source, "giu"), "");
  if (VK_PLAY_AI.test(withoutAllowed)) return "про ИИ можно только фразу «ИИ использовался как инструмент»";
  return null;
}

// ---------- Антиповтор ----------

function trigrams(s: string) {
  const t = s.toLowerCase().replace(/https?:\/\/\S+/g, "").replace(/[^\p{L}\p{N} ]/gu, "");
  const set = new Set<string>();
  for (let i = 0; i < t.length - 2; i++) set.add(t.slice(i, i + 3));
  return set;
}

/** «Бюро»: в посте есть заданная мемная отсылка, и она не повторяет недавние посты. */
export function detectiveRefProblem(text: string, history: HistoryItem[], chosen: DetectiveRef): string | null {
  const recent = history.filter((h) => h.project === "buro").slice(0, BURO_DETECTIVE_LOOKBACK);
  const repeated = BURO_DETECTIVE_REFS.find((r) => r.mark.test(text) && recent.some((h) => r.mark.test(h.text)));
  if (repeated) return `отсылка уже была в недавнем посте (${repeated.hint}). Возьми другую: ${chosen.hint}`;
  if (!chosen.mark.test(text)) return `нет заданной мемной отсылки. Вставь именно эту, узнаваемой шуткой, без связи сервиса с фильмом: ${chosen.hint}`;
  return null;
}

// «Олоид»: последняя строка перед ссылкой не повторяет концовки недавних постов.
const OLOID_ENDING_LOOKBACK = 10;
const ENDING_SIMILARITY = 0.8;
const ENDING_REPEAT = "концовка повторяет недавний пост, придумай другую";

/** Последняя непустая строка без ссылки — концовка поста. */
function lastNonLinkLine(text: string): string {
  const codes = OLOID_APP_STORE_CODES as readonly string[];
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/https?:\/\/\S+/g, "").trim())
    .filter((line) => line && !codes.includes(line));
  return lines.at(-1) ?? "";
}

/** Строчные, без эмодзи и знаков, «ё» как «е» — чтобы сравнивать формулировку, а не вёрстку. */
function normEnding(s: string): string {
  return s
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/\p{Extended_Pictographic}/gu, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function firstWords(s: string, n: number): string {
  return s.split(" ").slice(0, n).join(" ");
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a) return b.length;
  if (!b) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[b.length];
}

/** 1 — одинаковые строки, 0 — ничего общего. */
function endingSimilarity(a: string, b: string): number {
  const max = Math.max(a.length, b.length);
  if (!max) return 1;
  return 1 - levenshtein(a, b) / max;
}

function oloidEndingHint(projectId: string, history: HistoryItem[]): string {
  if (projectId !== "oloid") return "";
  const lines = history
    .filter((h) => h.project === "oloid")
    .slice(0, OLOID_ENDING_LOOKBACK)
    .map((h) => lastNonLinkLine(redactAppStoreCodes(h.text)))
    .filter(Boolean);
  if (!lines.length) return "";
  return `Концовки недавних постов — последнюю строку так не заканчивай и близко не повторяй:\n${lines.map((e) => `— ${e}`).join("\n")}\n`;
}

/** «Олоид»: концовка совпала или почти совпала с последней строкой одного из последних постов. */
export function repeatedEnding(text: string, history: HistoryItem[], projectId: string): string | null {
  if (projectId !== "oloid") return null;
  const ending = normEnding(lastNonLinkLine(text));
  if (!ending) return null;
  const head = firstWords(ending, 4);
  const headCounts = head.split(" ").length >= 4;
  const recent = history.filter((h) => h.project === "oloid").slice(0, OLOID_ENDING_LOOKBACK);
  for (const h of recent) {
    const prev = normEnding(lastNonLinkLine(typeof h.text === "string" ? h.text : ""));
    if (!prev) continue;
    const prevWords = prev.split(" ");
    if (endingSimilarity(ending, prev) >= ENDING_SIMILARITY) return ENDING_REPEAT;
    if (headCounts && prevWords.length >= 4 && firstWords(prev, 4) === head) return ENDING_REPEAT;
  }
  return null;
}

/** Наибольшая похожесть (Jaccard по триграммам) на недавние посты: 0 — ничего общего. Для выбора запасного варианта. */
export function similarityScore(text: string, history: HistoryItem[], promo = false): number {
  const prep = (t: string) => (promo ? stripPromoBoilerplate(t) : t);
  const a = trigrams(prep(text));
  let max = 0;
  for (const h of history.slice(0, 40)) {
    const b = trigrams(prep(h.text));
    let inter = 0;
    for (const x of a) if (b.has(x)) inter++;
    max = Math.max(max, inter / (a.size + b.size - inter || 1));
  }
  return max;
}

/** promo — пост с кодом: код, ссылки и короткие обязательные фразы в сравнение не входят (с обеих сторон). */
export function tooSimilar(text: string, history: HistoryItem[], promo = false): string | null {
  const prep = (t: string) => (promo ? stripPromoBoilerplate(t) : t);
  const a = trigrams(prep(text));
  const opening = prep(text).slice(0, 30).toLowerCase();
  for (const h of history.slice(0, 40)) {
    if (opening.length >= 10 && prep(h.text).slice(0, 30).toLowerCase() === opening) return "такое же начало, как у недавнего поста";
    const b = trigrams(prep(h.text));
    let inter = 0;
    for (const x of a) if (b.has(x)) inter++;
    const jaccard = inter / (a.size + b.size - inter || 1);
    if (jaccard > 0.45) return `слишком похоже на пост от ${h.at.slice(0, 10)}`;
  }
  return null;
}

// ---------- Фактчек вторым проходом ----------

function appStoreFactNote(rubricId?: string, promoCode?: string, angle?: PromoAngle): string {
  if (rubricId !== OLOID_APP_STORE_RUBRIC && rubricId !== OLOID_APP_STORE_PROMO_RUBRIC) return "";
  const common =
    "Это пост рубрики App Store. Яркий момент из фактов и кадра (атмосфера, коммуналка, Петербург, живопись, озвучка, звук, механика) — можно. Отклоняй скелет, повороты сюжета, убийц, концовки, кадр «олоид на ладони» и имена, которых нет в фактах. Скелет в фактах есть, но в этом посте его быть не должно. Цену не упоминать. Если в посте есть цена — отклоняй. Отклоняй эксклюзив: «эксклюзив», «только в App Store», «только на iOS», «только на iPhone», «iOS-only», «на других платформах релиза не было».\n";
  if (rubricId === OLOID_APP_STORE_PROMO_RUBRIC && promoCode) {
    return `${common}В этом посте один настоящий код бесплатной загрузки, ровно ${promoCode}: отдельной строкой в тексте и внутри ссылки. Ссылка ровно https://apps.apple.com/redeem?code=${promoCode} — официальная, она открывает App Store и подставляет этот код. Не отклоняй из-за этой ссылки и не требуй страницу apps.apple.com/ru/app/id6817809325. Фраза, что нажатие на ссылку подставит код, — верная. Загрузка по коду бесплатная, код одноразовый, забирает первый. Не отклоняй из-за этого кода, слова «бесплатно» про эту загрузку и призыва скачать, поиграть и оставить отзыв. Других кодов быть не должно.\n${angle?.checkNote ?? ""}`;
  }
  return `${common}Промокоды и бесплатную раздачу в этом посте отклоняй: это другой тип поста.\n`;
}

function provocationFactNote(rubricId?: string, quiet?: boolean): string {
  if (rubricId !== OLOID_PROVOCATION_RUBRIC) return "";
  const link = quiet
    ? "Ссылки нет специально. Не отклоняй из-за отсутствия ссылки. Призыв скачать, зайти на сайт или перейти по ссылке — отклоняй."
    : "Ссылка на oloid-game.ru с UTM в конце допустима. Не требуй призыв скачать.";
  return `Это провокационный пост: спорное мнение или вопрос про игры, жанр, разработку, Петербург или мистику. Мнение о визуальных новеллах и инди вообще — не факт о проекте. Не отклоняй его, если «Олоиду» не приписано того, чего нет в фактах. Отклоняй политику, религию, оскорбления групп людей, мат, токсичность, спойлеры, хоррор, пожар, финал, скелет, тайную комнату, цену и любые числа, которых нет в фактах. Пост не должен быть рекламой. ${link}\n`;
}

function vkPlayFactNote(rubricId?: string): string {
  if (rubricId !== OLOID_VKPLAY_RUBRIC) return "";
  return "Это пост рубрики VK Play. Факт, не отклоняй: «Олоид» есть на VK Play (вышел там). Не требуй новость о выходе и не требуй называть жанр. Ссылку в конце не отклоняй: это страница игры на VK Play, UTM нет специально. «Олоид» — мистическая визуальная новелла, не хоррор: «хоррор», horror и «ужастик» отклоняй. Пожар, огонь, финал, концовки, скелет, убийц и кадр «олоид на ладони» отклоняй. Яркий момент из фактов и кадра можно. Цену не упоминать. Если в посте есть цена — отклоняй. Про ИИ допустима только фраза «ИИ использовался как инструмент»; другие формулировки про нейросети отклоняй. Промокоды отклоняй. Steam, вишлист и ссылку s.team в этом посте отклоняй.\n";
}

function rotationFactNote(rubricId?: string, devFact?: string, quiet?: boolean): string {
  if (rubricId === "review") {
    return "Это пост-отзыв. Цитату игрока не отклоняй. Ответ команды не отклоняй за тон, длину благодарности и бытовую фразу, которой нет в фактах. Отклоняй только спойлер и финал в ответе команды.\n";
  }
  if (!rubricId || !isOloidRotationRubric(rubricId)) return "";
  let note =
    "Это обычный пост, не магазин. Хоррор, horror, ужастик, пожар, огонь, финал, концовку, скелет, достижения, выборы игрока, тайную комнату и природу артефакта — отклоняй. Про ИИ допустима только фраза «ИИ использовался как инструмент».\n";
  if (quiet) note += "Ссылки нет специально. Не отклоняй из-за отсутствия ссылки. Призыв скачать, зайти на сайт или перейти по ссылке — отклоняй.\n";
  if (devFact) {
    note += `Единственные допустимые числа — из этой строки, и никакие другие:\n• ${devFact}\nЧисло, которого нет в этой строке, — отклоняй. Часы прохождения 2–3 в этот пост не входят.\n`;
  }
  return note;
}

function oloidCheckNote(rubricId?: string, now = new Date()): string {
  const style =
    "Строчные буквы (кроме имён собственных), один восклицательный знак в первой строке и короткие абзацы (одна-две связанные фразы на строке, не больше трёх; между абзацами пустая строка; ссылка отдельной строкой после пустой) — заданный стиль, не отклоняй из-за этого.\nСсылка на apps.apple.com/ru/app/id6817809325 — официальная страница «Олоида» в App Store. Если она стоит в посте, не отклоняй из-за неё: UTM нет специально. ";
  if (rubricId === OLOID_DEV_NUMBERS_RUBRIC) {
    return `${style}Это пост «цифры разработки». Цену не упоминать. Числа, которых нет в отдельном выбранном факте, отклоняй — в том числе 199 ₽, 2–3 часа, около 1600 реплик и 45 статей, даже если они есть в общих фактах.\n`;
  }
  if (rubricId === OLOID_STEAM_RUBRIC) {
    return `${style}Вишлист Steam — факт этого поста. Ссылку ${OLOID_STEAM_URL} не отклоняй: UTM нет специально. Не отклоняй призыв добавить игру в вишлист. Отклоняй утверждение, что игра уже вышла в Steam, что её можно купить, и любую дату выхода. Цену не упоминать. Если в посте есть цена — отклоняй.\n`;
  }
  if (rubricId === OLOID_VKPLAY_RUBRIC) {
    return `${style}«Вышло на VK Play» — факт этого поста, не отклоняй. Выход на Android — нет. Выход и покупка в Steam — нет: там только вишлист, и в этом посте его не упоминай. Цену не упоминать. Если в посте есть цена — отклоняй.\n`;
  }
  if (rubricId === OLOID_PROVOCATION_RUBRIC) {
    return `${style}Цену не упоминать. Если в посте есть цена — отклоняй. Это не пост магазина: не требуй новость об App Store или VK Play и не требуй ссылку, если её нет. Steam не упоминай.\n`;
  }
  if (rubricId === OLOID_APP_STORE_RUBRIC || rubricId === OLOID_APP_STORE_PROMO_RUBRIC) {
    return `${style}«Вышло на iOS / iPhone / iPad» и «App Store» допустимы, когда они есть в фактах. «Эксклюзив», «только в App Store», «только на iOS», «iOS-only» и «на других платформах релиза не было» — отклоняй. Про VK Play и Steam в этом посте не пиши. Выход на Android — нет. Цену не упоминать. Если в посте есть цена — отклоняй.\n`;
  }
  if (rubricId === "review") {
    return `${style}Цитата игрока — не утверждение команды. Ответ команды не отклоняй, если в нём нет финала и спойлера. Выход на Android — нет. Покупку и дату выхода в Steam — нет.\n`;
  }
  const vkLine =
    mskCalendarDay(now) >= OLOID_VKPLAY_FROM
      ? "«Вышло на VK Play» допустимо: это факт. "
      : "Выход на VK Play — нет. ";
  return `${style}«Вышло на iOS / iPhone / iPad», «App Store» и цена 199 ₽ допустимы, когда они есть в фактах. ${vkLine}Выход на Android — нет. В Steam есть только вишлист, не релиз и не покупка: ссылку s.team ставь только если это пост рубрики steam.\n`;
}

export async function factCheck(
  text: string,
  p: Project,
  pictureNote?: string,
  now = new Date(),
  opts?: { rubricId?: string; promoCode?: string; devFact?: string; quiet?: boolean; promoAngle?: PromoAngle; extraLink?: string; extraCode?: string; editorialFacts?: string[]; editorialNote?: string; copyNote?: string; studioFacts?: string[] },
): Promise<string | null> {
  const studioNote = p.id === "studio"
    ? "Это личный пост Ильи, Mazkof Games. Разговорный тон, личное отношение автора (рад, волнуюсь, нравится), вопрос читателям, скобка-улыбка и ссылка с новой строки — стиль, не отклоняй. Мнение про инди — не новый факт. Придуманные происшествия (бессонные ночи, баги, отказы Apple, чужие реплики) — это новые утверждения, их отклоняй. Отклоняй вайбкодинг, слово «вайб», ИИ-агентов, названия инструментов и моделей, pull request, «лей», инфраструктуру, промокоды, реквизиты, спойлеры и любое утверждение, которого нет в фактах этого поста. Если ссылки нет — не требуй её. Если ссылка в конце есть и она из задания — не отклоняй из-за неё.\n"
    : "";
  const extraNote =
    (opts?.extraLink ? `Ссылка ${opts.extraLink} задана автором поста — официальная страница «Олоида», не отклоняй из-за неё и из-за отсутствия UTM.\n` : "") +
    (opts?.extraCode ? `Код ${opts.extraCode} задан автором поста — настоящий код, не отклоняй из-за него, его написания заглавными и упоминания кода.\n` : "") +
    (opts?.editorialNote ?? "") +
    (opts?.copyNote ?? "");
  const r = await askJson<{ ok: boolean; reason: string }>(
    `Ты строгий редактор-фактчекер. Проверь пост о проекте «${p.name}».
${p.id === "oloid" ? oloidCheckNote(opts?.rubricId, now) : ""}${studioNote}${extraNote}${rotationFactNote(opts?.rubricId, opts?.devFact, opts?.quiet)}${provocationFactNote(opts?.rubricId, opts?.quiet)}${appStoreFactNote(opts?.rubricId, opts?.promoCode, opts?.promoAngle)}${vkPlayFactNote(opts?.rubricId)}${p.id === "buro" ? `Отсылки к детективам — стиль и шутка, не факты о проекте. Допустимы только эти якоря, каждый своим героем:\n${BURO_DETECTIVE_REFS.map((ref) => `• ${ref.hint}`).join("\n")}\nНе отклоняй такую шутку, если она узнаваемая и не приписана чужому персонажу. Отклоняй, если пост утверждает, что сервис основан на фильме, снят по нему или связан с правообладателем, если цитата приписана не тому герою, если раскрыта развязка или описана жестокость, или если шутка непристойная. Жеглов, Штирлиц и Пуаро — отклоняй.\n` : ""}Допустимые факты:
${[...(opts?.studioFacts?.length ? opts.studioFacts : factsFor(p, now, opts?.rubricId)), ...(opts?.promoCode && opts.promoAngle?.fact ? [opts.promoAngle.fact] : []), ...(opts?.editorialFacts ?? [])].map((f) => `• ${f}`).join("\n")}
Запрещено:
${forbiddenFor(p, opts?.rubricId, now).map((f) => `• ${f}`).join("\n")}
${pictureNote ? (p.id === "studio" ? `\nК посту приложена картинка: ${pictureNote}. Не добавляй из неё факты и числа, которых нет в факте поста.\n` : `\nК посту приложена картинка из игры: ${pictureNote}. Детали, которые на ней видны, допустимы.\n`) : ""}
Отклоняй, если в посте есть утверждение о проекте, которого нет в фактах (цифры, даты, цены, отзывы, истории клиентов, прогресс разработки), спойлер, или пост звучит как спам. Художественные образы и ирония без фактических утверждений допустимы.
Ответь JSON: {"ok": true, "reason": ""} или {"ok": false, "reason": "кратко что не так"}`,
    text,
    {
      type: "object",
      properties: { ok: { type: "boolean" }, reason: { type: "string" } },
      required: ["ok", "reason"],
      additionalProperties: false,
    },
  );
  return r.ok ? null : r.reason || "не прошёл фактчек";
}
