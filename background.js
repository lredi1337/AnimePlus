// background.js — Маршрутизатор фоновых сообщений и событий Chrome Extension
importScripts('./moments/store.js', './schedule/voices.js', './credentials.js', './modules/shared/sites.js', './modules/shared/title-match.js', './modules/shared/kodik-marks.js', './modules/shared/schedule-core.js', './modules/shared/diary.js', './modules/shared/library.js', './modules/shared/library-sync.js', './modules/bg-diag.js', './modules/bg-cache.js', './modules/bg-shiki.js', './modules/bg-library.js', './modules/bg-franchise.js', './modules/bg-sites.js', './modules/bg-audio.js', './modules/bg-schedule.js', './modules/bg-random.js', './modules/bg-mirrors.js');

// Хосты, к которым content-скрипты могут обращаться через fetch_shikimori.
// Без белого списка обработчик был открытым прокси с правами расширения на любой URL
const PROXY_ALLOWED_HOSTS = /^(?:[a-z0-9-]+\.)*(?:shikimori\.(?:io|one|me|org)|kitsu\.io)$/i;

function isAllowedProxyUrl(urlStr) {
    try {
        const url = new URL(urlStr);
        return url.protocol === 'https:' && PROXY_ALLOWED_HOSTS.test(url.hostname);
    } catch (e) {
        return false;
    }
}

async function proxyShikimoriFetch({ url }) {
    if (!url) return { error: 'No URL provided', status: 400 };
    const target = toShikiApiUrl(url);
    if (!isAllowedProxyUrl(target)) {
        console.warn('[Anime+] fetch_shikimori: blocked URL', target);
        return { error: 'URL not allowed', status: 403, data: null };
    }
    const send = /(^|\.)shikimori\./i.test(new URL(target).hostname) ? shikiRateFetch : fetch;
    const res = await send(target, { headers: { 'User-Agent': SHIKI_APP_USER_AGENT, 'Accept': 'application/json, text/plain, */*' } });
    let data = null;
    try {
        const text = await res.text();
        try {
            data = JSON.parse(text);
        } catch (jsonErr) {
            data = { text };
        }
    } catch (readErr) {
        console.error('Background fetch read error:', readErr);
    }
    return { data, status: res.status };
}

async function findKodikMarks(message) {
    const fetchPage = (url) => fetch(url, { credentials: 'omit' }).then(r => (r.ok ? r.text() : ''));
    const ranges = await AgKodikMarks.find(message, fetchPage);
    // Метка за концом серии: у этого плеера другой файл, и время Kodik к нему не подходит
    const fits = ranges.filter(r => !(message.duration > 0) || r.end <= message.duration + 2);
    return AgKodikMarks.splitMarks(fits, message.duration);
}

async function resolveDirectJutsuUrl({ russian, name, year, kind, fallbackUrl }) {
    const parsedYear = year ? parseInt(year) : null;
    let directUrl = await findJutsuDirectUrl(russian, name, parsedYear, kind).catch(() => null);
    if (!directUrl && name) directUrl = await findJutsuDirectUrl(name, russian, parsedYear, kind).catch(() => null);
    return { url: directUrl || fallbackUrl || `https://jut-su.net/?do=search&subaction=search&story=${encodeURIComponent(name || russian)}&ag_from=animeplus` };
}

// Окно вкладки-отправителя. windows.getCurrent в service worker возвращает
// последнее сфокусированное окно, и фуллскрин мог включиться не там
async function setWindowFullscreen(turningOn, sender) {
    const windowId = sender.tab && sender.tab.windowId !== undefined ? sender.tab.windowId : (await chrome.windows.getLastFocused()).id;
    const key = `ag_window_state_${windowId}`;
    let state = 'fullscreen';
    if (turningOn) {
        const current = await chrome.windows.get(windowId);
        if (current.state !== 'fullscreen') await chrome.storage.local.set({ [key]: current.state });
    } else {
        const saved = await chrome.storage.local.get(key);
        state = saved[key] || 'normal';
        await chrome.storage.local.remove(key);
    }
    await chrome.windows.update(windowId, { state });
    return { success: true };
}

