// Список «Смотрю», очередь отправки прогресса и ограничение запросов к Shikimori (modules/bg-shiki.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadInContext } = require('./helpers');

const DAY = 864e5;
const json = (data, status = 200) => new Response(JSON.stringify(data), { status });

function loadBg({ store = {}, route = () => json({}) } = {}) {
    const local = { shiki_access_token: 't', shiki_token_expires_at: 9999999999, shiki_user: { id: 1 }, ...store };
    const area = (data) => ({
        get: async (keys) => structuredClone(Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(k => k in data).map(k => [k, data[k]]))),
        set: async (obj) => { Object.assign(data, obj); },
        remove: async (keys) => { (Array.isArray(keys) ? keys : [keys]).forEach(k => delete data[k]); }
    });
    const log = { requests: [], requestTimes: [], alarmsCleared: [] };
    const fetchMock = async (url, options = {}) => {
        log.requests.push({ url: String(url), method: options.method || 'GET', body: options.body });
        log.requestTimes.push(Date.now());
        return route(String(url), options);
    };
    const noop = { addListener() {} };
    const ctx = loadInContext(['modules/bg-cache.js', 'modules/bg-shiki.js'], {
        URLSearchParams, AbortController, Response, fetch: fetchMock,
        SHIKI_CREDENTIALS: { client_id: 'client', worker_url: 'https://worker.test' },
        chrome: {
            storage: { local: area(local), session: area({}), onChanged: noop },
            alarms: { create() {}, get: async () => null, clear: async (name) => log.alarmsCleared.push(name), onAlarm: noop },
            runtime: { getManifest: () => ({ version: '0' }), getURL: p => `chrome-extension://x/${p}`, onInstalled: noop, onStartup: noop }
        }
    });
    return { ctx, local, log };
}

test('список длиннее 50 тайтлов приходит целиком, данные запрашиваются частями', async () => {
    const rates = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, target_id: i + 1000, episodes: 1 }));
    const route = (url) => {
        if (url.includes('/api/v2/user_rates')) {
            assert.match(url, /limit=300/);
            return json(rates);
        }
        if (url.includes('/api/animes?ids')) {
            const ids = new URL(url).searchParams.get('ids').split(',').map(Number);
            assert.ok(ids.length <= 50);
            return json(ids.map(id => ({ id, name: `T${id}`, russian: `Т${id}`, image: { original: 'https://x/p.jpg' } })));
        }
        return json({});
    };
    const t = loadBg({ route });
    const res = await t.ctx.getShikiWatchingList('watching');
    assert.equal(res.items.length, 120);
    assert.equal(res.items[119].name, 'T1119');
});

// ---------- Очередь отправки прогресса ----------

function rateServer({ down = () => false } = {}) {
    const saved = [];
    return {
        saved,
        route: (url, options = {}) => {
            if (down()) throw new TypeError('Failed to fetch');
            if (/\/api\/animes\/\d+/.test(url)) return json({ status: 'ongoing', episodes: 0 });
            if (url.includes('user_rates') && (options.method || 'GET') === 'GET') return json([]);
            if (url.includes('user_rates')) {
                const body = JSON.parse(options.body).user_rate;
                saved.push({ id: body.target_id, episodes: body.episodes });
                return json({ id: 1, ...body }, 201);
            }
            return json({});
        }
    };
}

test('нет сети: серия сохраняется и уходит при следующей проверке', async () => {
    let offline = true;
    const server = rateServer({ down: () => offline });
    const t = loadBg({ route: server.route });
    const res = await t.ctx.syncShikiProgress({ shikimoriId: 21, episode: 5, status: 'watching' });
    assert.equal(res.success, false);
    assert.equal(res.queued, true);
    assert.ok(t.local.shiki_sync_queue['1:21']);

    offline = false;
    await t.ctx.flushShikiSyncQueue();
    assert.deepEqual(server.saved.map(s => ({ id: s.id, episodes: s.episodes })), [{ id: 21, episodes: 5 }]);
    assert.deepEqual(Object.keys(t.local.shiki_sync_queue), []);
});

