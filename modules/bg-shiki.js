// modules/bg-shiki.js
// Вход в Shikimori, запросы к его API и запись просмотренных серий в список зрителя

const SHIKI_APP_USER_AGENT = `AnimePlus/${chrome.runtime.getManifest().version} (Browser Extension)`;
const SHIKI_REDIRECT_URI = 'urn:ietf:wg:oauth:2.0:oob';
const SHIKI_CLIENT_ID = (globalThis.SHIKI_CREDENTIALS && globalThis.SHIKI_CREDENTIALS.client_id) || '';

// shikimori.one и shikimori.me теперь отвечают редиректом на shikimori.io.
// При редиректе на другой origin браузер удаляет заголовок Authorization,
// поэтому авторизованные запросы обязаны идти сразу на основной домен.
const SHIKI_API_BASE = 'https://shikimori.io';
const SHIKI_API_DOMAINS = [SHIKI_API_BASE, 'https://shikimori.one', 'https://shikimori.me'];

function toShikiApiUrl(url) {
    return String(url).replace(/^https:\/\/(?:www\.)?shikimori\.(?:one|me|org)(?=\/)/, SHIKI_API_BASE);
}

// ---------- Постеры ----------
// REST API отдаёт для многих (особенно новых) тайтлов заглушку /assets/globals/missing_*.jpg (та самая «лиса»),
// хотя настоящий постер у тайтла есть — он доступен только через GraphQL (poster { mainUrl originalUrl }).

function isMissingShikiPoster(url) {
    return !url || /\/assets\/|missing|no-poster|no-image|stub/i.test(String(url));
}

function absoluteShikiUrl(url) {
    if (!url) return '';
    if (/^https?:\/\//.test(url)) return toShikiApiUrl(url);
    return `${SHIKI_API_BASE}${url.startsWith('/') ? '' : '/'}${url}`;
}

const SHIKI_POSTER_TTL = 7 * 24 * 60 * 60 * 1000;
const SHIKI_POSTER_MISS_TTL = 12 * 60 * 60 * 1000; // «постера нет» перепроверяем чаще
const shikiPosterMemo = new Map();

async function getShikiPosters(ids) {
    const unique = [...new Set((ids || []).map(id => parseInt(id, 10)).filter(Boolean))];
    const result = {};
    if (unique.length === 0) return result;

    const now = Date.now();
    const { shiki_poster_cache: cache = {} } = await chrome.storage.local.get(['shiki_poster_cache']);
    const toFetch = [];
    for (const id of unique) {
        const hit = shikiPosterMemo.get(id) || cache[id];
        const ttl = hit && hit.url ? SHIKI_POSTER_TTL : SHIKI_POSTER_MISS_TTL;
        if (hit && now - hit.ts < ttl) {
            if (hit.url) result[id] = hit.url;
        } else {
            toFetch.push(id);
        }
    }

    const fresh = {};
    for (let i = 0; i < toFetch.length; i += 50) {
        const chunk = toFetch.slice(i, i + 50);
        try {
            const res = await shikiRateFetch(`${SHIKI_API_BASE}/api/graphql`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                body: JSON.stringify({ query: `{ animes(ids: "${chunk.join(',')}", limit: ${chunk.length}) { id poster { mainUrl originalUrl } } }` })
            });
            if (!res.ok) continue;
            const json = await res.json();
            // GraphQL отвечает 200 и при ошибке запроса — такой ответ не кэшируем как «постера нет»
            if (!json || json.errors || !json.data || !Array.isArray(json.data.animes)) continue;
            const found = new Map((json?.data?.animes || []).map(a => [parseInt(a.id, 10), a.poster ? (a.poster.mainUrl || a.poster.originalUrl) : null]));
            chunk.forEach(id => {
                const url = found.get(id) ? absoluteShikiUrl(found.get(id)) : null;
                const entry = { url, ts: now };
                shikiPosterMemo.set(id, entry);
                fresh[id] = entry;
                if (url) result[id] = url;
            });
        } catch (e) {
            console.warn('[Anime+] GraphQL poster fetch failed:', e);
        }
    }

    if (Object.keys(fresh).length > 0) {
        await updateStorageObject('shiki_poster_cache', c => Object.assign(c, fresh), { maxEntries: 2000 });
    }
    return result;
}

// Лучший постер для объекта аниме из REST API: настоящий REST-постер, иначе GraphQL
async function fillShikiPosters(items, { getId = (i) => i.id, getRaw = (i) => i.poster, setPoster = (i, url) => { i.poster = url; } } = {}) {
    const need = items.filter(i => isMissingShikiPoster(getRaw(i)));
    const map = need.length ? await getShikiPosters(need.map(getId)) : {};
    items.forEach(i => {
        const raw = getRaw(i);
        setPoster(i, isMissingShikiPoster(raw) ? (map[parseInt(getId(i), 10)] || '') : absoluteShikiUrl(raw));
    });
    return items;
}

// У API Shikimori лимит: 5 запросов в секунду и 90 в минуту на всё расширение. Запросы встают в одну очередь
const SHIKI_MIN_GAP_MS = 220;
const SHIKI_MINUTE_LIMIT = 85;
const SHIKI_RETRY_WAIT_MS = 1500;
const shikiRecentRequests = [];
let shikiRequestQueue = Promise.resolve();

const shikiSleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function shikiSlot() {
    const turn = shikiRequestQueue.then(async () => {
        const now = Date.now();
        while (shikiRecentRequests.length && now - shikiRecentRequests[0] >= 60000) shikiRecentRequests.shift();
        const last = shikiRecentRequests[shikiRecentRequests.length - 1];
        let wait = last ? last + SHIKI_MIN_GAP_MS - now : 0;
        if (shikiRecentRequests.length >= SHIKI_MINUTE_LIMIT) wait = Math.max(wait, shikiRecentRequests[0] + 60000 - now);
        if (wait > 0) await shikiSleep(wait);
        shikiRecentRequests.push(Date.now());
    });
    shikiRequestQueue = turn;
    return turn;
}

async function shikiRateFetch(url, options) {
    await shikiSlot();
    return fetch(url, options);
}

async function fetchShikimoriApi(endpoint) {
    const headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'application/json'
    };
    let retried = false;
    for (let i = 0; i < SHIKI_API_DOMAINS.length; i++) {
        try {
            await shikiSlot();
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 3000);
            const resp = await fetch(`${SHIKI_API_DOMAINS[i]}${endpoint}`, { headers, signal: controller.signal });
            clearTimeout(timeoutId);
            if (resp.ok) {
                return await resp.json();
            }
            if (resp.status === 404) return null;
            // Зеркала ведут на один сервер: на другом адресе лимит тот же
            if (resp.status === 429) {
                if (retried) return null;
                retried = true;
                await shikiSleep(SHIKI_RETRY_WAIT_MS);
                i--;
            }
        } catch (e) {}
    }
    return null;
}

// ---------- Хранилище секретов ----------
// Токены и секрет приложения лежат в IndexedDB расширения: она доступна только фону и страницам расширения.
// chrome.storage.local читают и content-скрипты, а они работают в том числе в чужих кадрах плееров.

const SHIKI_SECRET_KEYS = ['shiki_access_token', 'shiki_refresh_token', 'shiki_client_secret'];
const SHIKI_VAULT_DB = 'anime-plus-vault';
const SHIKI_VAULT_STORE = 'secrets';