// Шаблон нативной страницы тайтла AnimeGO для синтетических карточек.
// Раньше бралась первая ссылка /anime/*-N из каталога, а это оказывалась «/anime/top-250» (страница-список).
// Теперь отбираем только карточки тайтлов и проверяем, что в HTML есть разметка детальной страницы.
const NATIVE_TEMPLATE_TTL = 12 * 60 * 60 * 1000;
let nativeTemplateMemo = null;

async function getNativePageTemplate(origin) {
    const base = /^https:\/\/animego\.(me|org)$/.test(origin || '') ? origin : 'https://animego.me';
    const isFresh = (m) => m && m.base === base && Date.now() - m.ts < NATIVE_TEMPLATE_TTL;
    if (isFresh(nativeTemplateMemo)) return nativeTemplateMemo.html;
    // Память service worker теряется при каждом засыпании — второй уровень кэша в storage.session
    try {
        const { ag_native_template: stored } = await chrome.storage.session.get(['ag_native_template']);
        if (isFresh(stored)) {
            nativeTemplateMemo = stored;
            return stored.html;
        }
    } catch (e) {}

    const isDetailPage = (html) => /class="[^"]*entity__poster/.test(html) && /class="[^"]*entity__title/.test(html) && /<header[\s>]/.test(html);

    const catalogHtml = await (await fetch(`${base}/anime`)).text();
    const candidates = [...new Set(
        [...catalogHtml.matchAll(/href="(?:https?:\/\/animego\.(?:me|org))?(\/anime\/[a-z0-9-]+-(\d{2,}))"/gi)]
            .filter(m => !/^\/anime\/(top|season|status|genre|type|studio|random)\b/i.test(m[1]))
            .map(m => m[1])
    )].slice(0, 4);

    for (const path of candidates) {
        try {
            const html = await (await fetch(base + path)).text();
            if (isDetailPage(html)) {
                nativeTemplateMemo = { base, html, ts: Date.now() };
                chrome.storage.session.set({ ag_native_template: nativeTemplateMemo }).catch(() => {});
                return html;
            }
        } catch (e) {}
    }
    return null;
}

const isExtensionPage = (sender) => String(sender.url || '').startsWith(chrome.runtime.getURL(''));
const FORBIDDEN = { success: false, reason: 'forbidden' };
const hostOfUrl = (url) => { try { return new URL(url).hostname; } catch (e) { return ''; } };
// Сайт вкладки и кадр, из которого пришло сообщение
const senderHosts = (sender) => [...new Set([hostOfUrl(sender.tab && sender.tab.url), hostOfUrl(sender.url)].filter(Boolean))].join(' > ');
const failure = (err) => ({ success: false, error: err.message });
const importFailure = err => ({success:false,reason:err?.message === 'Shikimori account changed' ? 'account' :
    err?.name === 'TypeError' && /fetch/i.test(err.message) ? 'network' : 'background'});

