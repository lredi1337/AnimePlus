// modules/bg-library.js
// Библиотека пополняется сама: по просмотру на сайтах и по списку Shikimori. Правила слияния — modules/shared/library-sync.js.
//
// Временные поля записи библиотеки (ручное изменение их снимает):
//   started — серию только начали: в Shikimori такой тайтл не отправляется, пока не досмотрена хотя бы одна серия;
//   check   — досмотренная серия, которую ещё не сверили с числом серий тайтла (0 — нужны только название и формат).
// Состояние ag_library_sync_v1: { seeded, owner, push, at, error, base: { [id]: { s, t, f } } }
//   push — разрешил ли зритель отправку (null — ещё не спрашивали), base.s — общий статус после прошлой сверки,
//   base.t — когда записан, base.f — статус, который Shikimori не принял.
//   gone: { [id]: 1 } — убрано зрителем, надо убрать и в Shikimori; trash: { at, items: [{ record, rate }] } — последнее убранное;
//   scores: { [id]: 1–10 } — свои оценки зрителя, по ним Home сортирует;
//   back: { [id]: rate } — оценка и серии возвращённых тайтлов, пока они не записаны в Shikimori.

const LIBRARY_AUTO_MS = 5 * 60 * 1000;          // страницу расширения открывают много раз подряд
const LIBRARY_ALARM_MS = 2 * 60 * 60 * 1000;
const LIBRARY_KEEP_STATUS = ['watching', 'rewatching', 'completed'];

const libraryId = (value) => (AgLibrary.valid(value) ? Number(value) : null);
const libraryYear = (anime) => Number(String(anime.aired_on || '').slice(0, 4)) || null;

/** Библиотека и состояние сверки меняются вместе и под тем же замком, что у страниц. work возвращает false, если записывать нечего */
function withLibrary(work) {
    return AgLibrary.locked(async () => {
        const records = { ...await AgLibrary.read() };
        const { [AgLibrarySync.KEY]: saved } = await chrome.storage.local.get([AgLibrarySync.KEY]);
        const state = { ...(saved && typeof saved === 'object' ? saved : {}) };
        state.base = { ...(state.base || {}) };
        const before = JSON.stringify(records);
        const result = await work(records, state);
        if (result === false) return result;
        // Лишняя запись библиотеки перерисовывала бы открытый Home
        await chrome.storage.local.set({ [AgLibrarySync.KEY]: state, ...(JSON.stringify(records) !== before ? { [AgLibrary.key]: records } : {}) });
        return result;
    });
}

// Сверки, отправка и заполнение идут по очереди: иначе две отправили бы одно и то же
let libraryOperations = Promise.resolve();
function libraryQueue(operation) {
    const result = libraryOperations.then(operation);
    libraryOperations = result.then(() => {}, (e) => { if (globalThis.noteDiag) noteDiag('library_sync', String(e && e.message)); });
    return result;
}

// ---------- Тайтлы Shikimori ----------

/** Сведения о тайтлах частями по 50. each вызывается на каждую часть; при сбое сети — false, остаток ждёт следующего раза */
async function eachLibraryCards(ids, each) {
    for (let i = 0; i < ids.length; i += SHIKI_ANIMES_PAGE) {
        const part = ids.slice(i, i + SHIKI_ANIMES_PAGE);
        const list = await fetchShikimoriApi(`/api/animes?ids=${part.join(',')}&limit=${part.length}`);
        if (!Array.isArray(list)) return false;
        const cards = list.filter(a => a && part.includes(Number(a.id)) && (a.russian || a.name)).map(a => ({
            id: Number(a.id), ru: a.russian || a.name, en: a.name || '', kind: a.kind || '', year: libraryYear(a),
            poster: a.image?.original || a.image?.preview || '', episodes: parseInt(a.episodes, 10) || 0, ongoing: a.status === 'ongoing'
        }));
        await fillShikiPosters(cards);
        await each(part, new Map(cards.map(c => [c.id, c])));
    }
    return true;
}

const libraryRecord = (card, status, updatedAt) => ({
    id: card.id, ru: card.ru, en: card.en, poster: card.poster, year: card.year, kind: card.kind, status, favorite: false, updatedAt
});