function openShikiVaultDb() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(SHIKI_VAULT_DB, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(SHIKI_VAULT_STORE);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

/** Одна транзакция: work получает хранилище и возвращает то, что нужно отдать после её завершения */
function shikiVaultTx(db, mode, work) {
    return new Promise((resolve, reject) => {
        const tx = db.transaction(SHIKI_VAULT_STORE, mode);
        const result = work(tx.objectStore(SHIKI_VAULT_STORE));
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
    });
}

function idbShikiVault(db) {
    return {
        async read() {
            const requests = await shikiVaultTx(db, 'readonly', store => SHIKI_SECRET_KEYS.map(key => [key, store.get(key)]));
            return Object.fromEntries(requests.filter(([, r]) => r.result !== undefined).map(([key, r]) => [key, r.result]));
        },
        write: (patch) => shikiVaultTx(db, 'readwrite', (store) => { for (const [key, value] of Object.entries(patch)) store.put(value, key); }),
        remove: (keys) => shikiVaultTx(db, 'readwrite', (store) => { for (const key of keys) store.delete(key); })
    };
}

// Без IndexedDB (тесты, повреждённый профиль браузера) секреты живут в памяти фона: вход придётся повторить, но наружу они не попадут
function memoryShikiVault() {
    const data = {};
    return {
        read: async () => ({ ...data }),
        write: async (patch) => { Object.assign(data, patch); },
        remove: async (keys) => { for (const key of keys) delete data[key]; }
    };
}

async function openShikiVault() {
    let vault = null;
    try {
        vault = idbShikiVault(await openShikiVaultDb());
    } catch (e) {
        if (typeof indexedDB !== 'undefined' && globalThis.noteDiag) noteDiag('shiki_vault_unavailable', String(e && e.message));
        vault = memoryShikiVault();
    }
    // Прошлые версии держали секреты в chrome.storage.local: переносим и убираем оттуда
    const old = await chrome.storage.local.get(SHIKI_SECRET_KEYS);
    const found = Object.fromEntries(SHIKI_SECRET_KEYS.filter(key => old[key] !== undefined && old[key] !== null).map(key => [key, old[key]]));
    if (Object.keys(found).length > 0) {
        await vault.write({ ...found, ...await vault.read() });
        await chrome.storage.local.remove(SHIKI_SECRET_KEYS);
    }
    return vault;
}

let shikiVaultOpening = null;
function shikiVault() {
    if (!shikiVaultOpening) {
        shikiVaultOpening = openShikiVault();
        // Сбой открытия не запоминаем: следующий запрос попробует снова
        shikiVaultOpening.catch(() => { shikiVaultOpening = null; });
    }
    return shikiVaultOpening;
}

async function readShikiSecrets() {
    return (await shikiVault()).read();
}

/** Сохраняет данные входа: секреты уходят в хранилище фона, остальное в chrome.storage.local */
async function saveShikiAuth(values) {
    const secrets = {};
    const open = {};
    for (const [key, value] of Object.entries(values)) (SHIKI_SECRET_KEYS.includes(key) ? secrets : open)[key] = value;
    if (Object.keys(secrets).length > 0) await (await shikiVault()).write(secrets);
    if (Object.keys(open).length > 0) await chrome.storage.local.set(open);
}

// Профиль и данные входа лежат в разных хранилищах. Читаем и меняем их последовательно.
// Сетевых запросов в этой очереди нет.
let accountOperations = Promise.resolve();
function withAccount(operation) {
    const result = accountOperations.then(operation);
    accountOperations = result.then(() => {}, () => {});
    return result;
}

function getShikiTokens() {
    return withAccount(readAccount);
}

async function readAccount() {
    const data = {
        ...await chrome.storage.local.get(['shiki_client_id', 'shiki_token_expires_at', 'shiki_user']),
        ...await readShikiSecrets()
    };
    if (!data.shiki_client_id || typeof data.shiki_client_id !== 'string' || !data.shiki_client_id.trim()) {
        data.shiki_client_id = SHIKI_CLIENT_ID;
    }
    return data;
}

async function shikiFetch(url, options = {}, isRetry = false, owner = null) {
    url = toShikiApiUrl(url);
    let tokens = await getShikiTokens();
    const checkOwner = () => {
        if (owner != null && (!tokens.shiki_access_token || tokens.shiki_user?.id !== owner)) throw new Error('Shikimori account changed');
    };
    checkOwner();
    const startToken = tokens.shiki_access_token;

    if (tokens.shiki_access_token && tokens.shiki_token_expires_at) {
        const now = Math.floor(Date.now() / 1000);
        if (now >= tokens.shiki_token_expires_at - 60 && tokens.shiki_refresh_token) {
            tokens = await refreshShikiToken(tokens);
            checkOwner();
        }
    }

    const headers = {
        'User-Agent': SHIKI_APP_USER_AGENT,
        ...(options.headers || {})
    };

    if (tokens.shiki_access_token) {
        headers['Authorization'] = `Bearer ${tokens.shiki_access_token}`;
    }

    let res = await shikiRateFetch(url, { ...options, headers });

    if ((res.status === 429 || res.status === 503) && !isRetry) {
        console.warn(`[Anime+] HTTP ${res.status} rate-limited. Waiting 1.5s before retry...`);
        await new Promise(resolve => setTimeout(resolve, 1500));
        return shikiFetch(url, options, true, owner);
    }

    if (res.status === 401 && !isRetry && tokens.shiki_refresh_token) {
        tokens = await refreshShikiToken(tokens);
        checkOwner();
        if (tokens.shiki_access_token) {
            headers['Authorization'] = `Bearer ${tokens.shiki_access_token}`;
            res = await shikiRateFetch(url, { ...options, headers });
        }
    }

    // Вход сломан, только если обновить токен нечем или Shikimori не принял и новый. Отказ самого обновления
    // отмечает requestShikiTokenRefresh, а недоступный сервер входа — не повод просить зрителя войти заново
    if (res.status === 401 && (!tokens.shiki_refresh_token || tokens.shiki_access_token !== startToken)) {
        await chrome.storage.local.set({
            shiki_auth_error: true,
            shiki_auth_error_time: Date.now()
        });
    }

    return res;
}

async function postShikiOAuthToken(bodyObj, isRetry = false) {
    const workerUrl = (globalThis.SHIKI_CREDENTIALS && globalThis.SHIKI_CREDENTIALS.worker_url) || "https://animeplus.ruscadred.workers.dev";

    if (workerUrl && workerUrl.trim().startsWith('http')) {
        try {
            const res = await fetch(workerUrl.trim(), {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'User-Agent': SHIKI_APP_USER_AGENT
                },
                body: JSON.stringify(bodyObj)
            });

            if (res.status === 429 && !isRetry) {
                console.warn('[Anime+] Worker HTTP 429 rate limit. Waiting 2s before retry...');
                await new Promise(resolve => setTimeout(resolve, 2000));
                return postShikiOAuthToken(bodyObj, true);
            }

            // 404 — своё приложение зрителя: сервер входа отсылает к Shikimori напрямую
            if (res.status !== 404) return res;
        } catch (e) {
            console.warn('[Anime+] Сервер входа недоступен:', e);
        }
    }

    // Напрямую Shikimori выдаёт токены только с секретом. Он есть лишь у своего приложения зрителя:
    // без него ответ всегда invalid_client, и зритель видел бы непонятную ошибку вместо настоящей причины
    if (!bodyObj.client_secret) {
        return new Response(JSON.stringify({ error: 'auth_server_unreachable' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
    }

    const searchParams = new URLSearchParams();
    for (const k in bodyObj) {
        if (bodyObj[k]) searchParams.append(k, bodyObj[k]);
    }
    const bodyStr = searchParams.toString();
    const headers = {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': SHIKI_APP_USER_AGENT
    };

    const domains = SHIKI_API_DOMAINS;
    let lastRes = null;

    for (const domain of domains) {
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 4000);
            const res = await fetch(`${domain}/oauth/token`, {
                method: 'POST',
                headers: headers,
                body: bodyStr,
                signal: controller.signal
            });
            clearTimeout(timer);

            if (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 404)) {
                return res;
            }
            lastRes = res;
        } catch (e) {
            console.warn(`[Anime+] OAuth token fetch failed for ${domain}:`, e);
        }
    }

    return lastRes || new Response('Не удалось связаться с серверами Shikimori', { status: 500 });
}