const SHOT_MAX_CHARS = 40 * 1024 * 1024;
// Момент из серии (клип или скриншот): только с включённого сайта, а название и серию называет сама страница
async function momentPage(sender, episode) {
    const tab = sender.tab;
    if (!Number.isInteger(tab?.id) || !tab.url?.startsWith('https://')) return { refuse: FORBIDDEN };
    await AgSites.ready;
    const site = AgSites.byUrl(tab.url);
    const settings = await chrome.storage.local.get('ag_settings');
    if (!site || !AgSites.isEnabled(settings.ag_settings || {}, site.id)) return { refuse: FORBIDDEN };
    const info = await chrome.tabs.sendMessage(tab.id, { type: 'AG_GET_PAGE_INFO', episode }, { frameId: 0 });
    const title = info?.title || info?.origTitle;
    if (!title || info.siteId !== site.id || !info.episode) return { refuse: { success: false } };
    return { tab, page: { title, episode: String(info.episode), site: site.id, source: tab.url.split(/[?#]/)[0] } };
}

// Действие: [обработчик, ответ при сбое]. Обработчик возвращает ответ, а ошибку ловит маршрутизатор: отправитель не остаётся без ответа
const MESSAGE_HANDLERS = {
    open_settings: [() => { chrome.runtime.openOptionsPage(); }],
    open_moments: [() => { chrome.tabs.create({ url: chrome.runtime.getURL('moments/index.html') }); }],
    close_current_tab: [(m, sender) => {
        if (sender.tab && sender.tab.id) chrome.tabs.remove(sender.tab.id).catch(() => {});
        return { success: true };
    }, failure],

    // Новый адрес переехавшего сайта: разрешение зритель уже дал в окне расширения (modules/bg-mirrors.js)
    site_mirror_add: [(m, sender) => (isExtensionPage(sender) ? addSiteMirror(m.host, m.siteId) : FORBIDDEN), failure],

    // Журнал сбоев (modules/bg-diag.js)
    diag_note: [(m, sender) => noteDiag(m.where, m.detail, senderHosts(sender)), () => null],
    diag_summary: [async () => ({ text: await diagSummary() }), () => ({ text: '' })],

    // Сайты из реестра (modules/bg-sites.js)
    resolve_site_url: [async (m) => ({ url: await resolveSiteUrl(m.siteId, m) }), () => ({ url: null, failed: true })],
    resolve_all_sites: [async (m) => ({ results: await resolveAllSites(m, { siteIds: m.siteIds }) }), () => ({ results: [] })],
    resolve_shiki_id_redirect: [async (m) => ({ id: await resolveShikiIdFromRedirect(m.url) }), () => ({ id: null })],
    get_native_page_template: [async (m) => ({ html: await getNativePageTemplate(m.origin) }), (err) => {
        console.error('[Anime+] Error fetching native template:', err);
        return { html: null };
    }],

    // Пропуск опенингов
    get_audio_fingerprints: [(m) => getAudioFingerprints(m.id), () => null],
    audio_song_list: [(m) => getSongList(m.id), () => []],
    get_kodik_marks: [findKodikMarks, () => null],
    get_remote_config: [() => getRemoteConfig(), () => null],
    get_episode_prints: [getEpisodePrints, () => []],
    save_episode_print: [saveEpisodePrint, () => null],

    // Данные Shikimori
    resolve_shiki_posters: [async (m) => ({ posters: await getShikiPosters(m.ids || []) }), () => ({ posters: {} })],
    search_shikimori_anime: [async (m) => ({ results: await searchShikimoriAnime(m.query) }), () => ({ results: [] })],
    resolve_shikimori_id: [async (m) => (await resolveShikimoriId(m)) || { id: null }, (err) => ({ id: null, error: err.message })],
    fetch_shikimori: [proxyShikimoriFetch, (err) => {
        console.error('Error fetching shikimori details:', err);
        return { data: null };
    }],
    get_shikimori_anime_related: [(m) => getShikiRelated(m.id), () => ({ related: [] })],
    // Жанры тайтлов Топа для раскладок стилей (top/top.js): в списке рейтинга их нет. Не больше 50 за раз
    get_anime_genres: [(m) => getShikiGenres(Array.isArray(m.ids) ? m.ids.slice(0, 50) : []), () => ({})],
    add_watch_history: [async (m) => { await addToWatchHistory(m.item); await libraryStarted(m.item).catch(() => {}); return { success: true }; }, () => ({ success: false })],
    clip_ranges: [async ({episode,season},sender)=>{
        const tab=sender.tab;
        if(!Number.isInteger(tab?.id)||!tab.url?.startsWith('https://'))return [];
        await AgSites.ready;
        const site=AgSites.byUrl(tab.url);
        const settings=await chrome.storage.local.get('ag_settings');
        if(!site||!AgSites.isEnabled(settings.ag_settings||{},site.id))return [];
        const info=await chrome.tabs.sendMessage(tab.id,{type:'AG_GET_PAGE_INFO',episode},{frameId:0});
        const title=info?.title||info?.origTitle;
        if(!title||info.siteId!==site.id||!info.episode)return null;
        return globalThis.MomentStore.ranges({site:site.id,title,episode:String(info.episode),season});
    },()=>null],
    collect_clip: [async ({token,episode,editor},sender) => {
        if (!Number.isInteger(sender.frameId) || !/^[a-f0-9-]{36}$/.test(token)) return FORBIDDEN;
        const moment = await momentPage(sender, episode);
        if (moment.refuse) return moment.refuse;
        const {tab, page} = moment;
        const key = 'clip:'+token;
        await chrome.storage.session.set({[key]:{tab:tab.id,frame:sender.frameId,...page,expires:Date.now()+600000}});
        try {
            const page = editor===true ? 'editor' : 'index';
            await chrome.tabs.create({url:chrome.runtime.getURL('moments/'+page+'.html#'+token)});
        } catch (err) { await chrome.storage.session.remove(key); throw err; }
        return {success:true};
    },failure],
    // Скриншот кадра: такой же момент в «Моих клипах», только сохраняется сразу, без новой вкладки
    save_shot: [async ({data,time,episode,season,voice},sender) => {
        const moment = await momentPage(sender, episode);
        if (moment.refuse) return moment.refuse;
        if (typeof data !== 'string' || !data || data.length > SHOT_MAX_CHARS || !Number.isFinite(time) || time < 0) return {success:false};
        const blob = new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], {type:'image/png'});
        const text = (value) => (typeof value === 'string' ? value.slice(0,100) : '');
        const {title, site, source} = moment.page;
        const place = await globalThis.MomentStore.saveShot({version:1,kind:'shot',id:crypto.randomUUID(),title,
            episode:moment.page.episode,site,source,start:time,end:time,season:text(season),voice:text(voice),
            bytes:blob.size,created:Date.now()}, blob);
        return {success:true,place};
    },failure],
    voice_watch: [(m,sender) => globalThis.AgScheduleVoices.update(m,sender),failure],

    // Место остановки, общее для всех сайтов, и конец тайтла (modules/bg-shiki.js)
    get_shared_progress: [(m) => getSharedProgress(m.id), () => ({ episodes: {} })],
    save_shared_progress: [(m) => saveSharedProgress(m), failure],
    get_title_finale: [(m) => getTitleFinale(m), () => ({ finished: false })],
    shiki_set_score: [(m) => setShikiScore(m), failure],

    // Jut-Su и расписание
    search_jutsu_direct: [async (m) => ({ url: await findJutsuDirectUrl(m.queryTitle, m.origTitle, m.targetYear) }), (err) => {
        console.error('Error in search_jutsu_direct:', err);
        return { url: null };
    }],
    resolve_direct_jutsu_url: [resolveDirectJutsuUrl, (err, m) => ({ url: m.fallbackUrl })],
    resolve_jutsu_cover: [resolveJutsuCover, () => ({ poster: null, url: null })],
    get_week_schedule: [() => getWeekSchedule(), (err) => {
        console.error('Error in get_week_schedule:', err);
        return { entries: [], loaded: false, watching: null };
    }],
    get_random_shikimori_anime: [getRandomShikimoriAnime, (err) => {
        console.error('Error in get_random_shikimori_anime:', err);
        return { url: null };
    }],
    get_random_anime_card: [getRandomAnimeCard, (err) => {
        console.error('Error in get_random_anime_card:', err);
        return { anime: null, reason: 'error' };
    }],
    get_anime_card: [getAnimeCard, () => ({ anime: null, reason: 'error' })],
    // Франшиза для блока «Порядок просмотра» (modules/bg-franchise.js): порядок строит страница
    get_franchise: [(m) => getFranchise(m.id), () => ({ franchise: null, reason: 'error' })],

    // Подбор аниме вопросами (pick/pick.js): список зрителя и «Отложить»
    pick_seen: [(m, sender) => (isExtensionPage(sender) ? getPickSeen() : FORBIDDEN), () => ({ loggedIn: false, seen: [], planned: [], error: true })],
    pick_add_planned: [(m, sender) => (isExtensionPage(sender) ? addShikiPlanned(m) : FORBIDDEN), failure],

    fullscreen_on: [(m, sender) => setWindowFullscreen(true, sender), failure],
    fullscreen_off: [(m, sender) => setWindowFullscreen(false, sender), failure],

    // Аккаунт Shikimori
    shiki_auth_begin: [async (m, sender) => {
        if (!isExtensionPage(sender)) return FORBIDDEN;
        await beginShikiAuth(m.clientId);
        return { success: true };
    }, failure],
    shiki_auth_expected: [async (m, sender) => ({
        expected: isShikiCodeInProgress(shikiAuthCodeFromUrl(sender.url)) || await isShikiAuthExpected(sender.tab && sender.tab.id)
    }), () => ({ expected: false })],
    shiki_auto_auth: [(m, sender) => completeShikiAuth(m.code, sender.tab && sender.tab.id), failure],
    shiki_oauth_exchange: [(m, sender) => (isExtensionPage(sender) ? exchangeShikiCode(m.code, m.clientId, m.clientSecret) : FORBIDDEN), failure],
    shiki_logout: [() => logoutShiki(), failure],
    shiki_get_status: [() => getShikiStatus(), (err) => ({ isLoggedIn: false, user: null, error: err.message })],
    reset_today_count: [() => resetTodayCount(), failure],
    get_shiki_watching_list: [(m) => m.importPage ? shikiImportPage(m) : getShikiWatchingList(m.status || 'watching'), (err,m) => m.importPage ? importFailure(err) : ({ success: false, error: err.message, items: [] })],
    shiki_import_titles: [shikiImportTitles, importFailure],
    home_search: [homeSearch, () => ({success:false})],
    library_formats: [libraryFormats, () => ({success:false})],
    // Библиотека и список Shikimori (modules/bg-library.js)
    library_changed: [(m, sender) => (isExtensionPage(sender) ? syncLibraryTitles(m.ids) : FORBIDDEN), failure],
    library_removed: [(m, sender) => (isExtensionPage(sender) ? libraryRemoved(m.records) : FORBIDDEN), failure],
    library_info: [(m, sender) => (isExtensionPage(sender) ? libraryInfo(m.ids) : FORBIDDEN), failure],
    library_restore: [(m, sender) => (isExtensionPage(sender) ? restoreLibrary() : FORBIDDEN), failure],
    library_sync: [(m, sender) => (isExtensionPage(sender) ? (m.auto ? syncLibraryIfOld(LIBRARY_AUTO_MS) : syncLibrary()) : FORBIDDEN), failure],
    library_sync_push: [(m, sender) => (isExtensionPage(sender) ? allowLibraryPush(m.on) : FORBIDDEN), failure],
    // Дневник просмотра (modules/shared/diary.js): пишет учёт серий, убирает только страница дневника
    diary_add: [async (m) => { await updateStorageObject(AgDiary.KEY, (saved) => AgDiary.add(saved, m.item)); return { success: true }; }, failure],
    diary_remove: [async (m, sender) => {
        if (!isExtensionPage(sender)) return FORBIDDEN;
        await updateStorageObject(AgDiary.KEY, (saved) => AgDiary.remove(saved, m.key, m.stamps));
        return { success: true };
    }, failure],
    shiki_sync_progress: [async m => {
        const {shikimoriId,episode,status} = m;
        // Учитываем только подтверждение трекера. Перемотка в конец сама по себе не считается просмотром.
        if (m.watchedLocally === true && Number.isSafeInteger(Number(shikimoriId)) && Number(shikimoriId) > 0 &&
            Number.isSafeInteger(episode) && episode > 0) {
            await updateStorageObject('ag_finished_episodes_v1', rows => {
                rows[Number(shikimoriId) + '#' + episode] = {ts:Date.now()};
            },{maxEntries:400}).catch(() => {});
            const res = await syncShikiProgress({shikimoriId,episode,status});
            // Ответ вкладке не ждёт: Shikimori может отвечать долго
            if (!res.success) libraryFinished(shikimoriId,episode).catch(() => {});
            return res;
        }
        return syncShikiProgress({shikimoriId,episode,status});
    }, failure]
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // Принимаем сообщения только от собственных контекстов расширения
    if (!sender || sender.id !== chrome.runtime.id || !message || typeof message.action !== 'string') return false;
    // Неизвестное действие: не держим канал открытым — отправитель сразу получит lastError, а не повиснет
    if (!Object.hasOwn(MESSAGE_HANDLERS, message.action)) return false;

    const [run, onError] = MESSAGE_HANDLERS[message.action];
    Promise.resolve()
        .then(() => run(message, sender))
        .catch((err) => (onError ? onError(err, message) : undefined))
        .then(sendResponse);
    return true;
});

// Адреса переехавших сайтов: после обновления расширения и при отзыве разрешения список скриптов приводится в порядок
const resyncMirrors = () => AgSites.ready.then(syncSiteMirrors).catch(e => console.warn('[Anime+] mirrors:', e));
chrome.runtime.onInstalled.addListener(resyncMirrors);
chrome.runtime.onStartup.addListener(resyncMirrors);
if (chrome.permissions && chrome.permissions.onRemoved) chrome.permissions.onRemoved.addListener(resyncMirrors);
