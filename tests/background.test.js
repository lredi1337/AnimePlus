// Фоновый маршрутизатор: настоящий background.js со всеми importScripts, снаружи только API браузера и сеть
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { ROOT, read } = require('./helpers');

const CODE = 'abcdefghij0123456789ABCDEF';
const EXT_ID = 'test-extension';
const EXT_PAGE = { id: EXT_ID, url: `chrome-extension://${EXT_ID}/popup/popup.html` };
const fromTab = (tabId = 5, windowId = 9, url = 'https://animego.me/anime/x') => ({ id: EXT_ID, url, tab: { id: tabId, windowId } });

function loadBackground({ routes = {}, store = {}, failStorage = false } = {}) {
    const local = { ...store };
    const session = {};
    const area = (data) => ({
        get: async (keys) => {
            if (failStorage) throw new Error('storage down');
            const list = keys == null ? Object.keys(data) : (Array.isArray(keys) ? keys : [keys]);
            return Object.fromEntries(list.filter(k => k in data).map(k => [k, data[k]]));
        },
        set: async (obj) => { Object.assign(data, obj); },
        remove: async (keys) => { (Array.isArray(keys) ? keys : [keys]).forEach(k => delete data[k]); }
    });
    const seen = { fetched: [], created: [], removed: [], windows: [], options: 0 };
    const listeners = {};
    const event = (name) => ({ addListener: (fn) => {
        if (['startup','installed','storage'].includes(name)) (listeners[name] ||= []).push(fn);
        else listeners[name] = fn;
    } });
    const fetchMock = async (url, options = {}) => {
        seen.fetched.push({ url: String(url), options });
        for (const [pattern, reply] of Object.entries(routes)) {
            if (String(url).includes(pattern)) {
                const r = typeof reply === 'function' ? reply(String(url), options) : reply;
                return new Response(typeof r === 'string' ? r : JSON.stringify(r), { status: 200 });
            }
        }
        return new Response('{}', { status: 404 });
    };
    const context = vm.createContext({
        console: { log() {}, warn() {}, error() {} },
        URL, URLSearchParams, AbortController, AbortSignal, Response, setTimeout, clearTimeout, fetch: fetchMock,
        chrome: {
            scripting: {getRegisteredContentScripts: async () => []},
            storage: { local: area(local), session: area(session), onChanged: event('storage') },
            alarms: { create: async () => {}, get: async () => null, onAlarm: {addListener(fn) {
                (listeners.alarms ||= []).push(fn);
            }} },
            tabs: {
                create: async ({ url }) => { seen.created.push(url); return { id: 77 }; },
                remove: async (id) => { seen.removed.push(id); },
                query: async () => [],
                onUpdated: event('tabUpdated')
            },
            windows: {
                get: async () => ({ state: 'normal' }),
                update: async (id, patch) => { seen.windows.push({ id, ...patch }); },
                getLastFocused: async () => ({ id: 1 })
            },
            runtime: {
                id: EXT_ID,
                getManifest: () => JSON.parse(read('manifest.json')),
                getURL: (p) => `chrome-extension://${EXT_ID}/${p}`,
                openOptionsPage: () => { seen.options++; },
                onMessage: event('message'),
                onInstalled: event('installed'),
                onStartup: event('startup')
            }
        }
    });
    context.globalThis = context;
    context.self = context;
    context.importScripts = (...files) => {
        for (const file of files) vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), context, { filename: file });
    };
    vm.runInContext(read('background.js'), context, { filename: 'background.js' });

    const send = (message, sender = fromTab()) => new Promise((resolve) => {
        let kept = null;
        kept = listeners.message(message, sender, (response) => setTimeout(() => resolve({ kept, response }), 0));
        if (kept !== true) setTimeout(() => resolve({ kept, response: undefined }), 5);
    });
    return { context, send, seen, local, session, listeners };
}

const plain = (value) => JSON.parse(JSON.stringify(value));