test('в очереди по тайтлу остаётся самая дальняя серия', async () => {
    const server = rateServer({ down: () => true });
    const t = loadBg({ route: server.route });
    await t.ctx.syncShikiProgress({ shikimoriId: 21, episode: 5, status: 'watching' });
    await t.ctx.syncShikiProgress({ shikimoriId: 21, episode: 3, status: 'watching' });
    assert.equal(t.local.shiki_sync_queue['1:21'].episode, 5);
});

test('сервер всё ещё лежит: запись остаётся в очереди', async () => {
    const server = rateServer({ down: () => true });
    const t = loadBg({ route: server.route });
    await t.ctx.syncShikiProgress({ shikimoriId: 21, episode: 5, status: 'watching' });
    await t.ctx.flushShikiSyncQueue();
    assert.equal(t.local.shiki_sync_queue['1:21'].episode, 5);
});

test('старая запись очереди удаляется без отправки', async () => {
    const server = rateServer();
    const t = loadBg({ route: server.route, store: { shiki_sync_queue: { 21: { shikimoriId: 21, episode: 5, status: 'watching', at: Date.now() - 15 * DAY } } } });
    await t.ctx.flushShikiSyncQueue();
    assert.equal(server.saved.length, 0);
    assert.deepEqual(Object.keys(t.local.shiki_sync_queue), []);
});

test('Shikimori отказал навсегда (не вошли в аккаунт): в очередь не попадает', async () => {
    const t = loadBg({ route: rateServer().route, store: { shiki_access_token: undefined, shiki_user: undefined } });
    const res = await t.ctx.syncShikiProgress({ shikimoriId: 21, episode: 5, status: 'watching' });
    assert.equal(res.reason, 'not_logged_in');
    assert.equal(t.local.shiki_sync_queue, undefined);
});

// ---------- Токен истёк, а обновить его сейчас нельзя ----------

/** Токен 'old' истёк. Shikimori принимает только 'fresh', а выдаёт его сервер входа: auth() решает, что он ответит */
function expiredSession({ auth }) {
    const server = rateServer();
    const calls = { auth: 0 };
    const t = loadBg({
        store: { shiki_access_token: 'old', shiki_refresh_token: 'r1', shiki_token_expires_at: 1 },
        route: (url, options = {}) => {
            if (url.startsWith('https://worker.test')) {
                calls.auth++;
                return auth();
            }
            if (url.includes('user_rates') && options.headers?.Authorization !== 'Bearer fresh') return json({ error: 'invalid_token' }, 401);
            return server.route(url, options);
        }
    });
    return { ...t, server, calls };
}

const newTokens = () => json({ access_token: 'fresh', refresh_token: 'r2', expires_in: 86400 });

for (const [name, failure] of [
    ['не отвечает', () => { throw new TypeError('Failed to fetch'); }],
    ['не дозвался Shikimori', () => json({ error: 'shikimori_unreachable' }, 502)]
]) {
    test(`токен истёк, сервер входа ${name}: серия ждёт в очереди, вход не считается сломанным`, async () => {
        let down = true;
        const t = expiredSession({ auth: () => (down ? failure() : newTokens()) });
        const res = await t.ctx.syncShikiProgress({ shikimoriId: 21, episode: 5, status: 'watching' });
        assert.equal(res.queued, true);
        assert.equal(t.local.shiki_sync_queue['1:21'].episode, 5);
        assert.notEqual(t.local.shiki_auth_error, true, 'повторный вход тут не поможет: просить о нём незачем');

        down = false;
        await t.ctx.flushShikiSyncQueue();
        assert.deepEqual(t.server.saved, [{ id: 21, episodes: 5 }]);
        assert.deepEqual(Object.keys(t.local.shiki_sync_queue), []);
    });
}

test('Shikimori отклонил обновление токена: серия уходит после нового входа, а до него сервер не дёргают', async () => {
    const t = expiredSession({ auth: () => json({ error: 'invalid_grant' }, 400) });
    const res = await t.ctx.syncShikiProgress({ shikimoriId: 21, episode: 5, status: 'watching' });
    assert.equal(res.queued, true);
    assert.equal(t.local.shiki_auth_error, true);

    const before = t.calls.auth;
    await t.ctx.flushShikiSyncQueue();
    assert.equal(t.calls.auth, before);

    await t.ctx.saveShikiAuth({ shiki_access_token: 'fresh', shiki_refresh_token: 'r2', shiki_token_expires_at: 9999999999, shiki_auth_error: false });
    await t.ctx.flushShikiSyncQueue();
    assert.deepEqual(t.server.saved, [{ id: 21, episodes: 5 }]);
});