// ---------- Просмотр ----------

/** Зритель смотрит тайтл дольше минуты */
async function libraryStarted(item) {
    const id = libraryId(item?.id);
    const ru = item?.russian || item?.name;
    if (!id || !ru) return;
    const added = await withLibrary((records) => {
        const old = records[id];
        if (old && LIBRARY_KEEP_STATUS.includes(old.status)) return false;
        records[id] = old ? { ...old, status: 'watching', started: true, updatedAt: Date.now() } : {
            id, ru, en: item.name || '', poster: /^https?:\/\//.test(item.poster) ? item.poster : '', year: null, kind: '',
            status: 'watching', favorite: false, updatedAt: Date.now(), started: true, check: 0
        };
        return true;
    });
    if (added) await settleLibrary();
}

/** Серия досмотрена, а Shikimori об этом не узнал (нет входа или связи): список ведём сами */
async function libraryFinished(shikimoriId, episode) {
    const id = libraryId(shikimoriId);
    if (!id || !(episode > 0)) return;
    await withLibrary((records) => {
        const { started, ...old } = records[id] || { id, ru: '', en: '', poster: '', year: null, kind: '', favorite: false };
        records[id] = {
            ...old, updatedAt: Date.now(), check: Math.max(old.check || 0, episode),
            status: LIBRARY_KEEP_STATUS.includes(old.status) ? old.status : 'watching'
        };
    });
    await settleLibrary();
}

const isLastEpisode = (card, episode) => card.episodes > 0 && episode >= card.episodes;

/** Последняя ли серия досмотрена, пересмотр ли это. Без связи вопрос остаётся в записи до следующего раза */
function settleLibrary() {
    return libraryQueue(async () => {
        const waiting = Object.values(await AgLibrary.read()).filter(r => r.check !== undefined).map(r => r.id);
        await eachLibraryCards(waiting, (ids, cards) => withLibrary((records) => {
            for (const id of ids) {
                const record = records[id];
                if (!record || record.check === undefined) continue;
                const { check, ...next } = record;
                const card = cards.get(id);
                if (card) {
                    Object.assign(next, { ru: card.ru, en: card.en, kind: card.kind, year: card.year, poster: next.poster || card.poster });
                    if (check > 0 && isLastEpisode(card, check)) next.status = 'completed';
                    else if (check > 0 && next.status === 'completed') next.status = card.ongoing ? 'watching' : 'rewatching';
                }
                if (next.ru) records[id] = next;
                else delete records[id];
            }
        }));
    });
}

/** Что зритель уже смотрел: { [id]: { episode — дальняя досмотренная, ts } } по дневнику, отметкам серий и местам остановки */
async function watchedTitles() {
    const data = await chrome.storage.local.get([AgDiary.KEY, 'ag_finished_episodes_v1', SHARED_PROGRESS_KEY]);
    const watched = new Map();
    const note = (rawId, episode, ts) => {
        const id = libraryId(rawId);
        if (!id) return;
        const known = watched.get(id) || { episode: 0, ts: 0 };
        watched.set(id, { episode: Math.max(known.episode, /^\d+$/.test(episode) ? Number(episode) : 0), ts: Math.max(known.ts, Number(ts) || 0) });
    };
    const diary = AgDiary.clean(data[AgDiary.KEY]);
    for (const row of diary.log) note(diary.titles[row.key].id, row.ep, row.ts);
    for (const [key, row] of Object.entries(data.ag_finished_episodes_v1 || {})) note(key.split('#')[0], key.split('#')[1], row?.ts);
    // Место 0 — серия досмотрена
    for (const [key, row] of Object.entries(data[SHARED_PROGRESS_KEY] || {})) note(key.split('#')[0], row?.position > 0 ? '' : key.split('#')[1], row?.ts);
    return watched;
}