// Refresh-токен одноразовый: второй параллельный запрос получил бы отказ и показал ошибку входа при рабочих токенах
let shikiRefreshInFlight = null;

function refreshShikiToken(tokens) {
    if (!shikiRefreshInFlight) {
        shikiRefreshInFlight = requestShikiTokenRefresh(tokens).finally(() => { shikiRefreshInFlight = null; });
    }
    return shikiRefreshInFlight;
}

async function requestShikiTokenRefresh(tokens) {
    if (!tokens.shiki_refresh_token) {
        return tokens;
    }
    try {
        const payload = {
            grant_type: 'refresh_token',
            client_id: tokens.shiki_client_id || SHIKI_CLIENT_ID,
            refresh_token: tokens.shiki_refresh_token
        };
        if (tokens.shiki_client_secret) payload.client_secret = tokens.shiki_client_secret;

        const res = await postShikiOAuthToken(payload);
        if (res.ok) {
            const data = await res.json();
            return await withAccount(async () => {
                const current = await readAccount();
                if (current.shiki_refresh_token !== tokens.shiki_refresh_token) return current;
                const updated = {
                    shiki_access_token: data.access_token,
                    shiki_refresh_token: data.refresh_token,
                    shiki_token_expires_at: Math.floor(Date.now() / 1000) + (data.expires_in || 86400),
                    shiki_auth_error: false
                };
                await saveShikiAuth(updated);
                return { ...current, ...updated };
            });
        } else if (res.status === 400 || res.status === 401) {
            if (globalThis.noteDiag) noteDiag('shiki_refresh_rejected', `HTTP ${res.status}`);
            await chrome.storage.local.set({
                shiki_auth_error: true,
                shiki_auth_error_time: Date.now()
            });
        }
    } catch (e) {
        console.error('[Anime+] Error refreshing Shikimori token:', e);
    }
    return tokens;
}

// Ответы сервера входа и Shikimori: зритель видит, что случилось и что делать, а не код ошибки
const SHIKI_AUTH_ERRORS = {
    invalid_grant: 'Код входа устарел или уже использован. Нажмите «Войти» ещё раз.',
    invalid_client: 'Shikimori не принял приложение. Если в настройках указано своё приложение, проверьте его Client ID и секрет.',
    auth_server_unreachable: 'Сервер входа Anime+ недоступен. Проверьте интернет и попробуйте позже.',
    not_configured: 'Сервер входа Anime+ недоступен. Попробуйте позже.',
    server: 'Сервер входа Anime+ недоступен. Попробуйте позже.',
    shikimori_unreachable: 'Shikimori не отвечает. Попробуйте позже.'
};

function shikiAuthErrorText(status, errText) {
    let code = '';
    try { code = String(JSON.parse(errText).error || ''); } catch (e) {}
    if (Object.hasOwn(SHIKI_AUTH_ERRORS, code)) return SHIKI_AUTH_ERRORS[code];
    if (status === 429) return 'Слишком много попыток входа. Подождите минуту и попробуйте снова.';
    if (status >= 500) return 'Shikimori не отвечает. Попробуйте позже.';
    // Неизвестный ответ: код ошибки пригодится для письма в поддержку, разметка страницы — нет
    const title = (String(errText).match(/<title>(.*?)<\/title>/i) || [])[1];
    const detail = code || title || `HTTP ${status}`;
    return `Не удалось войти (${String(detail).slice(0, 80)}). Попробуйте ещё раз.`;
}

if (!globalThis.activeOAuthPromises) globalThis.activeOAuthPromises = new Map();

async function exchangeShikiCode(code, clientId, clientSecret) {
    if (!code) {
        throw new Error('Код авторизации обязателен!');
    }
    const cleanCode = code.trim();

    if (globalThis.activeOAuthPromises.has(cleanCode)) {
        return globalThis.activeOAuthPromises.get(cleanCode);
    }

    const promise = (async () => {
        const tokens = await getShikiTokens();
        const cleanClientId = (clientId || tokens.shiki_client_id || SHIKI_CLIENT_ID).trim();
        const cleanClientSecret = (clientSecret || tokens.shiki_client_secret || "").trim();

        const payload = {
            grant_type: 'authorization_code',
            client_id: cleanClientId,
            code: cleanCode,
            redirect_uri: SHIKI_REDIRECT_URI
        };
        if (cleanClientSecret) payload.client_secret = cleanClientSecret;

        const res = await postShikiOAuthToken(payload);

        if (!res.ok) {
            const errText = await res.text();
            console.error('[Anime+] Shikimori auth error response:', errText);
            throw new Error(shikiAuthErrorText(res.status, errText));
        }

        const tokenData = await res.json();
        const expiresAt = Math.floor(Date.now() / 1000) + (tokenData.expires_in || 86400);

        const storageToSet = {
            shiki_client_id: cleanClientId,
            shiki_access_token: tokenData.access_token,
            shiki_refresh_token: tokenData.refresh_token,
            shiki_token_expires_at: expiresAt,
            shiki_auth_error: false
        };
        if (cleanClientSecret) storageToSet.shiki_client_secret = cleanClientSecret;

        // Профиль нужен окну расширения сразу после входа: при сбое пробуем ещё раз
        const headers = { 'User-Agent': SHIKI_APP_USER_AGENT, 'Authorization': `Bearer ${tokenData.access_token}` };
        let userInfo = null;
        for (let attempt = 0; attempt < 2 && !userInfo; attempt++) {
            try {
                const userRes = await shikiRateFetch(`${SHIKI_API_BASE}/api/users/whoami`, { headers });
                if (userRes.ok) userInfo = await userRes.json();
            } catch (e) {}
        }
        await withAccount(async () => {
            await chrome.storage.local.remove(['shiki_user']);
            await saveShikiAuth({ ...storageToSet, ...(userInfo ? { shiki_user: userInfo } : {}) });
        });

        return { success: true, user: userInfo };
    })();

    globalThis.activeOAuthPromises.set(cleanCode, promise);
    // Неудачный обмен забываем: иначе тот же код до засыпания фона возвращал бы прежнюю ошибку, не пытаясь снова
    promise.catch(() => {
        if (globalThis.activeOAuthPromises.get(cleanCode) === promise) globalThis.activeOAuthPromises.delete(cleanCode);
    });
    return promise;
}

// ---------- Привязка аккаунта ----------
// Код с адреса принимается только во вкладке, которую открыла кнопка «Войти». Иначе чужая ссылка с кодом
// незаметно привязала бы расширение к чужому аккаунту. Код, вставленный в окне расширения вручную, идёт через exchangeShikiCode.

const SHIKI_AUTH_PENDING_KEY = 'shiki_auth_pending';
const SHIKI_AUTH_PENDING_TTL = 15 * 60 * 1000;
const SHIKI_AUTH_HOST = /^(?:www\.)?shikimori\.(?:io|one|me|org)$/;
let shikiAuthOpening = null;

function shikiAuthCodeFromUrl(urlStr) {
    try {
        const url = new URL(urlStr);
        if (url.protocol !== 'https:' || !SHIKI_AUTH_HOST.test(url.hostname)) return null;
        const match = url.pathname.match(/^\/oauth\/authorize\/([\w-]{20,80})\/?$/);
        return match ? match[1] : null;
    } catch (e) {
        return null;
    }
}

function beginShikiAuth(clientId) {
    const id = clientId || SHIKI_CLIENT_ID;
    const url = `${SHIKI_API_BASE}/oauth/authorize?client_id=${encodeURIComponent(id)}&redirect_uri=${encodeURIComponent(SHIKI_REDIRECT_URI)}&response_type=code&scope=user_rates`;
    // Страница может спросить о себе раньше, чем вкладка будет записана: isShikiAuthExpected дожидается этой записи
    shikiAuthOpening = chrome.tabs.create({ url, active: true }).then(async (tab) => {
        await chrome.storage.session.set({ [SHIKI_AUTH_PENDING_KEY]: { tabId: tab.id, at: Date.now() } });
        return tab.id;
    });
    return shikiAuthOpening;
}