test('Shikimori не принимает и только что выданный токен: расширение просит войти заново', async () => {
    const t = expiredSession({ auth: () => json({ access_token: 'bad', refresh_token: 'r2', expires_in: 86400 }) });
    await t.ctx.syncShikiProgress({ shikimoriId: 21, episode: 5, status: 'watching' });
    assert.equal(t.local.shiki_auth_error, true);
});

test('список Shikimori не прочитан: новая запись не создаётся поверх существующей', async () => {
    const posts = [];
    const route = (url, options = {}) => {
        if (url.includes('user_rates') && (options.method || 'GET') === 'GET') return json({}, 500);
        if (url.includes('user_rates')) posts.push(url);
        return json({ status: 'ongoing', episodes: 0 });
    };
    const t = loadBg({ route });
    const res = await t.ctx.syncShikiProgress({ shikimoriId: 21, episode: 5, status: 'watching' });
    assert.equal(posts.length, 0);
    assert.equal(res.queued, true);
});

test('успешная отправка заодно отправляет накопленное', async () => {
    const server = rateServer();
    const t = loadBg({ route: server.route, store: { shiki_sync_queue: { '1:30': { owner: 1, shikimoriId: 30, episode: 2, status: 'watching', at: Date.now() } } } });
    await t.ctx.syncShikiProgress({ shikimoriId: 21, episode: 5, status: 'watching' });
    await t.ctx.flushShikiSyncQueue();
    assert.deepEqual(server.saved.map(s => s.id).sort(), [21, 30]);
    assert.deepEqual(Object.keys(t.local.shiki_sync_queue), []);
});

// ---------- Ограничение запросов ----------

test('запросы к Shikimori идут с промежутком не меньше 200 мс', async () => {
    const t = loadBg({ route: () => json([]) });
    await Promise.all([1, 2, 3, 4].map(i => t.ctx.fetchShikimoriApi(`/api/animes/${i}`)));
    const gaps = t.log.requestTimes.slice(1).map((time, i) => time - t.log.requestTimes[i]);
    assert.equal(gaps.length, 3);
    for (const gap of gaps) assert.ok(gap >= 195, `промежуток ${gap} мс`);
});

test('ответ 429 повторяется на том же адресе, а не на зеркале', async () => {
    let calls = 0;
    const route = () => {
        calls++;
        return calls === 1 ? json({}, 429) : json({ ok: true });
    };
    const t = loadBg({ route });
    const res = await t.ctx.fetchShikimoriApi('/api/animes/1');
    assert.equal(res.ok, true);
    assert.ok(t.log.requests.every(r => r.url.startsWith('https://shikimori.io/')));
});

// ---------- Следы уведомлений ----------

test('после обновления от уведомлений не остаётся ни будильника, ни данных', async () => {
    const t = loadBg({ store: {
        shiki_aired_seen: { 1: 2 },
        notified_episodes: ['ep_1_2'],
        notified_episodes_history: [{}],
        active_notifications_map: { a: {} },
        ag_settings: { notif_enabled: false, autoNext: false }
    } });
    await t.ctx.removeNotificationLeftovers();
    assert.deepEqual(t.log.alarmsCleared, ['check_new_episodes_alarm']);
    for (const key of ['shiki_aired_seen', 'notified_episodes', 'notified_episodes_history', 'active_notifications_map']) assert.equal(key in t.local, false, key);
    assert.deepEqual(JSON.parse(JSON.stringify(t.local.ag_settings)), { autoNext: false }, 'остальные настройки целы');
});