test('чужой отправитель и неизвестное действие не держат канал открытым', async () => {
    const { send } = loadBackground();
    assert.equal((await send({ action: 'shiki_logout' }, { id: 'other' })).kept, false);
    assert.equal((await send({ action: 'no_such_action' })).kept, false);
    assert.equal((await send({ action: 'constructor' })).kept, false);
    assert.equal((await send({})).kept, false);
});

test('каждое действие, которое шлёт расширение, кто-то обрабатывает', async () => {
    const files = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
            const rel = path.posix.join(dir, entry.name);
            if (entry.isDirectory()) walk(rel);
            else if (entry.name.endsWith('.js')) files.push(rel);
        }
    };
    ['modules', 'providers', 'features', 'popup', 'options'].forEach(walk);
    fs.readdirSync(ROOT).filter(f => /^content-.*\.js$/.test(f)).forEach(f => files.push(f));

    const actions = new Set();
    for (const file of files) {
        for (const m of read(file).matchAll(/sendMessage\(\s*\{\s*action:\s*['"]([a-z_]+)['"]/g)) actions.add(m[1]);
        for (const m of read(file).matchAll(/agSendMessage\(\s*\{\s*action:\s*['"]([a-z_]+)['"]/g)) actions.add(m[1]);
    }
    assert.ok(actions.size > 15);
    const handled = read('background.js');
    for (const action of actions) assert.ok(handled.includes(action), `нет обработчика ${action}`);
});

test('fetch_shikimori не становится открытым прокси', async () => {
    const { send, seen } = loadBackground({ routes: { 'shikimori.io/api': { ok: 1 } } });
    const blocked = (await send({ action: 'fetch_shikimori', url: 'https://evil.example/x' })).response;
    assert.equal(blocked.status, 403);
    assert.equal(seen.fetched.length, 0);
    const allowed = (await send({ action: 'fetch_shikimori', url: 'https://shikimori.one/api/x' })).response;
    assert.equal(allowed.status, 200);
    assert.equal(seen.fetched[0].url, 'https://shikimori.io/api/x');
    assert.equal((await send({ action: 'fetch_shikimori' })).response.status, 400);
});

test('неделя расписания: серии со сведениями о тайтлах, вышедшая серия остаётся после переключения календаря', async () => {
    const now = Date.now();
    const d = new Date(now);
    const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)).getTime();
    // Середина сегодняшнего дня: серия точно на этой неделе, в какой бы день ни шёл тест
    const today = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12).getTime();
    const entry = (id, ep, at, extra = {}) => ({ next_episode: ep, next_episode_at: new Date(at).toISOString(), anime: { id, name: `Name ${id}`, russian: `Рус ${id}`, kind: 'tv', score: '7.5', episodes: 12, aired_on: '2026-10-01', image: { preview: `/p/${id}.jpg` }, ...extra } });
    let calendar = [entry(1, 6, today), entry(2, 3, today + 30 * 864e5)];
    const gql = { data: { animes: [
        { id: '1', japanese: '薬屋のひとりごと', rating: 'pg_13', score: 8.6, episodes: 12, episodesAired: 5, duration: 23, airedOn: { date: '2026-10-03' }, poster: { mainUrl: 'https://shikimori.io/m/1.webp' }, genres: [{ russian: 'Драма' }] },
        { id: '2', japanese: '武动乾坤 第七季', rating: 'pg_13', score: 0, episodes: 24, episodesAired: 0, duration: 0, airedOn: { date: '2026-11-29' }, poster: null, genres: [] }
    ] } };
    const { send, seen, local } = loadBackground({ routes: { '/api/calendar': () => calendar, '/api/graphql': gql } });
    const first = plain((await send({ action: 'get_week_schedule' })).response);
    assert.equal(first.loaded, true);
    assert.equal(first.weekStart, monday);
    assert.equal(first.watching, null, 'без входа в Shikimori списка нет');
    assert.deepEqual(first.entries.map(e => [e.id, e.ep]), [[1, 6]], 'серия через месяц в эту неделю не попадает');
    const one = first.entries[0];
    assert.equal(one.poster, 'https://shikimori.io/m/1.webp');
    assert.deepEqual(one.genres, ['Драма']);
    assert.equal(one.duration, 23);
    assert.equal(one.kind, 'TV');
    assert.equal(one.cn, false);
    assert.equal(local.ag_schedule_details[2].cn, true, 'китайское узнаётся по оригинальному названию');

    // Серия вышла: календарь отдаёт уже следующую, через неделю
    calendar = [entry(1, 7, today + 7 * 864e5)];
    const graphqlCalls = seen.fetched.filter(f => f.url.includes('/api/graphql') && !f.options.body.includes('releasedOn')).length;
    const { getWeekSchedule } = loadBackground({ routes: { '/api/calendar': () => calendar, '/api/graphql': gql }, store: local }).context;
    const second = plain(await getWeekSchedule());
    assert.deepEqual(second.entries.map(e => [e.id, e.ep]), [[1, 6]], '6-я серия осталась в своём дне');
    assert.equal(graphqlCalls, 1, 'сведения о тайтлах запрашиваются одним запросом на всю неделю');
});

test('неделя расписания: вышедшие целиком в этом сезоне остаются, хотя в календаре их уже нет', async () => {
    const d = new Date();
    const iso = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    // Премьера тоже сегодня: начавшийся раньше тайтл в первые две недели сезона законно относится к прошлому
    const todayDate = iso(d);
    const lastSeason = iso(new Date(d.getFullYear(), d.getMonth() - d.getMonth() % 3, -20));
    const anime = (id, extra = {}) => ({ id: String(id), name: `Name ${id}`, russian: `Рус ${id}`, kind: 'tv', status: 'released', episodes: 12, episodesAired: 12, duration: 24, rating: 'pg_13', score: 7, airedOn: { date: todayDate }, releasedOn: { date: todayDate }, poster: { mainUrl: `https://shikimori.io/m/${id}.webp` }, genres: [], japanese: 'かな', ...extra });
    let network = true;
    const gql = (url, options) => {
        const { query } = JSON.parse(options.body);
        if (!network) return { errors: ['нет сети'] };
        if (query.includes('season:')) return { data: { animes: [anime(1), anime(2, { releasedOn: { date: lastSeason } }), anime(3, { episodes: 1, episodesAired: 1 })] } };
        // Долгий сериал начался много сезонов назад: в сезонной выборке его нет, но расписание его помнит
        return { data: { animes: [anime(9, { episodes: 100, episodesAired: 100 })] } };
    };
    const store = { ag_schedule_seen: { 9: [{ ep: 100, at: Date.now() - 1000 }] } };
    const first = loadBackground({ routes: { '/api/calendar': () => [], '/api/graphql': gql }, store });
    const week = plain((await first.send({ action: 'get_week_schedule' })).response);
    assert.deepEqual(week.entries.map(e => e.id).sort(), [1, 9]);
    const one = week.entries.find(e => e.id === 1);
    assert.deepEqual([one.ep, one.done, one.day, one.russian, one.kind, one.poster], [12, true, (d.getDay() + 6) % 7, 'Рус 1', 'TV', 'https://shikimori.io/m/1.webp']);
    const queries = () => first.seen.fetched.filter(f => f.url.includes('/api/graphql') && f.options.body.includes('releasedOn')).length;
    const asked = queries();

    // Повторное открытие не ходит в сеть заново
    await first.send({ action: 'get_week_schedule' });
    assert.equal(queries(), asked);

    // Кэш устарел, а Shikimori не отвечает: показываем то, что уже знаем
    first.local.ag_schedule_finished.at = 0;
    network = false;
    const again = plain((await first.send({ action: 'get_week_schedule' })).response);
    assert.ok(again.entries.some(e => e.id === 1));
});

test('неделя расписания: сеть не ответила — серии из памяти, без памяти честное «не загружено»', async () => {
    const empty = plain((await loadBackground().send({ action: 'get_week_schedule' })).response);
    assert.deepEqual(empty.entries, []);
    assert.equal(empty.loaded, false);
    const today = new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate(), 12).getTime();
    const store = {
        ag_schedule_seen: { 7: [{ ep: 4, at: today }] },
        ag_schedule_details: { 7: { id: 7, russian: 'Из памяти', name: 'Kept', kind: 'TV', score: 7, genres: [], ts: 1 } }
    };
    const kept = plain((await loadBackground({ store }).send({ action: 'get_week_schedule' })).response);
    assert.equal(kept.loaded, false);
    assert.deepEqual(kept.entries.map(e => [e.id, e.ep, e.russian]), [[7, 4, 'Из памяти']]);
});

test('случайное аниме: нет подходящих — честный ответ, есть — ссылка', async () => {
    const empty = loadBackground({ routes: { '/api/animes': [] } });
    const none = (await empty.send({ action: 'get_random_shikimori_anime' })).response;
    assert.equal(none.url, null);
    assert.equal(none.reason, 'no_match');

    const item = { id: 11, name: 'Foo Bar', russian: 'Фу', kind: 'tv', score: '8', aired_on: '2020-01-01' };
    const full = loadBackground({ routes: { '/api/animes': [item] } });
    const got = (await full.send({ action: 'get_random_shikimori_anime' })).response;
    assert.equal(got.id, 11);
    assert.equal(got.url, 'https://animego.me/anime/shiki-11');
    assert.equal(got.foundOnAnimeGO, false);
});

test('обложка берётся из кэша, иначе из GraphQL, и запоминается', async () => {
    const cached = loadBackground({ store: { ag_schedule_covers_cache: { 'рус': 'https://x/p.jpg' } } });
    assert.deepEqual(plain((await cached.send({ action: 'resolve_jutsu_cover', russian: 'Рус' })).response), { poster: 'https://x/p.jpg', url: 'https://x/p.jpg' });
    assert.equal(cached.seen.fetched.length, 0);

    const fresh = loadBackground({ routes: { '/api/graphql': { data: { animes: [{ id: '5', poster: { mainUrl: '/m/5.jpg' } }] } } } });
    const res = (await fresh.send({ action: 'resolve_jutsu_cover', id: 5, russian: 'Новый' })).response;
    assert.equal(res.poster, 'https://shikimori.io/m/5.jpg');
    await new Promise(r => setTimeout(r, 10));
    assert.equal(fresh.local.ag_schedule_covers_cache['id:5'], 'https://shikimori.io/m/5.jpg');

    const byId = await fresh.send({ action: 'resolve_jutsu_cover', id: 5 });
    assert.equal(byId.response.poster, res.poster);

    const nothing = loadBackground();
    assert.deepEqual(plain((await nothing.send({ action: 'resolve_jutsu_cover' })).response), { poster: null, url: null });
});

test('связанные тайтлы и ответ при сбое', async () => {
    const rel = [{ relation_russian: 'Сиквел', anime: { id: 2, name: 'B', russian: 'Б', kind: 'tv', aired_on: '2021-02-03', image: { original: '/o/2.jpg' } } }, { relation: 'x' }];
    const { send } = loadBackground({ routes: { '/related': rel } });
    const out = plain((await send({ action: 'get_shikimori_anime_related', id: 1 })).response);
    assert.equal(out.related.length, 1);
    assert.equal(out.related[0].relation, 'Сиквел');
    assert.equal(out.related[0].kind, 'TV');
    assert.equal(out.related[0].year, '2021');

    // Номер и год вставляются в разметку страницы: разметка в них не проходит
    const bad = [{ anime: { id: '3"><img src=x onerror=alert(1)>', name: 'C', aired_on: '<b>2020' } }, { anime: { id: '4', name: 'D', aired_on: '2019<i>' } }];
    const dirty = loadBackground({ routes: { '/related': bad } });
    const cleaned = plain((await dirty.send({ action: 'get_shikimori_anime_related', id: 1 })).response).related;
    assert.deepEqual(cleaned.map(r => [r.id, r.year]), [[3, ''], [4, '2019']]);

    const failed = loadBackground();
    assert.deepEqual(plain((await failed.send({ action: 'get_shikimori_anime_related', id: 1 })).response), { related: [] });
});

test('фуллскрин: окно вкладки-отправителя и возврат прежнего состояния', async () => {
    const { send, seen, local } = loadBackground();
    assert.equal((await send({ action: 'fullscreen_on' }, fromTab(5, 9))).response.success, true);
    assert.deepEqual(plain(seen.windows[0]), { id: 9, state: 'fullscreen' });
    assert.equal(local.ag_window_state_9, 'normal');
    await send({ action: 'fullscreen_off' }, fromTab(5, 9));
    assert.deepEqual(plain(seen.windows[1]), { id: 9, state: 'normal' });
});

test('простые действия: настройки и закрытие вкладки', async () => {
    const { send, seen } = loadBackground();
    await send({ action: 'open_settings' });
    assert.equal(seen.options, 1);
    await send({ action: 'open_moments' }, fromTab(42));
    assert.ok(seen.created.at(-1).endsWith('/moments/index.html'));
    await send({ action: 'close_current_tab' }, fromTab(42));
    assert.deepEqual([...seen.removed], [42]);
});

test('сбой хранилища не оставляет отправителя без ответа', async () => {
    const { send } = loadBackground({ failStorage: true });
    const reply = async (action) => {
        const race = await Promise.race([send({ action }), new Promise(r => setTimeout(() => r('hang'), 200))]);
        assert.notEqual(race, 'hang', `${action} завис`);
        return race.response;
    };
    assert.equal((await reply('shiki_get_status')).isLoggedIn, false);
    assert.equal((await reply('reset_today_count')).success, false, 'без чтения владельца сброс не подтверждается');
});

test('«Войти» принимается только со страницы расширения', async () => {
    const { send, seen, session } = loadBackground();
    const denied = (await send({ action: 'shiki_auth_begin' }, fromTab())).response;
    assert.equal(denied.success, false);
    assert.equal(seen.created.length, 0);

    assert.equal((await send({ action: 'shiki_auth_begin', clientId: 'cid' }, EXT_PAGE)).response.success, true);
    assert.match(seen.created[0], /^https:\/\/shikimori\.io\/oauth\/authorize\?client_id=cid&/);
    assert.equal(session.shiki_auth_pending.tabId, 77);
});

const tokenRoutes = { 'workers.dev': { access_token: 'a1', refresh_token: 'r1', expires_in: 100 }, 'whoami': { id: 1 } };

test('код из чужой вкладки не меняет аккаунт, а за вкладками фон не следит', async () => {
    const { listeners, seen, context, send } = loadBackground({ routes: tokenRoutes, store: { shiki_access_token: 'mine' } });
    assert.equal(listeners.tabUpdated, undefined);
    const res = (await send({ action: 'shiki_auto_auth', code: CODE }, fromTab(5))).response;
    await new Promise(r => setTimeout(r, 20));
    assert.equal(res.reason, 'not_expected');
    assert.equal(seen.fetched.some(f => f.url.includes('workers.dev')), false);
    assert.equal((await context.readShikiSecrets()).shiki_access_token, 'mine');
});

test('своя вкладка: код со страницы входа привязывает аккаунт, повторная проверка страницы его не теряет и при опоздании', async () => {
    const { send, local, context } = loadBackground({ routes: tokenRoutes });
    await send({ action: 'shiki_auth_begin' }, EXT_PAGE);
    const url = `https://shikimori.io/oauth/authorize/${CODE}`;
    assert.equal((await send({ action: 'shiki_auth_expected' }, fromTab(77, 9, url))).response.expected, true);
    assert.equal((await send({ action: 'shiki_auth_expected' }, fromTab(78, 9, url))).response.expected, false);

    assert.equal((await send({ action: 'shiki_auto_auth', code: CODE }, fromTab(77, 9, url))).response.success, true);
    assert.equal((await context.readShikiSecrets()).shiki_access_token, 'a1');
    assert.equal('shiki_access_token' in local, false);
    // Разрешение уже потрачено, но это тот же код: страница не должна показать родной вид или ошибку
    assert.equal((await send({ action: 'shiki_auth_expected' }, fromTab(77, 9, url))).response.expected, true);
    assert.equal((await send({ action: 'shiki_auto_auth', code: CODE }, fromTab(77, 9, url))).response.success, true);
});

test('код, вставленный в окне расширения вручную, работает без открытой вкладки', async () => {
    const { send, context } = loadBackground({ routes: tokenRoutes });
    assert.equal((await send({ action: 'shiki_oauth_exchange', code: CODE }, EXT_PAGE)).response.success, true);
    assert.equal((await context.readShikiSecrets()).shiki_access_token, 'a1');
});

test('шаблон страницы AnimeGO отбирает настоящую страницу тайтла', async () => {
    const detail = '<header></header><div class="entity__poster"></div><h1 class="entity__title"></h1>';
    const { send } = loadBackground({ routes: {
        'animego.me/anime/foo-123': detail,
        'animego.me/anime': '<a href="/anime/top-250"></a><a href="/anime/foo-123"></a>'
    } });
    assert.equal((await send({ action: 'get_native_page_template', origin: 'https://animego.me' })).response.html, detail);
});

test('Voice watch: explicit subscription, deduplication, ready badge and removal',async()=>{
    const {context,send,local,seen,listeners}=loadBackground({routes:{
        '/api/search?':{response:[{anime_url:'series',remote_ids:{shikimori_id:21}}]},
        '/api/anime/series':{response:{remote_ids:{shikimori_id:21},videos:[{number:4,data:{dubbing:'Studio'}}]}}
    }});
    const badges=[];
    context.chrome.action={setBadgeText:async({text})=>badges.push(text)};
    const args={action:'voice_watch',entry:{id:21,ep:4,at:Date.now()-10000,name:'Series'},voice:'Studio'};
    assert.equal((await send(args)).response.success,false);
    assert.equal((await send(args,EXT_PAGE)).response.success,true);
    await send(args,EXT_PAGE);
    assert.equal(local.ag_voice_watches_v1.length,1);
    assert.equal(seen.fetched.length,0);
    const poll = () => Promise.all(listeners.alarms.map(fn=>fn({name:'ag_voice_watch'})));
    await poll();
    assert.equal(badges.at(-1),'1');
    assert.match(local.ag_voice_watches_v1[0].url,/item\/series$/);
    await poll();
    assert.equal(seen.fetched.length,2);
    await send({action:'voice_watch',remove:local.ag_voice_watches_v1[0].key},EXT_PAGE);
    assert.equal(badges.at(-1),'');
    assert.equal(local.ag_voice_watches_v1.length,0);
});

test('Update from 16.6.5 and restart retain progress, settings, local lists and pending sync',async()=>{
    const ts=Date.now();
    const prior={
        ag_shared_progress:{'42#3':{position:129,ts},'42#2':{position:0,ts}},
        ag_settings:{autoNext:false,sites_enabled:{jutsu:false},voice_priority_list:['Studio']},
        ag_watch_history:[{id:42,russian:'Тайтл',url:'https://animego.me/anime/x',timestamp:ts}],
        shiki_sync_queue:{'5:42':{owner:5,shikimoriId:42,episode:3,at:ts}}
    };
    const extension=loadBackground({store:structuredClone(prior)});
    const run=async (bg,name)=>{
        await Promise.all(bg.listeners[name].map(fn=>fn({reason:'update',previousVersion:'16.6.5'})));
        await new Promise(resolve=>setImmediate(resolve));
    };
    await run(extension,'installed');
    for(const [key,value] of Object.entries(prior)) assert.deepEqual(plain(extension.local[key]),value);
    const saved={...prior,ag_library_v1:{42:{id:42,status:'watching',ru:'Тайтл',favorite:true}},
        ag_moments_v1:[{id:'m',episode:'3',start:24}],ag_voice_watches_v1:[{key:'watch',voice:'Studio',id:42,ep:4,at:ts}]};
    const restarted=loadBackground({store:structuredClone(saved)});
    const alarms=[];
    restarted.context.chrome.alarms.create=async name=>alarms.push(name);
    await run(restarted,'startup');
    assert.ok(alarms.includes('ag_voice_watch'));
    for(const [key,value] of Object.entries(saved)) assert.deepEqual(plain(restarted.local[key]),value);
});

test('Completed episode is separate from resume and survives missing Shikimori login',async()=>{
    const {send,local}=loadBackground();
    await send({action:'save_shared_progress',id:42,items:[{episode:3,position:0}]});
    assert.equal(local.ag_finished_episodes_v1,undefined);
    const message={action:'shiki_sync_progress',shikimoriId:42,episode:3,status:'watching',watchedLocally:true};
    assert.equal((await send(message)).response.reason,'not_logged_in');
    assert.ok(local.ag_finished_episodes_v1['42#3'].ts);
    await send({action:'save_shared_progress',id:42,items:[{episode:3,position:121}]});
    assert.equal(local.ag_shared_progress['42#3'].position,121);
    assert.deepEqual(Object.keys(local.ag_finished_episodes_v1),['42#3']);
});

test('дневник: серии из вкладки записываются по очереди, убрать может только страница расширения', async () => {
    const { send, local } = loadBackground();
    const item = (episode) => ({ id: 42, episode, russian: 'Тайтл', url: 'https://animego.me/anime/x', seconds: 1420 });
    await Promise.all(['1', '2', '3'].map(e => send({ action: 'diary_add', item: item(e) })));
    assert.deepEqual(plain(local.ag_diary_v1.log.map(r => r.ep)).sort(), ['1', '2', '3']);
    const stamps = plain(local.ag_diary_v1.log.map(r => r.ts));
    assert.equal((await send({ action: 'diary_remove', key: 'id:42', stamps })).response.reason, 'forbidden');
    assert.equal(local.ag_diary_v1.log.length, 3);
    await send({ action: 'diary_remove', key: 'id:42', stamps }, EXT_PAGE);
    assert.equal(local.ag_diary_v1.log.length, 0);
});

test('History keeps seasons with the same title and merges string and numeric IDs',async()=>{
    const {send,local}=loadBackground();
    for(const id of [11,12,'11']) await send({action:'add_watch_history',item:{id,russian:'Один тайтл',url:'https://animego.me/anime/'+id}});
    assert.deepEqual(plain(local.ag_watch_history.map(t=>Number(t.id))),[11,12]);
});

test('Home: подробности и кадры без загрузки франшизы до раскрытия',async()=>{
    const {send,seen}=loadBackground({routes:{
        '/api/animes/48895/screenshots':[{original:'/original.jpg',preview:'/preview.jpg'}],
        '/api/animes/48895':{id:48895,russian:'Повелитель IV',duration:24,episodes:13,episodes_aired:13,
            description:'[i]История[/i]',image:{original:'/poster.jpg'},studios:[{name:'Madhouse'}]}
    }});
    const {response}=await send({action:'get_anime_card',id:48895,deferFranchise:true},EXT_PAGE);
    assert.equal(response.anime.description,'История');
    assert.equal(response.anime.duration,24);
    assert.equal(response.anime.studio,'Madhouse');
    assert.match(response.anime.screenshots[0].full,/original.jpg$/);
    assert.equal(seen.fetched.some(url=>String(url).includes('/franchise')),false);
});

test('История: тайтл без ID не дублируется на другом сайте и при смене адреса серии',async()=>{
    const add=async(...items)=>{
        const {send,local}=loadBackground();
        for(const item of items) await send({action:'add_watch_history',item:{russian:'Фрирен',...item}});
        return plain(local.ag_watch_history.map(t=>[t.id,t.url]));
    };
    const a='https://animego.me/anime/a', b='https://jut-su.net/b';
    assert.deepEqual(await add({id:1,url:a},{id:null,url:b}),[[null,b]]);
    assert.deepEqual(await add({id:null,url:b},{id:1,url:a}),[[1,a]]);
    assert.deepEqual(await add({id:null,url:a+'?episode=1'},{id:null,url:a+'?episode=2'}),[[null,a+'?episode=2']]);
    // На той же странице ID уже был известен: временный сбой поиска его не стирает
    assert.deepEqual(await add({id:1,url:a},{id:null,url:a}),[[1,a]]);
    // Разные ID остаются разными сезонами
    assert.deepEqual(await add({id:1,url:a},{id:2,url:b}),[[2,b],[1,a]]);
});

test('Клип открывает коллекцию для нужного кадра, видео не пишется в storage',async()=>{
    const {context,send,seen,session,local} = loadBackground();
    const sender = {...fromTab(),frameId:9};
    sender.tab.url = sender.url+'?temporary=1';
    context.chrome.tabs.sendMessage = async()=>({title:'Тест',episode:'7',siteId:'animego'});
    const token = '5c4951c7-6766-4932-adf7-2ed2f87fd220';
    const result = await send({action:'collect_clip',token,episode:'7'},sender);
    assert.equal(result.response.success,true);
    assert.ok(seen.created[0].endsWith('/moments/index.html#'+token));
    const record = session['clip:'+token];
    assert.equal(record.source,sender.url);
    assert.equal(record.frame,9);
    assert.equal(record.episode,'7');
    assert.equal(local.ag_moments_v1,undefined);
    assert.equal((await send({action:'collect_clip',token,episode:'7',editor:true},sender)).response.success,true);
    assert.ok(seen.created[1].endsWith('/moments/editor.html#'+token));
    assert.equal(session['clip:'+token].pageUrl,undefined);
    assert.equal(session['clip:'+token].source,sender.url);
    assert.equal((await send({action:'collect_clip',token:'bad'},sender)).response.success,false);
});

test('Скриншот сохраняется в коллекцию с названием и серией от самой страницы',async()=>{
    const {context,send,seen}=loadBackground();
    const sender={...fromTab(),frameId:9};
    sender.tab.url=sender.url+'?temporary=1';
    context.chrome.tabs.sendMessage=async()=>({title:'Тест',episode:'7',siteId:'animego'});
    const taken=[];
    Object.assign(context,{Blob,atob,crypto});
    context.MomentStore.saveShot=async(m,blob)=>{taken.push([plain(m),blob.size,blob.type]);return 'local';};
    const message={action:'save_shot',data:'UE5H',time:754.6,episode:'7',season:'2',voice:'Dream Cast',title:'Подмена'};
    const result=await send(message,sender);
    assert.deepEqual(plain(result.response),{success:true,place:'local'});
    const [record,size,type]=taken[0];
    assert.deepEqual([record.kind,record.title,record.episode,record.site,record.source,record.start,record.end,record.season,record.voice],
        ['shot','Тест','7','animego',sender.url,754.6,754.6,'2','Dream Cast']);
    assert.equal(size,3);
    assert.equal(record.bytes,3);
    assert.equal(type,'image/png');
    assert.match(record.id,/^[a-f0-9-]{36}$/);
    // Новая вкладка не открывается: зритель остаётся в серии
    assert.equal(seen.created.length,0);
    assert.equal((await send({...message,data:''},sender)).response.success,false);
    assert.equal((await send({...message,time:-1},sender)).response.success,false);
    assert.equal(taken.length,1);
});

test('Шкала клипов получает тайтл с верхней страницы, а не из сообщения плеера',async()=>{
    const {context,send}=loadBackground();
    const sender={...fromTab(),frameId:9};
    sender.tab.url=sender.url;
    context.chrome.tabs.sendMessage=async()=>({title:'Серия',episode:'7',siteId:'animego'});
    context.MomentStore.ranges=async identity=>{
        assert.deepEqual(plain(identity),{title:'Серия',episode:'7',site:'animego',season:'2'});
        return [{start:5,end:10}];
    };
    const result=await send({action:'clip_ranges',title:'Подмена',episode:'7',season:'2'},sender);
    assert.deepEqual(plain(result.response),[{start:5,end:10}]);
});