/** Один раз: всё, что смотрели до появления автоматической библиотеки */
function seedLibrary() {
    return libraryQueue(async () => {
        const { [AgLibrarySync.KEY]: state } = await chrome.storage.local.get([AgLibrarySync.KEY]);
        if (state?.seeded) return;
        const watched = await watchedTitles();
        const records = await AgLibrary.read();
        const ids = [...watched.keys()].filter(id => !records[id]);
        const done = await eachLibraryCards(ids, (part, cards) => withLibrary((current) => {
            for (const [id, card] of cards) {
                if (current[id]) continue;
                const { episode, ts } = watched.get(id);
                current[id] = { ...libraryRecord(card, isLastEpisode(card, episode) ? 'completed' : 'watching', ts || Date.now()), ...(episode ? {} : { started: true }) };
            }
        }));
        if (done) await withLibrary((current, saved) => { saved.seeded = true; });
    });
}

// ---------- Shikimori ----------

async function libraryAccount() {
    const tokens = await getShikiTokens();
    const { shiki_auth_error: broken } = await chrome.storage.local.get(['shiki_auth_error']);
    return tokens.shiki_access_token && !broken ? tokens.shiki_user?.id || null : null;
}

/** Другой аккаунт начинает сверку с чистого листа, и разрешение на отправку к нему не переходит */
function ownLibraryState(state, owner) {
    if (state.owner === owner) return;
    Object.assign(state, { owner, push: null, at: null, error: null, base: {}, gone: {}, back: {}, trash: null, scores: {} });
}

function noteScore(state, id, rate) {
    if (!(rate?.score >= 0)) return;
    state.scores = { ...state.scores };
    if (rate.score > 0) state.scores[id] = Number(rate.score);
    else delete state.scores[id];
}

/** Серия отмечена в Shikimori: тот же статус сразу появляется в библиотеке. anime — ответ /api/animes/<id> */
async function libraryFromRate(owner, rate, anime) {
    const id = libraryId(rate?.target_id);
    if (!id || !Object.hasOwn(AgLibrary.statuses, rate.status)) return;
    const known = (await AgLibrary.read())[id];
    const [{ poster }] = known ? [known] : await fillShikiPosters([{ id, poster: anime?.image?.original || '' }]);
    await withLibrary((records, state) => {
        const { started, check, ...old } = records[id] || {};
        const ru = old.ru || anime?.russian || anime?.name;
        if (!ru) return false;
        records[id] = {
            ...libraryRecord({ id, ru, en: anime?.name || '', poster, kind: anime?.kind || '', year: anime ? libraryYear(anime) : null }),
            ...old, status: rate.status, updatedAt: Date.now()
        };
        if (state.owner === owner) {
            state.base[id] = { s: rate.status, t: Date.now() };
            noteScore(state, id, rate);
        }
    });
}

/** Весь список одним запросом: с user_id Shikimori не делит ответ на страницы */
async function libraryRates(owner, id) {
    const res = await shikiFetch(`${SHIKI_API_BASE}/api/v2/user_rates?user_id=${owner}&target_type=Anime${id ? `&target_id=${id}` : ''}`, {}, false, owner).catch(() => null);
    const list = res && res.ok ? await res.json().catch(() => null) : null;
    if (!Array.isArray(list)) return null;
    return new Map(list.filter(r => libraryId(r?.target_id) && Object.hasOwn(AgLibrary.statuses, r.status)).map(r => [Number(r.target_id), r]));
}

const rateTime = (rate) => Date.parse(rate.updated_at) || Date.now();