async function isShikiAuthExpected(tabId) {
    if (shikiAuthOpening) await shikiAuthOpening.catch(() => {});
    if (tabId === undefined || tabId === null) return false;
    const { [SHIKI_AUTH_PENDING_KEY]: pending } = await chrome.storage.session.get([SHIKI_AUTH_PENDING_KEY]);
    return !!pending && pending.tabId === tabId && Date.now() - pending.at < SHIKI_AUTH_PENDING_TTL;
}

/** Код уже принят или обменивается: страница и фон видят его независимо друг от друга */
function isShikiCodeInProgress(code) {
    return globalThis.activeOAuthPromises.has(String(code || '').trim());
}

async function completeShikiAuth(code, tabId) {
    const cleanCode = String(code || '').trim();
    try {
        if (!isShikiCodeInProgress(cleanCode) && !(await isShikiAuthExpected(tabId))) {
            return { success: false, reason: 'not_expected', error: 'Вход не запрашивался. Откройте окно расширения и нажмите «Войти».' };
        }
        const res = await exchangeShikiCode(cleanCode);
        await chrome.storage.session.remove([SHIKI_AUTH_PENDING_KEY]);
        return res;
    } catch (err) {
        return { success: false, error: err.message };
    }
}

async function accountWithProfile() {
    const tokens = await getShikiTokens();
    if (!tokens.shiki_access_token || tokens.shiki_user) return tokens;
    try {
        const res = await shikiFetch(`${SHIKI_API_BASE}/api/users/whoami`);
        if (res.ok) {
            const profile = await res.json();
            return withAccount(async () => {
                const current = await readAccount();
                if (current.shiki_access_token !== tokens.shiki_access_token || current.shiki_user) return current;
                if (profile?.id) {
                    await chrome.storage.local.set({ shiki_user: profile });
                    current.shiki_user = profile;
                }
                return current;
            });
        }
    } catch (e) {
        console.warn('[Anime+] Failed to auto-fetch whoami:', e);
    }
    return tokens;
}

async function getShikiStatus() {
    const tokens = await accountWithProfile();
    const key = todayKey(tokens.shiki_user?.id);
    const stored = await chrome.storage.local.get(['shiki_last_sync_time', 'shiki_last_sync_status', 'shiki_auth_error', key]);
    const today = stored[key];
    const todayCount = today?.date === localDateKey() && Array.isArray(today.episodes) ? today.episodes.length : 0;

    return {
        isLoggedIn: !!(tokens.shiki_access_token && tokens.shiki_user),
        user: tokens.shiki_user || null,
        clientId: tokens.shiki_client_id || '',
        lastSyncTime: stored.shiki_last_sync_time || null,
        lastSyncStatus: stored.shiki_last_sync_status || null,
        authError: stored.shiki_auth_error === true,
        todayCount
    };
}

const todayKey = id => `shiki_today_${id || 'guest'}`;
let counterWrites = Promise.resolve();

function writeCounter(owner, episode) {
    const key = todayKey(owner);
    const write = counterWrites.then(async () => {
        const date = localDateKey();
        const saved = (await chrome.storage.local.get([key]))[key];
        const episodes = episode && saved?.date === date && Array.isArray(saved.episodes) ? [...saved.episodes] : [];
        if (episode && !episodes.includes(episode)) episodes.push(episode);
        await chrome.storage.local.set({
            [key]: { date, episodes },
            ...(episode ? { shiki_last_sync_time: Date.now(), shiki_last_sync_status: 'success', shiki_auth_error: false } : {})
        });
        return { success: true, todayCount: episodes.length };
    });
    counterWrites = write.catch(() => {});
    return write;
}

async function resetTodayCount() {
    return writeCounter((await getShikiTokens()).shiki_user?.id, null);
}

async function getShikiRelated(id) {
    const list = await fetchShikimoriApi(`/api/animes/${id}/related`);
    if (!Array.isArray(list)) return { related: [] };
    const related = list.map((item) => {
        const rel = item.anime || item.manga;
        // Номер и год попадают в разметку страницы: только цифры
        const id = rel ? parseInt(rel.id, 10) : 0;
        if (!id) return null;
        const poster = rel.image ? (rel.image.original || rel.image.preview || '') : '';
        return {
            id,
            name: rel.name,
            russian: rel.russian || rel.name,
            relation: item.relation_russian || item.relation || 'Связанное',
            kind: rel.kind ? rel.kind.toUpperCase() : '',
            year: (String(rel.aired_on || '').match(/^\d{4}/) || [''])[0],
            poster: poster && !poster.startsWith('http') ? `${SHIKI_API_BASE}${poster}` : poster
        };
    }).filter(Boolean);
    await fillShikiPosters(related.filter(r => r.id));
    return { related };
}

function logoutShiki() {
    return withAccount(clearShikiAccount);
}

async function clearShikiAccount() {
    // Секрет своего приложения остаётся, как и его client_id: с ними зритель входит снова
    await (await shikiVault()).remove(['shiki_access_token', 'shiki_refresh_token']);
    await chrome.storage.local.remove([
        'shiki_token_expires_at',
        'shiki_user',
        'shiki_auth_error',
        'shiki_auth_error_time',
        'shiki_last_sync_time',
        'shiki_last_sync_status'
    ]);
    return { success: true };
}

const SHIKI_LIST_LIMIT = 300;
// Больше за один запрос /api/animes не отдаёт
const SHIKI_ANIMES_PAGE = 50;

// Home запрашивает по одной странице, чтобы длинный импорт не зависел от
// времени жизни одного сообщения service worker и размера локального кэша.
const importId = value => /^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value));

async function importRows(path,owner) {
    const res = await shikiFetch(SHIKI_API_BASE + path, {}, false, owner);
    if (!res.ok) return {success:false,http:res.status};
    const rows = await res.json().catch(() => null);
    return Array.isArray(rows) ? rows : {success:false,reason:'format'};
}

async function shikiImportPage({owner, status, importPage, withTitles}) {
    if (!importId(owner) || !Number.isSafeInteger(importPage) || importPage < 1 ||
        !['watching','rewatching','planned','completed','on_hold','dropped'].includes(status)) return {success:false,reason:'params'};
    const limit = withTitles ? SHIKI_ANIMES_PAGE : SHIKI_LIST_LIMIT;
    const path = withTitles ? `/api/users/${owner}/anime_rates?status=${status}` :
        `/api/v2/user_rates?user_id=${owner}&target_type=Anime&status=${status}`;
    const rows = await importRows(path + `&limit=${limit}&page=${importPage}`,owner);
    if (!Array.isArray(rows)) return rows;
    if (rows.some(r => !importId(r?.anime?.id ?? r?.target_id) || (r.status && r.status !== status))) {
        return {success:false,reason:'format'};
    }
    const items = rows.map(r => ({
        animeId:Number(r.anime?.id ?? r.target_id),name:r.anime?.name,russian:r.anime?.russian,kind:r.anime?.kind,
        year:Number(String(r.anime?.aired_on || '').slice(0,4)) || null,
        poster:absoluteShikiUrl(r.anime?.image?.original || r.anime?.image?.preview)
    }));
    // Список с названиями отдаёт на одну запись больше лимита. Запасной запрос страниц не знает: весь список приходит сразу
    return {success:true,userId:owner,items,more:withTitles ? rows.length >= limit : rows.length === limit};
}

async function shikiImportTitles({owner, ids}) {
    if (!importId(owner) || !Array.isArray(ids) || !ids.length ||
        ids.length > SHIKI_ANIMES_PAGE || !ids.every(id => Number.isSafeInteger(id) && id > 0)) return {success:false,reason:'params'};
    const rows = await importRows(`/api/animes?ids=${ids.join(',')}&limit=${ids.length}`,owner);
    if (!Array.isArray(rows)) return rows;
    return {success:true,userId:owner,items:rows.filter(a => ids.includes(Number(a?.id))).map(a => ({
        animeId:Number(a.id),russian:a.russian,name:a.name,kind:a.kind,year:Number(String(a.aired_on || '').slice(0,4)) || null,
        poster:absoluteShikiUrl(a.image?.original || a.image?.preview)
    }))};
}