test('очередь переживает выход и ждёт своего пользователя, старые записи без владельца не уходят', async () => {
    const server = rateServer();
    const t = loadBg({ route: server.route, store: { shiki_sync_queue: { 9: { shikimoriId: 9, episode: 3, at: Date.now() } } } });
    await t.ctx.queueShikiSync({ shikimoriId: 21, episode: 5 });
    await t.ctx.logoutShiki();
    await t.ctx.flushShikiSyncQueue();
    assert.ok(t.local.shiki_sync_queue['1:21']);
    await t.ctx.saveShikiAuth({ shiki_user: { id: 2 }, shiki_access_token: 'two' });
    await t.ctx.queueShikiSync({ shikimoriId: 21, episode: 2 });
    await t.ctx.flushShikiSyncQueue();
    assert.deepEqual(server.saved, [{ id: 21, episodes: 2 }]);
    assert.ok(t.local.shiki_sync_queue['1:21']);
    const restart = loadBg({ route: server.route, store: { shiki_sync_queue: structuredClone(t.local.shiki_sync_queue) } });
    await restart.ctx.flushShikiSyncQueue();
    await restart.ctx.flushShikiSyncQueue();
    assert.deepEqual(server.saved, [{ id: 21, episodes: 2 }, { id: 21, episodes: 5 }]);
    assert.deepEqual(Object.keys(restart.local.shiki_sync_queue), ['9']);
});

test('смена аккаунта во время запроса не переносит отметку', async () => {
    const server = rateServer();
    const t = loadBg({ route: (url, options) => {
        if (url.includes('user_rates') && !options.method) t.local.shiki_user = { id: 2 };
        return server.route(url, options);
    } });
    await t.ctx.syncShikiProgress({ shikimoriId: 8, episode: 4 });
    assert.equal(server.saved.length, 0);
    assert.ok(t.local.shiki_sync_queue['1:8']);
});

test('лимит очереди вытесняет самую старую запись, а не наименьший номер', async () => {
    const t = loadBg();
    for (const id of [999, ...Array.from({ length: 200 }, (_, i) => i + 1)]) {
        await t.ctx.queueShikiSync({ shikimoriId: id, episode: 1 });
    }
    assert.equal(Object.keys(t.local.shiki_sync_queue).length, 200);
    assert.ok(t.local.shiki_sync_queue['1:1']);
    assert.equal(t.local.shiki_sync_queue['1:999'], undefined);
});

test('параллельные отметки и история сохраняются, дневной счётчик принадлежит аккаунту', async () => {
    const t = loadBg();
    await Promise.all([21, 22, 21].map(id => t.ctx.bumpTodayCounter(id, 1)));
    assert.equal((await t.ctx.getShikiStatus()).todayCount, 2);
    t.local.shiki_user = { id: 2 };
    assert.equal((await t.ctx.getShikiStatus()).todayCount, 0);
    t.local.shiki_user = { id: 1 };
    assert.equal((await t.ctx.resetTodayCount()).success, true);
    assert.equal((await t.ctx.getShikiStatus()).todayCount, 0);
    await Promise.all([1, 2].map(id => t.ctx.addToWatchHistory({ id, name: String(id) })));
    assert.equal(t.local.ag_watch_history.length, 2);
});

test('импорт запрашивает выбранный статус и не смешивает кэши', async () => {
    const requests = [];
    const t = loadBg({route:url => {
        requests.push(new URL(url).searchParams.get('status'));
        return json([]);
    }});
    for (const status of ['watching','rewatching','completed','planned','on_hold','dropped','unknown']) {
        const result = await t.ctx.getShikiWatchingList(status);
        assert.equal(result.success,true);
        const expected = status === 'unknown' ? 'watching' : status;
        assert.equal(requests.at(-1),expected);
        assert.ok(Array.isArray(t.local['shiki_list_cache_1_' + expected]));
    }
});

test('301 тайтл, пересечение страниц и сбой второй страницы', async () => {
    let fail = false;
    const t = loadBg({ route: url => {
        const page = new URL(url).searchParams.get('page');
        if (page === '2') return fail ? json({}, 500) : json([{ target_id: 300 }, { target_id: 301 }]);
        return json(Array.from({ length: 300 }, (_, i) => ({ target_id: i + 1 })));
    } });
    assert.equal(Object.keys(await t.ctx.getShikiWatchingProgress()).length, 301);
    fail = true;
    t.local.shiki_list_cache_watching = [{ name: 'legacy' }];
    t.local.shiki_list_cache_1_watching = [{ name: 'own' }];
    assert.equal((await t.ctx.getShikiWatchingList()).items[0].name, 'own');
    t.local.shiki_user = { id: 2 };
    assert.equal((await t.ctx.getShikiWatchingList()).success, false);
});

