// Библиотека пополняется сама: просмотром и списком Shikimori (modules/bg-library.js, modules/shared/library-sync.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadInContext } = require('./helpers');

const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
const plain = (v) => JSON.parse(JSON.stringify(v));
const OLD = Date.now() - 864e5;
const local = (id, status, extra = {}) => ({ id, ru: `Т${id}`, en: '', poster: '', year: null, kind: 'tv', status, favorite: false, updatedAt: OLD, ...extra });

/** Shikimori в памяти: rates — список зрителя { id: { status, episodes } }, animes — серии тайтлов */
function load({ store = {}, rates = {}, animes = {}, user = 1, refuse = {} } = {}) {
    const data = { ...(user ? { shiki_access_token: 't', shiki_token_expires_at: 9999999999, shiki_user: { id: user } } : {}), ...store };
    const area = (d) => ({
        get: async (keys) => structuredClone(Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(k => k in d).map(k => [k, d[k]]))),
        set: async (obj) => { Object.assign(d, structuredClone(obj)); },
        remove: async (keys) => { (Array.isArray(keys) ? keys : [keys]).forEach(k => delete d[k]); }
    });
    const server = { rates, sent: [], down: false, animeDown: false, cardRequests: 0, during: null };
    const row = (id) => ({ id: id * 10, target_id: Number(id), episodes: 0, updated_at: new Date(OLD - 1000).toISOString(), ...server.rates[id] });
    const anime = (id) => ({ id, name: `N${id}`, russian: `Р${id}`, kind: 'tv', episodes: 12, status: 'released', aired_on: '2020-01-01', image: { original: '/p.jpg' }, ...animes[id] });
    const fetchMock = async (url, options = {}) => {
        if (server.down) throw new TypeError('Failed to fetch');
        const u = new URL(url);
        if (u.pathname.startsWith('/api/v2/user_rates')) {
            if ((options.method || 'GET') === 'GET') {
                const only = u.searchParams.get('target_id');
                const answer = Object.keys(server.rates).filter(id => !only || id === only).map(row);
                await server.during?.();
                return json(answer);
            }
            if (options.method === 'DELETE') {
                const id = Number(u.pathname.split('/').pop()) / 10;
                server.sent.push({ method: 'DELETE', id });
                delete server.rates[id];
                return new Response(null, { status: 204 });
            }
            const body = JSON.parse(options.body).user_rate;
            server.sent.push({ method: options.method, id: body.target_id, status: body.status, ...(body.episodes ? { episodes: body.episodes } : {}) });
            if (refuse[body.target_id]) return json({}, refuse[body.target_id]);
            server.rates[body.target_id] = { ...server.rates[body.target_id], ...body, updated_at: new Date().toISOString() };
            return json(row(body.target_id));
        }
        if (server.animeDown) throw new TypeError('Failed to fetch');
        if (u.pathname === '/api/animes') { server.cardRequests++; return json(u.searchParams.get('ids').split(',').map(id => anime(Number(id)))); }
        if (/^\/api\/animes\/\d+$/.test(u.pathname)) return json(anime(Number(u.pathname.split('/').pop())));
        if (u.pathname === '/api/graphql' && options.body.includes('episodesAired')) {
            server.infoRequests = (server.infoRequests || 0) + 1;
            return json({ data: { animes: [{ id: '5', score: 8.1, episodes: 0, episodesAired: 7, airedOn: { year: 2020 }, genres: [{ russian: 'Драма' }] }] } });
        }
        return json({});
    };
    const noop = { addListener() {} };
    const ctx = loadInContext(['modules/shared/diary.js', 'modules/shared/library.js', 'modules/shared/library-sync.js', 'modules/bg-cache.js',
        'modules/bg-shiki.js', 'modules/bg-library.js'], {
        URLSearchParams, AbortController, Response, fetch: fetchMock, structuredClone,
        // Паузы между запросами к Shikimori тесту не нужны
        setTimeout: (fn, ms) => setTimeout(fn, ms > 1000 ? ms : 0),
        SHIKI_CREDENTIALS: { client_id: 'c', worker_url: 'https://worker.test' },
        chrome: {
            storage: { local: area(data), session: area({}), onChanged: noop },
            alarms: { create() {}, get: async () => ({}), clear: async () => {}, onAlarm: noop },
            runtime: { getManifest: () => ({ version: '0' }), getURL: p => p, onInstalled: noop, onStartup: noop }
        }
    });
    const statuses = () => Object.fromEntries(Object.values(data.ag_library_v1 || {}).map(r => [r.id, r.status]));
    return { ctx, data, server, statuses };
}
const synced = (base, extra = {}) => ({ seeded: true, owner: 1, push: true, at: 1, base: Object.fromEntries(Object.entries(base).map(([id, s]) => [id, { s }])), ...extra });