async function libraryFormats({ids}) {
    if (!Array.isArray(ids) || !ids.length || ids.length > SHIKI_ANIMES_PAGE ||
        !ids.every(id => Number.isSafeInteger(id) && id > 0)) return {success:false};
    const rows = await fetchShikimoriApi(`/api/animes?ids=${ids.join(',')}&limit=${ids.length}`);
    if (!Array.isArray(rows)) return {success:false};
    return {success:true,items:rows.filter(a => ids.includes(Number(a?.id)) && typeof a.kind === 'string')
        .map(a => ({id:Number(a.id),kind:a.kind}))};
}

async function homeSearch({query}) {
    if (typeof query !== 'string' || query.length > 120 || query.trim().length < 2) return {success:false};
    const rows = await fetchShikimoriApi('/api/animes?search=' + encodeURIComponent(query) + '&limit=50&censored=true');
    if (!Array.isArray(rows)) return {success:false};
    return {success:true,items:rows.filter(a => Number.isSafeInteger(a?.id) && (a.russian || a.name) &&
        !['music','pv','cm'].includes(a.kind)).map(a => ({
        id:a.id,ru:a.russian || a.name,en:a.name || '',year:a.aired_on?.slice(0,4),
        eps:a.episodes,kind:a.kind,score:a.score,poster:absoluteShikiUrl(a.image?.original || a.image?.preview)
    }))};
}

async function watchingRates(userId, status) {
    const rates = [];
    const seen = new Set();
    for (let page = 1; ; page++) {
        const res = await shikiFetch(`${SHIKI_API_BASE}/api/v2/user_rates?user_id=${userId}&target_type=Anime&status=${status}&limit=${SHIKI_LIST_LIMIT}&page=${page}`, {}, false, userId);
        if (!res.ok) return null;
        const batch = await res.json();
        if (!Array.isArray(batch)) return null;
        const before = rates.length;
        for (const rate of batch) {
            if (!rate?.target_id || seen.has(rate.target_id)) continue;
            seen.add(rate.target_id);
            rates.push(rate);
        }
        if (batch.length < SHIKI_LIST_LIMIT) return rates;
        if (rates.length === before) return null;
    }
}

async function getShikiWatchingList(targetStatus = 'watching') {
    const tokens = await getShikiTokens();
    if (!tokens.shiki_access_token || !tokens.shiki_user || !tokens.shiki_user.id) {
        return { success: false, reason: 'not_logged_in', items: [] };
    }
    const userId = tokens.shiki_user.id;
    const cleanStatus = ['watching','rewatching','planned','completed','on_hold','dropped'].includes(targetStatus)
        ? targetStatus : 'watching';
    const cacheKey = `shiki_list_cache_${userId}_${cleanStatus}`;

    let cachedItems = null;
    try {
        const cacheRes = await chrome.storage.local.get([cacheKey]);
        if (cacheRes && Array.isArray(cacheRes[cacheKey])) {
            cachedItems = cacheRes[cacheKey];
        }
    } catch (e) {}

    try {
        const rates = await watchingRates(userId, cleanStatus);
        if (rates) {
            if (Array.isArray(rates) && rates.length === 0) {
                await chrome.storage.local.set({ [cacheKey]: [] });
                return { success: true, userId, items: [] };
            }
            if (Array.isArray(rates) && rates.length > 0) {
                const animeIds = rates.map(r => r.target_id).filter(Boolean);
                if (animeIds.length > 0) {
                    const animeMap = new Map();
                    for (let i = 0; i < animeIds.length; i += SHIKI_ANIMES_PAGE) {
                        const chunk = animeIds.slice(i, i + SHIKI_ANIMES_PAGE);
                        const animeRes = await shikiFetch(`https://shikimori.io/api/animes?ids=${chunk.join(',')}&limit=${chunk.length}`);
                        if (!animeRes.ok) throw new Error('Incomplete anime list');
                        const animeList = await animeRes.json();
                        if (Array.isArray(animeList)) animeList.forEach(a => animeMap.set(a.id, a));
                    }

                    const items = rates.map(rate => {
                        const anime = animeMap.get(rate.target_id) || {};
                        let poster = anime.image ? (anime.image.original || anime.image.preview || '') : '';
                        if (poster && !poster.startsWith('http')) {
                            poster = 'https://shikimori.io' + (poster.startsWith('/') ? '' : '/') + poster;
                        }
                        return {
                            rateId: rate.id,
                            animeId: rate.target_id,
                            russian: anime.russian || anime.name || 'Аниме',
                            name: anime.name || '',
                            episodesWatched: rate.episodes || 0,
                            episodesTotal: anime.episodes || 0,
                            poster: poster,
                            kind: (anime.kind || '').toUpperCase(),
                            score: anime.score || null
                        };
                    });

                    await fillShikiPosters(items, { getId: i => i.animeId });
                    await chrome.storage.local.set({ [cacheKey]: items });
                    return { success: true, userId, items };
                }
            }
        }
    } catch (err) {
        console.error("[Anime+] getShikiWatchingList network error:", err);
    }

    if (cachedItems) {
        return { success: true, userId, items: cachedItems, fromCache: true };
    }

    return { success: false, reason: 'fetch_failed', items: [] };
}

/** Список «Смотрю» по всем страницам: { [id тайтла]: просмотрено серий }. Без входа или при сбое сети — null */
async function getShikiWatchingProgress() {
    try {
        const tokens = await getShikiTokens();
        if (!tokens.shiki_access_token || !tokens.shiki_user || !tokens.shiki_user.id) return null;
        const rates = await watchingRates(tokens.shiki_user.id, 'watching');
        if (!Array.isArray(rates)) return null;
        return Object.fromEntries(rates.filter(r => r && r.target_id).map(r => [r.target_id, r.episodes || 0]));
    } catch (e) {
        return null;
    }
}

// Локальная дата (а не UTC из toISOString), иначе «сегодня» сбрасывается в 03:00 по Москве
function localDateKey(d = new Date()) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function bumpTodayCounter(targetId, epNumber, owner) {
    return writeCounter(owner ?? (await getShikiTokens()).shiki_user?.id, `${targetId}_${epNumber}`);
}

// Определение ID тайтла на Shikimori по набору названий (оригинал, русское, синонимы) и году.
// Результат кэшируется на 30 дней, чтобы не дёргать API на каждой серии.
const SHIKI_ID_CACHE_TTL = 30 * 24 * 60 * 60 * 1000;