async function sendLibraryTitle(owner, id, rate, startedAt, watched) {
    const job = await withLibrary((records, state) => {
        const entry = state.base[id];
        const fits = state.owner === owner && state.push === true && !(entry?.t > startedAt) && AgLibrarySync.sendable(records[id], entry);
        return fits ? { status: records[id].status, back: rate ? null : state.back?.[id] } : false;
    });
    if (!job) return true;
    const { status, back } = job;
    const episode = watched.get(id)?.episode || 0;
    const known = parseInt(rate?.episodes, 10) || 0;
    // Число серий только растёт, а у просмотренного его ставит сам Shikimori. У запланированного прежние серии
    // он оставил бы, и тайтл «не смотрел» остался бы с 12 просмотренными сериями из 12
    const extra = back ? { score: back.score, episodes: back.episodes, rewatches: back.rewatches, text: back.text || '' }
        : status === 'watching' && episode > known ? { episodes: episode }
        : status === 'planned' && known > 0 ? { episodes: 0 } : {};
    const res = await shikiFetch(`${SHIKI_API_BASE}/api/v2/user_rates${rate ? `/${rate.id}` : ''}`, {
        method: rate ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_rate: { user_id: owner, target_id: id, target_type: 'Anime', status, ...extra } })
    }, false, owner);
    const saved = res.ok ? await res.json().catch(() => null) : null;
    // Нет связи или доступа: остаток уйдёт в следующий раз
    if (!res.ok && (isRetryableStatus(res.status) || res.status === 403)) return false;
    await withLibrary((records, state) => {
        if (state.owner !== owner) return false;
        if (!res.ok) {
            state.base[id] = { ...state.base[id], f: status };
            return;
        }
        const actual = Object.hasOwn(AgLibrary.statuses, saved?.status) ? saved.status : status;
        state.base[id] = { s: actual, t: Date.now() };
        if (state.back) delete state.back[id];
        // Shikimori мог сам перевести тайтл в «Просмотрено». Более новый выбор зрителя не трогаем
        if (records[id]?.status === status) records[id] = { ...records[id], status: actual };
    });
    return true;
}

/** Убрать запись из списка Shikimori. false — нет связи или доступа, удаление ждёт следующего раза */
async function deleteLibraryRate(owner, id, rate) {
    const wanted = await withLibrary((records, state) => state.owner === owner && state.push === true && !!state.gone?.[id] && !records[id]);
    if (!wanted) return true;
    const res = await shikiFetch(`${SHIKI_API_BASE}/api/v2/user_rates/${rate.id}`, { method: 'DELETE' }, false, owner);
    if (!res.ok && (isRetryableStatus(res.status) || res.status === 403)) return false;
    await withLibrary((records, state) => {
        if (state.owner !== owner) return false;
        if (state.gone) delete state.gone[id];
        // Отказ навсегда: запись там осталась, но сюда её не возвращаем. 404 — её уже убрали
        if (res.ok || res.status === 404) delete state.base[id];
    });
    return true;
}

/** Сверка со списком Shikimori: целиком или одного тайтла */
async function runLibrarySync(onlyId) {
    const owner = await libraryAccount();
    if (!owner) return { success: false, reason: 'not_logged_in' };
    const startedAt = Date.now();
    const rates = await libraryRates(owner, onlyId);
    if (!rates) {
        await withLibrary((records, state) => { ownLibraryState(state, owner); state.error = true; });
        return { success: false, reason: 'network' };
    }

    const unknown = [], outgoing = [], leaving = [];
    await withLibrary((records, state) => {
        ownLibraryState(state, owner);
        if (onlyId) noteScore(state, onlyId, rates.get(onlyId));
        else state.scores = Object.fromEntries([...rates].filter(([, r]) => r.score > 0).map(([id, r]) => [id, Number(r.score)]));
        const ids = onlyId ? [onlyId] : new Set([...Object.keys(records), ...rates.keys(), ...Object.keys(state.base), ...Object.keys(state.gone || {})].map(Number));
        for (const id of ids) {
            const entry = state.base[id], record = records[id], rate = rates.get(id);
            // Пока шёл запрос, серию отметили: ответ уже устарел
            if (entry?.t > startedAt) continue;
            if (rate && state.back) delete state.back[id];
            if (state.gone?.[id]) {
                if (!record && rate) {
                    leaving.push(id);
                    const kept = state.trash?.items?.find(item => item.record.id === id);
                    if (kept) kept.rate = { score: rate.score, episodes: rate.episodes, rewatches: rate.rewatches, text: rate.text };
                    state.base[id] = { s: rate.status };
                    continue;
                }
                // Вернули или смотрят снова, либо в Shikimori его уже нет
                delete state.gone[id];
            }
            const step = AgLibrarySync.decide(record?.status, rate?.status, entry?.s, record?.updatedAt > (rate ? rateTime(rate) : 0));
            if (step === 'pull' && !record) { unknown.push(id); continue; }
            if (step === 'drop') {
                // Избранное и случай, когда список на Shikimori пуст целиком, не повод терять библиотеку
                if (record.favorite || (!onlyId && rates.size === 0)) continue;
                delete records[id];
            }
            if (step === 'pull') {
                const { started, check, ...rest } = record;
                records[id] = { ...rest, status: rate.status, updatedAt: rateTime(rate) };
            }
            if (step === 'push') outgoing.push(id);
            if (rate) state.base[id] = { s: rate.status, ...(step === 'push' && entry?.f ? { f: entry.f } : {}) };
            else if (entry?.f && step === 'push') state.base[id] = { f: entry.f };
            else delete state.base[id];
        }
    });

    // Свежие тайтлы появляются первыми
    unknown.sort((a, b) => rateTime(rates.get(b)) - rateTime(rates.get(a)));
    const loaded = await eachLibraryCards(unknown, (part, cards) => withLibrary((records, state) => {
        if (state.owner !== owner) return false;
        for (const id of part) {
            if (records[id] || state.base[id]?.t > startedAt) continue;
            const card = cards.get(id), rate = rates.get(id);
            if (card) records[id] = libraryRecord(card, rate.status, rateTime(rate));
            state.base[id] = { s: rate.status };
        }
    }));
    await withLibrary((records, state) => {
        if (state.owner !== owner) return false;
        state.error = !loaded;
        if (loaded && !onlyId) state.at = Date.now();
    });

    const interrupted = async () => {
        await withLibrary((records, state) => { if (state.owner !== owner) return false; state.error = true; });
        return { success: false, reason: 'network' };
    };
    for (const id of leaving) {
        if (!await deleteLibraryRate(owner, id, rates.get(id))) return interrupted();
    }
    const watched = outgoing.length ? await watchedTitles() : null;
    for (const id of outgoing) {
        if (!await sendLibraryTitle(owner, id, rates.get(id), startedAt, watched)) return interrupted();
    }
    return { success: loaded };
}

