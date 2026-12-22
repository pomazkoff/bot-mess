// «Олоид» в Steam. Игра вышла там 30.11.2026 (Илья, 2026-11-30): вишлиста и «скоро» больше нет.
// Ссылка одна, без UTM: страница магазина. Её ставит только ежедневный пост о выходе (lib/release.ts).
// Обычные посты, App Store, VK Play и провокация адрес Steam не ставят.

export const OLOID_STEAM_URL = "https://store.steampowered.com/app/5575840/";
/** День выхода в Steam, МСК. */
export const OLOID_STEAM_RELEASE_DAY = "2026-11-30";
/** Прежняя рубрика вишлиста. Из очереди и паспорта убрана; id остаётся для старой истории и проверок. */
export const OLOID_STEAM_RUBRIC = "steam";

const STEAM_LINK = /s\.team|steampowered\.com|steamcommunity\.com/i;

// Игра уже вышла: «добавьте в вишлист», «в желаемое», «скоро в Steam», «выйдет в Steam» — устарело.
const STEAM_NOT_YET =
  /вишлист|wishlist|в\s+желаем\p{L}*|(?<![\p{L}])скоро[^.\n]{0,30}steam|steam[^.\n]{0,30}(?<![\p{L}])скоро(?![\p{L}])|выйдет\s+(?:в|на)\s+steam|(?:в|на)\s+steam\s+выйдет|не\s+вышл\p{L}*\s+(?:в|на)\s+steam/iu;

const STEAM_DATE =
  /(?:\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?|\d{1,2}\s+(?:январ|феврал|март|апрел|ма[яй]|июн|июл|август|сентябр|октябр|ноябр|декабр)\p{L}*|\d{4}\s*год\p{L}*)[^.\n]{0,40}steam|steam[^.\n]{0,40}(?:\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?|\d{1,2}\s+(?:январ|феврал|март|апрел|ма[яй]|июн|июл|август|сентябр|октябр|ноябр|декабр)|\d{4}\s*год)/iu;

/** Устаревший статус Steam: вишлист, «скоро», «выйдет». «Уже в Steam» — можно. Дату выхода сгенерированный пост не называет:
 *  на странице Steam день показан по времени магазина и может не совпасть с МСК. */
export function steamReleaseProblem(text: string): string | null {
  if (!/steam/iu.test(text)) return null;
  if (STEAM_NOT_YET.test(text)) return "«Олоид» уже вышел в Steam: не зови в вишлист и не пиши «скоро» или «выйдет»";
  const bare = text.replace(/https?:\/\/\S+/g, " ");
  if (STEAM_DATE.test(bare)) return "дату выхода в Steam не называй";
  return null;
}

/** Чужая рубрика не ставит адрес Steam. Пост о выходе (lib/release.ts) публикуется мимо этой проверки. */
export function foreignSteamLinkProblem(text: string, rubricId: string): string | null {
  if (rubricId === OLOID_STEAM_RUBRIC) return null;
  if (STEAM_LINK.test(text)) return "ссылку Steam в этот пост не ставь";
  return null;
}