async function resolveShikimoriId({ titles = [], year = '', kind = '' }) {
    const cleanTitles = [...new Set(titles.map(t => String(t || '').trim()).filter(Boolean))];
    if (cleanTitles.length === 0) return null;

    const cacheKey = `${cleanTitles[0].toLowerCase()}|${year}`;
    const { shiki_id_cache: cache = {} } = await chrome.storage.local.get(['shiki_id_cache']);
    const hit = cache[cacheKey];
    if (hit && Date.now() - hit.ts < SHIKI_ID_CACHE_TTL) return hit.data;

    const norm = globalThis.AgTitleMatch.normalize;
    const normTitles = cleanTitles.map(norm);

    // Пробуем полные названия, затем укороченные до двоеточия/тире
    const queries = [...cleanTitles];
    cleanTitles.forEach(t => {
        const short = t.split(/[:—–]|\s-\s/)[0].trim();
        if (short && short !== t && !queries.includes(short)) queries.push(short);
    });

    let best = null;
    let bestScore = -Infinity;
    for (const q of queries) {
        const list = await fetchShikimoriApi(`/api/animes?search=${encodeURIComponent(q)}&limit=8`);
        if (!Array.isArray(list) || list.length === 0) continue;

        list.forEach((item, idx) => {
            const names = [item.name, item.russian, ...(item.english || []), ...(item.synonyms || [])].map(norm).filter(Boolean);
            let score = -idx * 5; // порядок выдачи Shikimori тоже важен
            if (names.some(n => normTitles.includes(n))) score += 100;
            else if (names.some(n => normTitles.some(t => t && (n.startsWith(t) || t.startsWith(n))))) score += 40;
            const itemYear = item.aired_on ? String(item.aired_on).slice(0, 4) : '';
            if (year && itemYear) score += itemYear === String(year) ? 50 : -30;
            if (kind && item.kind && String(item.kind).toLowerCase() === String(kind).toLowerCase()) score += 10;
            // Фильм и сериал с похожим началом названия: лучше не отметить ничего, чем отметить чужой тайтл
            if (kind && item.kind && (String(kind).toLowerCase() === 'movie') !== (String(item.kind).toLowerCase() === 'movie')) score -= 60;
            if (score > bestScore) { bestScore = score; best = item; }
        });
        if (bestScore >= 100) break;
    }

    if (!best || bestScore < 0) return null;

    const data = { id: best.id, name: best.name, russian: best.russian };
    await updateStorageObject('shiki_id_cache', c => { c[cacheKey] = { ts: Date.now(), data }; }, { maxEntries: 500 });
    return data;
}

// Жанры тайтлов одним запросом GraphQL: в REST-поиске их нет. Без жанров карточка всё равно показывается
async function getShikiGenres(ids) {
    const unique = [...new Set(ids.map(id => parseInt(id, 10)).filter(Boolean))];
    if (unique.length === 0) return {};
    try {
        const res = await shikiRateFetch(`${SHIKI_API_BASE}/api/graphql`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            body: JSON.stringify({ query: `{ animes(ids: "${unique.join(',')}", limit: ${unique.length}) { id genres { russian } } }` })
        });
        if (!res.ok) return {};
        const json = await res.json();
        const list = json && json.data && Array.isArray(json.data.animes) ? json.data.animes : [];
        return Object.fromEntries(list.map(a => [String(a.id), (a.genres || []).map(g => g.russian).filter(Boolean)]));
    } catch (e) {
        return {};
    }
}

/** Тайтлы для объединённого поиска на AnimeGO: тех, что нет в выдаче сайта, открывает синтетическая страница /anime/shiki-<id> */
async function searchShikimoriAnime(query) {
    const list = await fetchShikimoriApi(`/api/animes?search=${encodeURIComponent(query)}&limit=8&censored=true`);
    if (!Array.isArray(list)) return [];
    const shown = list.filter(item => item && item.id && !['music', 'pv', 'cm'].includes(item.kind));
    const genres = await getShikiGenres(shown.map(item => item.id));
    return shown.map(item => ({
        id: item.id,
        russian: item.russian || '',
        name: item.name || '',
        year: item.aired_on ? item.aired_on.slice(0, 4) : '',
        kind: item.kind || '',
        score: item.score,
        poster: item.image && item.image.original ? `https://shikimori.io${item.image.original}` : '',
        genres: genres[String(item.id)] || []
    }));
}

/** Сбой библиотеки не должен мешать отметке серии */
async function noteLibraryRate(owner, rate, anime) {
    if (globalThis.libraryFromRate) await libraryFromRate(owner, rate, anime).catch(() => {});
}