// ---------- Просмотр без Shikimori ----------

test('без входа: начатое аниме появляется само, последняя серия делает его просмотренным, повтор — пересмотром', async () => {
    const t = load({ user: null, animes: { 5: { episodes: 2 } } });
    await t.ctx.libraryStarted({ id: 5, russian: 'Со страницы', name: 'X', poster: 'https://x/p.jpg' });
    assert.deepEqual(t.statuses(), { 5: 'watching' });
    assert.equal(t.data.ag_library_v1[5].ru, 'Р5');
    assert.equal(t.data.ag_library_v1[5].kind, 'tv', 'формат известен сразу, «Уточнить форматы» не нужно');
    await t.ctx.libraryFinished(5, 1);
    assert.deepEqual(t.statuses(), { 5: 'watching' });
    await t.ctx.libraryFinished(5, 2);
    assert.deepEqual(t.statuses(), { 5: 'completed' });
    assert.equal('check' in t.data.ag_library_v1[5], false);
    await t.ctx.libraryStarted({ id: 5, russian: 'X' });
    assert.deepEqual(t.statuses(), { 5: 'completed' }, 'минута просмотренного ещё не пересмотр');
    await t.ctx.libraryFinished(5, 1);
    assert.deepEqual(t.statuses(), { 5: 'rewatching' });
});

test('начатое из «Запланировано» переходит в «Смотрю», избранное остаётся', async () => {
    const t = load({ user: null, store: { ag_library_v1: { 5: local(5, 'planned', { favorite: true }) } } });
    await t.ctx.libraryStarted({ id: 5, russian: 'X' });
    assert.equal(t.data.ag_library_v1[5].status, 'watching');
    assert.equal(t.data.ag_library_v1[5].favorite, true);
});

test('нет связи с Shikimori: последняя серия засчитывается, когда связь появится', async () => {
    const t = load({ user: null, animes: { 5: { episodes: 1 } } });
    t.server.animeDown = true;
    await t.ctx.libraryStarted({ id: 5, russian: 'X' });
    await t.ctx.libraryFinished(5, 1);
    assert.deepEqual(t.statuses(), { 5: 'watching' });
    t.server.animeDown = false;
    await t.ctx.settleLibrary();
    assert.deepEqual(t.statuses(), { 5: 'completed' });
});

test('смотрели до обновления: библиотека собирается один раз из дневника, отметок и мест остановки', async () => {
    const ts = OLD;
    const t = load({ user: null, animes: { 1: { episodes: 2 } }, store: {
        ag_library_v1: { 4: local(4, 'dropped') },
        ag_diary_v1: { titles: { 'id:1': { id: 1, russian: 'Один' } }, log: [{ ts, key: 'id:1', ep: '2', sec: 9 }] },
        ag_finished_episodes_v1: { '2#3': { ts }, '4#1': { ts } },
        ag_shared_progress: { '3#1': { position: 50, ts } }
    } });
    await t.ctx.seedLibrary();
    assert.deepEqual(t.statuses(), { 1: 'completed', 2: 'watching', 3: 'watching', 4: 'dropped' });
    assert.equal(t.data.ag_library_v1[1].updatedAt, ts);
    delete t.data.ag_library_v1[1];
    await t.ctx.seedLibrary();
    assert.equal(t.data.ag_library_v1[1], undefined, 'убранное зрителем не возвращается');
});