// ---------- Сведения для сортировки и фильтров ----------

const TITLE_INFO_KEY = 'ag_title_info_v1';
const TITLE_INFO_TTL = 30 * 24 * 60 * 60 * 1000;

/** Рейтинг, жанры и число серий тайтлов, которых нет в каталоге подбора. Не больше 50 за раз, помним месяц */
async function libraryInfo(rawIds) {
    const ids = (Array.isArray(rawIds) ? rawIds : []).map(libraryId).filter(Boolean).slice(0, SHIKI_ANIMES_PAGE);
    const { [TITLE_INFO_KEY]: cache = {} } = await chrome.storage.local.get([TITLE_INFO_KEY]);
    const now = Date.now();
    const stale = ids.filter(id => !(now - cache[id]?.ts < TITLE_INFO_TTL));
    if (!stale.length) return { success: true };
    const res = await shikiRateFetch(`${SHIKI_API_BASE}/api/graphql`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ query: `{ animes(ids: "${stale.join(',')}", limit: ${stale.length}) { id score episodes episodesAired airedOn { year } genres { russian } } }` })
    });
    const list = res.ok ? (await res.json())?.data?.animes : null;
    if (!Array.isArray(list)) return { success: false };
    const found = new Map(list.map(a => [Number(a.id), a]));
    await updateStorageObject(TITLE_INFO_KEY, (all) => {
        for (const id of stale) {
            const a = found.get(id);
            // Shikimori тайтл не показывает: запоминаем и это, чтобы не спрашивать при каждом открытии
            all[id] = { ts: now, score: Number(a?.score) || 0, eps: a?.episodes || a?.episodesAired || 0, year: a?.airedOn?.year || null, genres: (a?.genres || []).map(g => g.russian).filter(Boolean) };
        }
    }, { maxEntries: 5000 });
    return { success: true };
}

let librarySyncWaiting = null;
/** Полная сверка. Вторая просьба, пока первая ещё в очереди, новой не заводит */
function syncLibrary() {
    if (librarySyncWaiting) return librarySyncWaiting;
    const forget = () => { if (librarySyncWaiting === sync) librarySyncWaiting = null; };
    const sync = (async () => {
        await seedLibrary();
        await settleLibrary();
        return libraryQueue(() => { forget(); return runLibrarySync(); });
    })().finally(forget);
    librarySyncWaiting = sync;
    return sync;
}