async function updateShikiUserRate({ shikimoriId, episode, status, owner }) {
    const tokens = await getShikiTokens();
    if (!tokens.shiki_access_token || !tokens.shiki_user || !tokens.shiki_user.id) {
        return { success: false, reason: 'not_logged_in' };
    }

    const userId = tokens.shiki_user.id;
    if (owner != null && userId !== owner) return { success: false, reason: 'account_changed' };
    const targetId = parseInt(shikimoriId);
    if (!targetId) return { success: false, reason: 'invalid_id' };

    const getRes = await shikiFetch(`https://shikimori.io/api/v2/user_rates?user_id=${userId}&target_id=${targetId}&target_type=Anime`);
    if (!getRes.ok) {
        // Без записи из списка новая запись создалась бы поверх существующей
        return { success: false, status: getRes.status, retryable: isRetryableStatus(getRes.status), error: `HTTP ${getRes.status}` };
    }
    const rates = await getRes.json();
    const existingRate = Array.isArray(rates) && rates.length > 0 ? rates[0] : null;

    const epNumber = parseInt(episode) || 1;
    // Сайты называют числом серий то, что уже вышло. У онгоинга без объявленного числа серий (episodes: 0) конца нет
    const anime = await fetchShikimoriApi(`/api/animes/${targetId}`);
    const totalEp = parseInt(anime && anime.episodes) || 0;
    const isOngoing = anime && anime.status === 'ongoing';

    let targetStatus = status || 'watching';
    if (totalEp > 0 && epNumber >= totalEp) {
        targetStatus = 'completed';
    } else if (!isOngoing && existingRate && (existingRate.status === 'completed' || existingRate.status === 'rewatching' || (existingRate.rewatches && existingRate.rewatches > 0))) {
        targetStatus = 'rewatching';
    }

    // Пересмотр старой серии не должен откатывать прогресс назад
    const isNoop = existingRate
        && existingRate.status === targetStatus
        && targetStatus !== 'rewatching'
        && (parseInt(existingRate.episodes) || 0) >= epNumber;
    if (isNoop) {
        await noteLibraryRate(userId, existingRate, anime);
        await bumpTodayCounter(targetId, epNumber, userId);
        return { success: true, noop: true, rate: existingRate };
    }

    let payload = {
        user_rate: {
            user_id: userId,
            target_id: targetId,
            target_type: 'Anime',
            episodes: targetStatus === 'rewatching' ? epNumber : Math.max(epNumber, parseInt(existingRate?.episodes) || 0),
            status: targetStatus
        }
    };

    let saveRes;
    if (existingRate && existingRate.id) {
        saveRes = await shikiFetch(`https://shikimori.io/api/v2/user_rates/${existingRate.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        }, false, userId);
    } else {
        saveRes = await shikiFetch(`https://shikimori.io/api/v2/user_rates`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        }, false, userId);
    }

    if (saveRes.ok) {
        const savedData = await saveRes.json();
        await noteLibraryRate(userId, { ...savedData, target_id: targetId, status: savedData?.status || targetStatus }, anime);
        await bumpTodayCounter(targetId, epNumber, userId);
        return { success: true, rate: savedData };
    } else {
        const errText = await saveRes.text();
        console.error('[Anime+] Failed to update Shikimori user rate:', errText);
        await chrome.storage.local.set({
            shiki_last_sync_time: Date.now(),
            shiki_last_sync_status: 'error'
        });
        return { success: false, status: saveRes.status, retryable: isRetryableStatus(saveRes.status), error: errText };
    }
}

// ---------- Очередь отправки прогресса ----------
// Серия досмотрена, а сеть или Shikimori недоступны: запись ждёт следующей проверки, даже если вкладку закрыли

const SHIKI_SYNC_QUEUE_KEY = 'shiki_sync_queue';
const SHIKI_SYNC_KEEP_MS = 14 * 24 * 60 * 60 * 1000;
let shikiSyncFlushing = null;

// 401 тоже временный отказ: токен истёк, а обновить его сейчас нечем, или нужен новый вход. Серия ждёт в очереди
function isRetryableStatus(status) {
    return status === 401 || status === 429 || status >= 500;
}

function pruneSyncQueue(queue, now) {
    for (const [key, entry] of Object.entries(queue)) {
        if (!entry || !(entry.at > now - SHIKI_SYNC_KEEP_MS)) delete queue[key];
    }
}

async function queueShikiSync({ shikimoriId, episode, status, owner }) {
    owner ??= (await getShikiTokens()).shiki_user?.id;
    if (!owner) return;
    return updateStorageObject(SHIKI_SYNC_QUEUE_KEY, (queue) => {
        const now = Date.now();
        pruneSyncQueue(queue, now);
        const key = `${owner}:${shikimoriId}`;
        const known = queue[key];
        if (!known || episode >= known.episode) queue[key] = { owner, shikimoriId, episode, status, at: now };
        const own = Object.keys(queue).filter(k => queue[k].owner === owner);
        if (own.length > 200) {
            own.sort((a, b) => queue[a].at - queue[b].at);
            for (const old of own.slice(0, -200)) delete queue[old];
            if (globalThis.noteDiag) noteDiag('shiki_queue_full', '200');
        }
    });
}

function forgetShikiSync(owner, shikimoriId, episode) {
    return updateStorageObject(SHIKI_SYNC_QUEUE_KEY, (queue) => {
        const key = `${owner}:${shikimoriId}`;
        if (queue[key]?.episode <= episode) delete queue[key];
    });
}

async function syncShikiProgress({ shikimoriId, episode, status }) {
    const owner = (await accountWithProfile()).shiki_user?.id;
    if (!owner) return { success: false, reason: 'not_logged_in' };
    let res;
    try {
        res = await updateShikiUserRate({ owner, shikimoriId, episode, status });
    } catch (err) {
        res = { success: false, retryable: true, error: err.message };
    }
    if (res.retryable) {
        if (globalThis.noteDiag) noteDiag('shiki_sync_queued', res.status ? `HTTP ${res.status}` : res.error);
        await queueShikiSync({ owner, shikimoriId, episode, status });
        return { ...res, queued: true };
    }
    if (res.success) {
        await forgetShikiSync(owner, shikimoriId, episode);
        flushShikiSyncQueue().catch(() => {});
    }
    return res;
}

function flushShikiSyncQueue() {
    if (!shikiSyncFlushing) {
        shikiSyncFlushing = sendQueuedShikiSync().finally(() => { shikiSyncFlushing = null; });
    }
    return shikiSyncFlushing;
}

async function sendQueuedShikiSync() {
    const queue = await updateStorageObject(SHIKI_SYNC_QUEUE_KEY, current => { pruneSyncQueue(current, Date.now()); });
    const owner = (await getShikiTokens()).shiki_user?.id;
    if (!owner) return;
    // Вход отклонён: до нового входа отправлять нечем
    const { shiki_auth_error: broken } = await chrome.storage.local.get(['shiki_auth_error']);
    if (broken) return;
    // Старые записи без владельца истекут сами. Назначать их текущему аккаунту нельзя.
    const entries = Object.values(queue).filter(e => e.owner === owner).sort((a, b) => a.at - b.at);
    for (const entry of entries) {
        const res = await updateShikiUserRate(entry).catch(() => null);
        if (!res || res.retryable || res.reason === 'not_logged_in' || res.reason === 'account_changed') return;
        await forgetShikiSync(owner, entry.shikimoriId, entry.episode);
    }
}

let historyWrites = Promise.resolve();
function addToWatchHistory(item) {
    historyWrites = historyWrites.then(() => appendWatchHistory(item));
    return historyWrites;
}

async function appendWatchHistory(item) {
    if (!item || (!item.russian && !item.name)) return;
    try {
        const data = await chrome.storage.local.get(['ag_watch_history']);
        let history = Array.isArray(data.ag_watch_history) ? data.ag_watch_history : [];

        const title = item.russian || item.name;
        const samePage = (h) => !!item.url && h.url === item.url;
        history = history.filter(Boolean);
        // ID не определился сейчас, но на этой же странице уже был известен: не теряем его
        const id = item.id || history.find(h => h.id && samePage(h))?.id || null;
        // ID различает сезоны с одинаковым названием. Если его нет хотя бы у одной записи, тайтл узнаём по странице или названию
        history = history.filter(h => (id && h.id
            ? String(id) !== String(h.id)
            : !samePage(h) && (h.russian || h.name) !== title));

        history.unshift({
            id,
            russian: item.russian || item.name,
            name: item.name || '',
            poster: item.poster || '',
            url: item.url || '',
            timestamp: Date.now()
        });

        history = history.slice(0, 5);
        await chrome.storage.local.set({ ag_watch_history: history });
    } catch (e) {
        console.warn('[Anime+] Failed to update watch history:', e);
    }
}

// ---------- Общее место остановки ----------
// Серия одного тайтла на разных сайтах продолжается с одного места: оно хранится по ID Shikimori и номеру серии.
// Страницы сайтов пишут сюда через фон: параллельная запись из нескольких вкладок теряла бы данные друг друга.
// Место 0 значит «серия досмотрена»: другой сайт не вернёт зрителя на старую секунду

const SHARED_PROGRESS_KEY = 'ag_shared_progress';
const SHARED_PROGRESS_MAX = 400;
const SHARED_PROGRESS_TTL = 30 * 24 * 60 * 60 * 1000;
const SHARED_EPISODE = /^[\w.-]{1,12}$/;

function pruneSharedProgress() {
    return updateStorageObject(SHARED_PROGRESS_KEY, all => {
        const cutoff = Date.now() - SHARED_PROGRESS_TTL;
        for (const [key, item] of Object.entries(all)) {
            if (!(item?.ts > cutoff)) delete all[key];
        }
    });
}

async function getSharedProgress(id) {
    const animeId = parseInt(id, 10);
    if (!animeId) return { episodes: {} };
    const { [SHARED_PROGRESS_KEY]: all = {} } = await chrome.storage.local.get([SHARED_PROGRESS_KEY]);
    const prefix = `${animeId}#`;
    const now = Date.now();
    const episodes = {};
    for (const [key, item] of Object.entries(all)) {
        if (!key.startsWith(prefix) || !item || now - item.ts >= SHARED_PROGRESS_TTL) continue;
        episodes[key.slice(prefix.length)] = { position: Number(item.position) || 0, ts: item.ts };
    }
    return { episodes };
}

async function saveSharedProgress({ id, items }) {
    const animeId = parseInt(id, 10);
    const now = Date.now();
    const clean = (Array.isArray(items) ? items : []).slice(0, 50).map((item) => {
        const episode = String(item && item.episode != null ? item.episode : '');
        const position = Number(item && item.position);
        const ts = Number(item && item.ts);
        if (!SHARED_EPISODE.test(episode) || !(position >= 0) || !Number.isFinite(position)) return null;
        // Часы вкладки не должны уводить запись в будущее: иначе её не перекроет ни один сайт
        const duration = Math.round(Number(item.duration));
        return { episode, position: Math.round(position), ...(duration > 0 ? { duration } : {}), ts: ts > 0 && ts <= now ? ts : now };
    }).filter(Boolean);
    if (!animeId || clean.length === 0) return { success: false };
    await updateStorageObject(SHARED_PROGRESS_KEY, (all) => {
        for (const item of clean) {
            const key = `${animeId}#${item.episode}`;
            if (!all[key] || all[key].ts <= item.ts) all[key] = { position: item.position, ...(item.duration ? { duration: item.duration } : {}), ts: item.ts };
        }
    }, { maxEntries: SHARED_PROGRESS_MAX });
    return { success: true };
}

// ---------- Конец тайтла ----------
// Досмотрена последняя серия: оболочка плеера предлагает оценить тайтл и открыть продолжение

async function getTitleFinale({ id, episode }) {
    const animeId = parseInt(id, 10);
    const epNumber = parseInt(episode, 10);
    if (!animeId || !epNumber) return { finished: false };
    const anime = await fetchShikimoriApi(`/api/animes/${animeId}`);
    // У онгоинга без объявленного числа серий (episodes: 0) последней серии нет
    const total = parseInt(anime && anime.episodes, 10) || 0;
    if (total <= 0 || epNumber < total) return { finished: false };

    const related = await fetchShikimoriApi(`/api/animes/${animeId}/related`);
    const next = (Array.isArray(related) ? related : []).find(r => r && r.anime && r.relation === 'Sequel' && parseInt(r.anime.id, 10));
    const tokens = await getShikiTokens();
    return {
        finished: true,
        canRate: !!(tokens.shiki_access_token && tokens.shiki_user && tokens.shiki_user.id),
        sequel: next ? {
            id: parseInt(next.anime.id, 10),
            title: String(next.anime.russian || next.anime.name || ''),
            kind: String(next.anime.kind || '').toUpperCase(),
            year: (String(next.anime.aired_on || '').match(/^\d{4}/) || [''])[0]
        } : null
    };
}

// ---------- Подбор аниме (pick/pick.js) ----------
const PICK_SEEN_KEY = 'ag_pick_seen';
const PICK_SEEN_TTL_MS = 10 * 60 * 1000;
const PICK_RATES_PAGE = 1000;
const PICK_RATES_MAX_PAGES = 10;

/**
 * Что зритель уже видел по списку Shikimori (всё, кроме «Запланировано»), и что запланировал.
 * Без входа — { loggedIn: false }. Список запоминается на 10 минут: подбор открывают много раз подряд
 */
async function getPickSeen() {
    const tokens = await getShikiTokens();
    if (!tokens.shiki_access_token || !tokens.shiki_user || !tokens.shiki_user.id) return { loggedIn: false, seen: [], planned: [] };
    const userId = tokens.shiki_user.id;
    const { [PICK_SEEN_KEY]: saved } = await chrome.storage.session.get([PICK_SEEN_KEY]);
    if (saved && saved.userId === userId && Date.now() - saved.ts < PICK_SEEN_TTL_MS) return { loggedIn: true, seen: saved.seen, planned: saved.planned };

    const seen = [];
    const planned = [];
    for (let page = 1; page <= PICK_RATES_MAX_PAGES; page++) {
        const res = await shikiFetch(`${SHIKI_API_BASE}/api/v2/user_rates?user_id=${userId}&target_type=Anime&limit=${PICK_RATES_PAGE}&page=${page}`);
        if (!res.ok) return { loggedIn: true, seen, planned, partial: true };
        const rates = await res.json();
        if (!Array.isArray(rates)) break;
        rates.forEach(r => { if (r && r.target_id) (r.status === 'planned' ? planned : seen).push(r.target_id); });
        if (rates.length < PICK_RATES_PAGE) break;
    }
    await chrome.storage.session.set({ [PICK_SEEN_KEY]: { userId, ts: Date.now(), seen, planned } });
    return { loggedIn: true, seen, planned };
}

/** «Отложить» в подборе: тайтл в «Запланировано». Если тайтл в списке уже есть, его статус не трогаем */
async function addShikiPlanned({ id }) {
    const targetId = parseInt(id, 10);
    if (!(targetId > 0)) return { success: false, reason: 'invalid' };
    const tokens = await getShikiTokens();
    if (!tokens.shiki_access_token || !tokens.shiki_user || !tokens.shiki_user.id) return { success: false, reason: 'not_logged_in' };
    const userId = tokens.shiki_user.id;
    const getRes = await shikiFetch(`${SHIKI_API_BASE}/api/v2/user_rates?user_id=${userId}&target_id=${targetId}&target_type=Anime`);
    if (!getRes.ok) return { success: false, status: getRes.status };
    const rates = await getRes.json();
    const existing = Array.isArray(rates) && rates.length > 0 ? rates[0] : null;
    if (existing) return { success: true, already: existing.status };
    const saveRes = await shikiFetch(`${SHIKI_API_BASE}/api/v2/user_rates`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_rate: { user_id: userId, target_id: targetId, target_type: 'Anime', status: 'planned' } })
    });
    if (!saveRes.ok) return { success: false, status: saveRes.status };
    await chrome.storage.session.remove([PICK_SEEN_KEY]).catch(() => {});
    await noteLibraryRate(userId, { target_id: targetId, status: 'planned' }, await fetchShikimoriApi(`/api/animes/${targetId}`));
    return { success: true };
}