// ---------- Вход в Shikimori ----------

test('первый вход: список Shikimori загружается сам, свои тайтлы ждут разрешения и уходят после него', async () => {
    const t = load({
        rates: { 1: { status: 'completed' }, 2: { status: 'rewatching' }, 3: { status: 'planned' } },
        store: {
            ag_library_v1: { 1: local(1, 'watching'), 3: local(3, 'watching'), 4: local(4, 'watching'), 5: local(5, 'watching', { started: true }) },
            ag_finished_episodes_v1: { '4#6': { ts: OLD } }
        }
    });
    await t.ctx.syncLibrary();
    assert.deepEqual(t.statuses(), { 1: 'completed', 2: 'rewatching', 3: 'watching', 4: 'watching', 5: 'watching' });
    assert.equal(t.server.sent.length, 0, 'без разрешения в Shikimori ничего не пишем');
    const { pending, KEY } = t.ctx.AgLibrarySync;
    assert.equal(pending(t.data.ag_library_v1, t.data[KEY]), 2, 'только что начатое в счёт не идёт');

    await t.ctx.allowLibraryPush(true);
    await t.ctx.syncLibrary();
    assert.deepEqual(plain(t.server.sent), [{ method: 'PUT', id: 3, status: 'watching' }, { method: 'POST', id: 4, status: 'watching', episodes: 6 }]);
    assert.equal(pending(t.data.ag_library_v1, t.data[KEY]), 0);
});

test('другой аккаунт: разрешение на отправку не переходит', async () => {
    const t = load({ user: 2, store: { ag_library_v1: { 1: local(1, 'watching') }, ag_library_sync_v1: synced({ 1: 'watching' }) } });
    await t.ctx.syncLibrary();
    assert.deepEqual(t.server.sent, []);
    assert.deepEqual(t.statuses(), { 1: 'watching' }, 'пустой список нового аккаунта библиотеку не стирает');
    assert.equal(t.data.ag_library_sync_v1.push, null);
});

// ---------- Дальнейшая синхронизация ----------

test('изменения ходят в обе стороны, серии в Shikimori не уменьшаются', async () => {
    const t = load({
        rates: { 1: { status: 'on_hold' }, 2: { status: 'planned', episodes: 9 }, 3: { status: 'watching' }, 6: { status: 'watching' } },
        store: {
            ag_library_v1: { 1: local(1, 'watching'), 2: local(2, 'watching'), 4: local(4, 'completed'), 5: local(5, 'completed', { favorite: true }) },
            ag_finished_episodes_v1: { '2#3': { ts: OLD } },
            ag_library_sync_v1: synced({ 1: 'watching', 2: 'planned', 3: 'watching', 4: 'completed', 5: 'completed' })
        }
    });
    await t.ctx.syncLibrary();
    assert.deepEqual(t.statuses(), { 1: 'on_hold', 2: 'watching', 5: 'completed', 6: 'watching' });
    assert.deepEqual(plain(t.server.sent), [{ method: 'PUT', id: 2, status: 'watching' }], 'убранный здесь тайтл 3 в Shikimori не удаляется');
    assert.ok(t.server.rates[3]);
    await t.ctx.syncLibrary();
    assert.equal(t.server.sent.length, 1, 'повторная сверка ничего не отправляет');
    assert.equal(t.data.ag_library_v1[3], undefined, 'и убранное не возвращает');
});

test('серия отмечена в Shikimori: статус сразу в библиотеке, в том числе «Пересматриваю»', async () => {
    const t = load({ rates: { 7: { status: 'completed', episodes: 12 } }, store: { ag_library_sync_v1: synced({}) } });
    assert.equal((await t.ctx.syncShikiProgress({ shikimoriId: 7, episode: 1, status: 'watching' })).success, true);
    assert.deepEqual(t.statuses(), { 7: 'rewatching' });
    assert.equal(t.data.ag_library_sync_v1.base[7].s, 'rewatching');
});