test('фоновая очистка удаляет просроченные места, ошибку записи можно перехватить и повторить', async () => {
    const t = loadBg({ store: { ag_shared_progress: { old: { ts: 1 }, recent: { ts: Date.now() } } } });
    await t.ctx.pruneSharedProgress();
    assert.deepEqual(Object.keys(t.local.ag_shared_progress), ['recent']);
    await assert.rejects(t.ctx.updateStorageObject('retry', () => { throw Error('write'); }), /write/);
    await t.ctx.updateStorageObject('retry', o => { o.ok = true; });
    assert.ok(t.local.retry.ok);
});

test('запоздалый ответ профиля не заменяет новый аккаунт', async () => {
    const t = loadBg({ store: { shiki_user: null }, route: async () => {
        await t.ctx.saveShikiAuth({ shiki_access_token: 'two', shiki_user: { id: 2 } });
        return json({ id: 1 });
    } });
    assert.equal((await t.ctx.getShikiStatus()).user.id, 2);
    assert.equal(t.local.shiki_user.id, 2);
});

test('Home search and paged import use dedicated requests',async ()=>{
    const {ctx,log}=loadBg({route:url=>url.includes('user_rates')?json([{target_id:35073}]):json([{id:35073,name:'Overlord II',russian:'Повелитель II',aired_on:'2018-01-01'}])});
    const found=await ctx.homeSearch({query:'Повелитель'});
    assert.equal(found.items[0].ru,'Повелитель II');
    assert.equal(new URL(log.requests[0].url).searchParams.get('search'),'Повелитель');
    const page=await ctx.shikiImportPage({owner:1,status:'completed',importPage:2});
    assert.match(log.requests[1].url,/status=completed&limit=300&page=2/);
    assert.equal(page.items[0].animeId,35073);
    const titles=await ctx.shikiImportTitles({owner:1,ids:[35073]});
    assert.equal(titles.items[0].name,'Overlord II');
    await assert.rejects(ctx.shikiImportPage({owner:2,status:'completed',importPage:1}),/account changed/);
});

test('Import: inline anime, numeric string IDs and HTTP error reporting',async ()=>{
    const {ctx,log}=loadBg({store:{shiki_user:{id:'5'}},route:url=>url.includes('page=1')?
        json([{status:'completed',anime:{id:'29803',russian:'Повелитель'}}]):json({},403)});
    const args={owner:'5',status:'completed',withTitles:true,importPage:1};
    const res=await ctx.shikiImportPage(args);
    assert.match(log.requests[0].url,/users\/5\/anime_rates\?status=completed&limit=50&page=1/);
    assert.equal(res.items[0].animeId,29803);
    assert.equal(res.items[0].russian,'Повелитель');
    assert.equal((await ctx.shikiImportPage({...args,importPage:2})).http,403);
});

test('Import: запасной запрос отдаёт весь список сразу и страниц не знает',async ()=>{
    // Ответ shikimori.io 22.12.2026: 475 записей и на первой странице, и на второй, хотя limit=300
    const {ctx}=loadBg({route:()=>json(Array.from({length:475},(_,i)=>({target_id:i+1,status:'completed'})))});
    const page=await ctx.shikiImportPage({owner:1,status:'completed',importPage:1});
    assert.equal(page.items.length,475);
    assert.equal(page.more,false);
});

test('Formats: only requested IDs and kinds returned, large batches rejected',async ()=>{
    const {ctx,log}=loadBg({route:()=>json([{id:11,kind:'movie',name:'Title'},{id:22,kind:'special'}])});
    const result=await ctx.libraryFormats({ids:[11]});
    assert.deepEqual(structuredClone(result.items),[{id:11,kind:'movie'}]);
    assert.equal((await ctx.libraryFormats({ids:Array(51).fill(11)})).success,false);
    assert.equal(log.requests.length,1);
});