async function syncLibraryIfOld(age) {
    const { [AgLibrarySync.KEY]: state } = await chrome.storage.local.get([AgLibrarySync.KEY]);
    const owner = await libraryAccount();
    // Фон могли усыпить посреди долгой отправки: остаток не ждёт двух часов
    const unsent = state?.push === true && (AgLibrarySync.removing(state) || AgLibrarySync.pending(await AgLibrary.read(), state));
    const fresh = state?.seeded && (!owner || (!unsent && state.scores && state.owner === owner && !state.error && Date.now() - state.at < age));
    return fresh ? settleLibrary() : syncLibrary();
}

/** Тайтлы изменили на странице расширения */
async function syncLibraryTitles(rawIds) {
    const ids = (Array.isArray(rawIds) ? rawIds : []).map(libraryId).filter(Boolean);
    const { [AgLibrarySync.KEY]: state } = await chrome.storage.local.get([AgLibrarySync.KEY]);
    // До первой полной сверки отправлять рано, без разрешения незачем
    if (!ids.length || !state?.at || state.push !== true || state.owner !== await libraryAccount()) return { success: false };
    return libraryQueue(() => runLibrarySync(ids.length === 1 ? ids[0] : undefined));
}

/** Зритель убрал тайтлы (из библиотеки страница их уже удалила). Если отправка включена, убираем и в Shikimori */
async function libraryRemoved(list) {
    const items = (Array.isArray(list) ? list : []).filter(r => libraryId(r?.id)).map(record => ({ record, rate: null }));
    if (!items.length) return { success: false };
    // Вход мог устареть: удаление всё равно запоминаем и отправим после нового входа
    const owner = (await getShikiTokens()).shiki_user?.id;
    await withLibrary((records, state) => {
        for (const item of items) {
            if (!state.back?.[item.record.id]) continue;
            item.rate = state.back[item.record.id];
            delete state.back[item.record.id];
        }
        state.trash = { at: Date.now(), items };
        if (!state.owner || state.owner !== owner || state.push !== true) return;
        state.gone = { ...state.gone };
        for (const { record } of items) if (!records[record.id]) state.gone[record.id] = 1;
    });
    syncLibraryTitles(items.map(i => i.record.id)).catch(() => {});
    return { success: true };
}

/** «Вернуть убранное»: записи библиотеки, а в Shikimori — статус, оценка, серии и заметка */
async function restoreLibrary() {
    const ids = await withLibrary((records, state) => {
        const items = state.trash?.items || [];
        if (!items.length) return false;
        state.back = { ...state.back };
        for (const { record, rate } of items) {
            if (state.gone) delete state.gone[record.id];
            if (records[record.id]) continue;
            const { started, check, ...clean } = record;
            records[record.id] = rate ? clean : record;
            if (rate) state.back[record.id] = rate;
        }
        state.trash = null;
        return items.map(i => i.record.id);
    });
    if (!ids) return { success: false };
    syncLibraryTitles(ids).catch(() => {});
    return { success: true };
}

async function allowLibraryPush(on) {
    const owner = await libraryAccount();
    if (!owner) return { success: false, reason: 'not_logged_in' };
    await withLibrary((records, state) => {
        ownLibraryState(state, owner);
        state.push = on === true;
        // Выключил отправку — недошедшие удаления отменяются, а не всплывают через месяц
        if (!state.push) state.gone = {};
    });
    // Отправка большой библиотеки идёт минутами, страница следит за ней по хранилищу
    if (on === true) syncLibrary().catch(() => {});
    return { success: true };
}

try {
    const quietly = (run) => run.catch(() => {});
    chrome.storage.onChanged?.addListener((changes, area) => {
        if (area === 'local' && changes.shiki_user?.newValue?.id && changes.shiki_user.newValue.id !== changes.shiki_user.oldValue?.id) quietly(syncLibrary());
    });
    chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === SHIKI_RETRY_ALARM) quietly(syncLibraryIfOld(LIBRARY_ALARM_MS)); });
    chrome.runtime.onInstalled.addListener(() => { quietly(syncLibrary()); });
    chrome.runtime.onStartup.addListener(() => { quietly(syncLibraryIfOld(LIBRARY_ALARM_MS)); });
} catch (e) {}