test('серию отметили, пока шла сверка: устаревший ответ её не откатывает', async () => {
    const t = load({ rates: { 7: { status: 'planned' } }, store: { ag_library_v1: { 7: local(7, 'planned') }, ag_library_sync_v1: synced({ 7: 'planned' }) } });
    t.server.during = async () => {
        t.server.during = null;
        await new Promise(r => setTimeout(r, 5));
        await t.ctx.libraryFromRate(1, { target_id: 7, status: 'watching' }, null);
    };
    await t.ctx.syncLibrary();
    assert.deepEqual(t.statuses(), { 7: 'watching' });
    assert.equal(t.server.sent.length, 0);
});

test('Shikimori не принял тайтл: запись остаётся здесь и повторно не отправляется', async () => {
    const t = load({ refuse: { 8: 422 }, store: { ag_library_v1: { 8: local(8, 'watching') }, ag_library_sync_v1: synced({}) } });
    await t.ctx.syncLibrary();
    await t.ctx.syncLibrary();
    assert.equal(t.server.sent.length, 1);
    assert.deepEqual(t.statuses(), { 8: 'watching' });
});

test('нет сети: библиотека не меняется, остаток уходит в следующий раз', async () => {
    const store = { ag_library_v1: { 8: local(8, 'watching') }, ag_library_sync_v1: synced({}) };
    const t = load({ store });
    t.server.down = true;
    assert.equal((await t.ctx.syncLibrary()).reason, 'network');
    assert.deepEqual(t.statuses(), { 8: 'watching' });
    assert.equal(t.data.ag_library_sync_v1.error, true);
    t.server.down = false;
    await t.ctx.syncLibrary();
    assert.equal(t.server.rates[8].status, 'watching');
    assert.equal(t.data.ag_library_sync_v1.error, false);
});

test('ручное изменение одного тайтла уходит сразу, без остальных', async () => {
    const t = load({ rates: { 1: { status: 'watching' }, 2: { status: 'planned' } }, store: {
        ag_library_v1: { 1: local(1, 'dropped'), 2: local(2, 'watching') }, ag_library_sync_v1: synced({ 1: 'watching', 2: 'planned' })
    } });
    await t.ctx.syncLibraryTitles([1]);
    assert.deepEqual(plain(t.server.sent), [{ method: 'PUT', id: 1, status: 'dropped' }]);
});

test('большой список: 120 тайтлов приходят тремя запросами сведений', async () => {
    const rates = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [i + 1, { status: 'completed' }]));
    const t = load({ rates });
    await t.ctx.syncLibrary();
    assert.equal(Object.keys(t.data.ag_library_v1).length, 120);
    assert.equal(t.server.cardRequests, 3);
});

// ---------- Чистка ----------

/** Страница убрала тайтлы: записи из библиотеки исчезли, фон узнал об этом */
async function removeOnPage(t, ids) {
    const gone = ids.map(id => t.data.ag_library_v1[id]);
    for (const id of ids) delete t.data.ag_library_v1[id];
    await t.ctx.libraryRemoved(plain(gone));
    await settled(t);
}
async function settled(t) {
    await new Promise(r => setTimeout(r, 20));
    await t.ctx.libraryQueue(() => {});
}
const cleaning = (push, extra = {}) => ({
    rates: { 1: { status: 'completed', episodes: 12, score: 9, rewatches: 1, text: 'заметка' }, 2: { status: 'completed', episodes: 1 }, 3: { status: 'watching' } },
    store: { ag_library_v1: { 1: local(1, 'completed', { favorite: true }), 2: local(2, 'completed'), 3: local(3, 'watching') },
        ag_library_sync_v1: synced({ 1: 'completed', 2: 'completed', 3: 'watching' }, { push }), ...extra }
});