async function setShikiScore({ id, score }) {
    const targetId = parseInt(id, 10);
    const cleanScore = parseInt(score, 10);
    if (!targetId || !(cleanScore >= 1 && cleanScore <= 10)) return { success: false, reason: 'invalid' };
    const tokens = await getShikiTokens();
    if (!tokens.shiki_access_token || !tokens.shiki_user || !tokens.shiki_user.id) return { success: false, reason: 'not_logged_in' };
    const userId = tokens.shiki_user.id;

    const getRes = await shikiFetch(`${SHIKI_API_BASE}/api/v2/user_rates?user_id=${userId}&target_id=${targetId}&target_type=Anime`);
    // Без записи из списка новая запись создалась бы поверх существующей
    if (!getRes.ok) return { success: false, status: getRes.status };
    const rates = await getRes.json();
    const existing = Array.isArray(rates) && rates.length > 0 ? rates[0] : null;

    const saveRes = existing && existing.id
        ? await shikiFetch(`${SHIKI_API_BASE}/api/v2/user_rates/${existing.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ user_rate: { score: cleanScore } })
        })
        : await shikiFetch(`${SHIKI_API_BASE}/api/v2/user_rates`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ user_rate: { user_id: userId, target_id: targetId, target_type: 'Anime', status: 'completed', score: cleanScore } })
        });
    if (saveRes.ok) await noteLibraryRate(userId, { target_id: targetId, status: existing?.status || 'completed', score: cleanScore }, await fetchShikimoriApi(`/api/animes/${targetId}`));
    return saveRes.ok ? { success: true, score: cleanScore } : { success: false, status: saveRes.status };
}

// Повтор неотправленного прогресса.
// chrome.alarms.create с тем же именем отменяет существующий alarm и запускает отсчёт заново,
// а service worker просыпается на каждое сообщение: создаём, только если его нет
const SHIKI_RETRY_ALARM = 'shiki_sync_retry';
const SHIKI_RETRY_MINUTES = 30;

async function ensureRetryAlarm() {
    const existing = await chrome.alarms.get(SHIKI_RETRY_ALARM);
    if (!existing) await chrome.alarms.create(SHIKI_RETRY_ALARM, { periodInMinutes: SHIKI_RETRY_MINUTES });
}

// Уведомления о сериях убраны в 11.1: от них не должно остаться ни будильника, ни данных
const OLD_NOTIFICATION_KEYS = ['shiki_aired_seen', 'notified_episodes', 'notified_episodes_history', 'active_notifications_map'];

async function removeNotificationLeftovers() {
    await chrome.alarms.clear('check_new_episodes_alarm');
    await chrome.storage.local.remove([...OLD_NOTIFICATION_KEYS, 'shiki_list_cache_watching', 'shiki_list_cache_rewatching',
        'shiki_today_date', 'shiki_today_episodes', 'shiki_today_count']);
    const { ag_settings: settings } = await chrome.storage.local.get(['ag_settings']);
    if (settings && 'notif_enabled' in settings) {
        delete settings.notif_enabled;
        await chrome.storage.local.set({ ag_settings: settings });
    }
}

try {
    chrome.storage.onChanged?.addListener((changes, area) => {
        if (area === 'local' && changes.shiki_user?.newValue?.id) flushShikiSyncQueue().catch(() => {});
    });
    chrome.alarms.onAlarm.addListener((alarm) => {
        if (alarm.name === SHIKI_RETRY_ALARM) {
            flushShikiSyncQueue().catch(() => {});
            pruneSharedProgress().catch(() => {});
        }
    });
    chrome.runtime.onInstalled.addListener(() => {
        removeNotificationLeftovers().catch(() => {});
        pruneSharedProgress().catch(() => {});
        ensureRetryAlarm();
    });
    chrome.runtime.onStartup.addListener(() => {
        pruneSharedProgress().catch(() => {});
        ensureRetryAlarm();
        flushShikiSyncQueue().catch(() => {});
    });
    ensureRetryAlarm();
} catch (e) {}