test('убранное в расширении уходит и из Shikimori, «Вернуть» восстанавливает оценку и серии', async () => {
    const t = load(cleaning(true));
    await removeOnPage(t, [1, 2]);
    assert.deepEqual(plain(t.server.sent), [{ method: 'DELETE', id: 1 }, { method: 'DELETE', id: 2 }]);
    assert.deepEqual(Object.keys(t.server.rates), ['3']);
    await t.ctx.syncLibrary();
    assert.deepEqual(t.statuses(), { 3: 'watching' });

    assert.equal((await t.ctx.restoreLibrary()).success, true);
    await settled(t);
    assert.deepEqual(t.statuses(), { 1: 'completed', 2: 'completed', 3: 'watching' });
    assert.equal(t.data.ag_library_v1[1].favorite, true);
    const { score, episodes, rewatches, text, status } = t.server.rates[1];
    assert.deepEqual({ score, episodes, rewatches, text, status }, { score: 9, episodes: 12, rewatches: 1, text: 'заметка', status: 'completed' });
    assert.equal((await t.ctx.restoreLibrary()).success, false, 'второй раз возвращать нечего');
});

test('отправка выключена: в Shikimori ничего не удаляется, даже если включить её позже', async () => {
    const t = load(cleaning(false));
    await removeOnPage(t, [1]);
    await t.ctx.allowLibraryPush(true);
    await t.ctx.syncLibrary();
    assert.deepEqual(t.server.sent, []);
    assert.equal(t.data.ag_library_v1[1], undefined);
});

test('нет сети: удаление дождётся связи, повторное добавление его отменяет', async () => {
    const t = load(cleaning(true));
    t.server.down = true;
    await removeOnPage(t, [1, 2]);
    assert.equal(t.ctx.AgLibrarySync.removing(t.data.ag_library_sync_v1), 2);
    t.data.ag_library_v1[1] = local(1, 'completed');
    t.server.down = false;
    await t.ctx.syncLibraryIfOld(864e5);
    assert.deepEqual(plain(t.server.sent), [{ method: 'DELETE', id: 2 }]);
    assert.ok(t.server.rates[1]);
    assert.equal(t.ctx.AgLibrarySync.removing(t.data.ag_library_sync_v1), 0);
});

test('«Просмотрено» исправили на «Запланировано»: серии в Shikimori обнуляются', async () => {
    const t = load(cleaning(true));
    for (const id of [1, 2]) t.data.ag_library_v1[id].status = 'planned';
    await t.ctx.syncLibraryTitles([1, 2]);
    assert.deepEqual([1, 2].map(id => [t.server.rates[id].status, t.server.rates[id].episodes, t.server.rates[id].score]), [['planned', 0, 9], ['planned', 0, undefined]]);
});

// ---------- Сортировка и фильтры ----------

test('свои оценки приходят вместе со списком и меняются при оценке из расширения', async () => {
    const t = load({ rates: { 1: { status: 'completed', score: 9 }, 2: { status: 'completed', score: 0 } } });
    await t.ctx.syncLibrary();
    assert.deepEqual(plain(t.data.ag_library_sync_v1.scores), { 1: 9 });
    await t.ctx.setShikiScore({ id: 2, score: 6 });
    assert.deepEqual(plain(t.data.ag_library_sync_v1.scores), { 1: 9, 2: 6 });
});

test('рейтинги и жанры: запоминаются, ненайденный тайтл повторно не спрашивается', async () => {
    const t = load();
    assert.equal((await t.ctx.libraryInfo([5, 6])).success, true);
    assert.deepEqual({ ...plain(t.data.ag_title_info_v1[5]), ts: 0 }, { ts: 0, score: 8.1, eps: 7, year: 2020, genres: ['Драма'] });
    await t.ctx.libraryInfo([5, 6]);
    assert.equal(t.server.infoRequests, 1);
});
