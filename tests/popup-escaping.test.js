// Окно расширения: названия из внешних баз показываются как текст и не становятся разметкой
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { read } = require('./helpers');

const tick = (ms = 40) => new Promise(r => setTimeout(r, ms));
const EVIL = '<img src=x id=injected>';
const waitFor = async (find) => {
    for (let i = 0; i < 100; i++) {
        const found = find();
        if (found) return found;
        await tick(20);
    }
    return null;
};

async function openPopup({ store = {}, page = { title: 'Тайтл', origTitle: 'Title', episode: '1' }, replies: extra = {}, fetch: fetchImpl = null }) {
    const body = read('popup/popup.html').match(/<body[^>]*>([\s\S]*)<\/body>/)[1].replace(/<script[^>]*><\/script>/g, '');
    const dom = new JSDOM(`<!doctype html><body>${body}</body>`, { url: 'https://example.test/popup.html', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    w.chrome = {
        runtime: {
            id: 'test', lastError: null, getURL: (p) => p, getManifest: () => JSON.parse(read('manifest.json')),
            onMessage: { addListener() {} },
            sendMessage(msg, cb) {
                const replies = { resolve_shikimori_id: { id: 7 }, shiki_get_status: { isLoggedIn: false, clientId: 'c' }, ...extra };
                // Под нагрузкой полного прогона ответ о статусе приходит позже: отметка ставится, когда отвечены все запросы
                if (msg.action === 'shiki_get_status') w.statusAsked = (w.statusAsked || 0) + 1;
                if (cb) setTimeout(() => {
                    cb(replies[msg.action] || null);
                    if (msg.action === 'shiki_get_status') {
                        w.statusDone = (w.statusDone || 0) + 1;
                        w.statusAnswered = w.statusDone === w.statusAsked;
                    }
                }, 0);
            }
        },
        tabs: {
            query: (q, cb) => setTimeout(() => cb([{ id: 1, url: 'https://animego.me/anime/x-1' }]), 0),
            sendMessage: (id, msg, cb) => setTimeout(() => cb(page), 0),
            reload() {}, create() {}
        },
        storage: {
            local: {
                get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(k => k in store).map(k => [k, store[k]])),
                set: async (o) => { Object.assign(store, o); },
                remove: async () => {}
            },
            onChanged: { addListener() {} }
        }
    };
    w.fetch = fetchImpl || (async () => ({ ok: false, status: 404, json: async () => ({}), text: async () => '' }));
    w.opened = [];
    w.open = (url) => { w.opened.push(url); return null; };
    for (const f of ['credentials.js', 'config.js', 'modules/shared/sites.js', 'modules/shared/ui-kit.js', 'modules/shared/guide.js', 'modules/shared/guide-fox.js', 'modules/shared/music-link.js', 'modules/shared/library.js','popup/popup.js']) w.eval(read(f));
    // DOMContentLoaded jsdom шлёт сам: второй, ручной, запускал окно дважды
    await tick();
    return w;
}

// Раздел музыки только ищет опенинг и эндинг на YouTube: списка песен из внешних баз нет, старый кэш не показывается
test('музыка: только поиск на YouTube, без запросов песен и без старого кэша', async () => {
    const w = await openPopup({ store: { themes_7: { data: { openings: ['OP1: "Old" by Band'], endings: [] } } } });
    const op = await waitFor(() => w.document.querySelector('#op-list .track-item'));
    const ed = await waitFor(() => w.document.querySelector('#ed-list .track-item'));
    assert.ok(op && ed);
    await tick(100);
    assert.equal(w.document.querySelectorAll('#op-list .track-item').length, 1);
    assert.match(op.querySelector('.track-label').textContent, /поиск/);
    assert.equal(w.document.getElementById('op-list').textContent.includes('Old'), false);
    assert.equal(/animethemes|themes_/.test(read('popup/popup.js')), false);
    w.close();
});

test('музыка: кнопка открывает ролик нужного опенинга по номеру из базы песен', async () => {
    const songs = [{ type: 'OP', slug: 'OP1', episodes: '1-14' }, { type: 'OP', slug: 'OP2', episodes: '15-26' }, { type: 'ED', slug: 'ED1', episodes: '' }];
    const asked = [];
    const w = await openPopup({
        page: { title: 'Стальной алхимик', origTitle: 'Fullmetal Alchemist: Brotherhood', episode: '20' },
        replies: { audio_song_list: songs },
        fetch: async (url) => { asked.push(String(url)); return { ok: true, json: async () => ({ id: /opening/.test(decodeURIComponent(url)) ? 'OPOPOPOPOP2' : 'EDEDEDEDED1' }) }; }
    });
    const ready = await waitFor(() => { const b = w.document.querySelector('#op-list .btn-youtube'); return b && b.dataset.video ? b : null; });
    assert.ok(ready, 'ID ролика получен заранее');
    assert.match(w.document.querySelector('#op-list .track-label').textContent, /Опенинг 2/);
    assert.ok(asked.some(u => decodeURIComponent(u).includes('Fullmetal Alchemist: Brotherhood opening 2')), asked.join(' '));
    ready.click();
    assert.deepEqual(w.opened, ['https://www.youtube.com/watch?v=OPOPOPOPOP2']);
    w.close();
});

test('музыка: без ответа сервера кнопка ведёт на обычный поиск', async () => {
    const w = await openPopup({ page: { title: 'Тайтл', origTitle: 'Title', episode: '1' }, replies: { audio_song_list: [] } });
    const btn = await waitFor(() => w.document.querySelector('#op-list .btn-youtube'));
    await tick(100);
    btn.click();
    assert.equal(w.opened[0], "https://www.youtube.com/results?search_query=Title%20opening%201");
    w.close();
});

test('запасная строка с названием тайтла тоже остаётся текстом', async () => {
    const w = await openPopup({ page: { title: `Тайтл ${EVIL}`, origTitle: '', episode: '1' } });
    const name = await waitFor(() => w.document.querySelector('#op-list .track-name'));
    assert.equal(w.document.getElementById('injected'), null);
    assert.ok(name.textContent.includes(EVIL));
    w.close();
});

test('«Войти» просит фон открыть вкладку', async () => {
    const w = await openPopup({});
    // Под нагрузкой полного прогона статус может прийти раньше, чем окно назначит обработчик кнопки: ждём обоих
    const login = w.document.getElementById('btn-shiki-login-link');
    assert.ok(await waitFor(() => w.statusAnswered && login.onclick), 'окно получило статус Shikimori и готово ко входу');
    const sent = [];
    const original = w.chrome.runtime.sendMessage;
    w.chrome.runtime.sendMessage = (msg, cb) => { sent.push(msg); original(msg, cb); };
    login.click();
    assert.equal(sent.find(m => m.action === 'shiki_auth_begin').clientId, 'c');
    w.close();
});

test('пустой ответ списка очищает кэшированные карточки в окне', async () => {
    const w = await openPopup({
        store: { shiki_list_cache_1_watching: [{ animeId: 3, russian: 'Старый' }] },
        replies: { shiki_get_status: { isLoggedIn: true, user: { id: 1 } }, get_shiki_watching_list: { success: true, items: [], userId: 1 } }
    });
    assert.ok(await waitFor(() => w.document.getElementById('shiki-watching-list').textContent.includes('пока ничего нет')));
    assert.equal(w.document.getElementById('continueCard').hidden, true);
    w.close();
});

test('Library: ссылка на карточку несёт названия страницы, ID не угадывается в окне', async ()=>{
    const w=await openPopup({page:{title:'Повелитель II & III',titles:['Overlord II','Повелитель II & III'],year:'2018',kind:'tv'}});
    try {
        const link=await waitFor(()=>w.document.querySelector('#currentLibrary17[href]'));
        const query=new URL(link.href).searchParams;
        assert.equal(query.get('q'),'Повелитель II & III');
        assert.deepEqual(query.getAll('name'),['Overlord II','Повелитель II & III']);
        assert.equal(query.get('year'),'2018');
        assert.equal(query.get('kind'),'tv');
        assert.equal(query.has('anime'),false);
        assert.equal(link.hidden,false);
        assert.equal(w.agCardHref,link.getAttribute('href'));
    } finally { w.close(); }
});

test('Library: ID тайтла со страницы сайта идёт в ссылку сразу', async ()=>{
    const w=await openPopup({page:{title:'Повелитель',shikimoriId:29803,titles:['Overlord']}});
    try {
        const link=await waitFor(()=>w.document.querySelector('#currentLibrary17[href]'));
        const query=new URL(link.href).searchParams;
        assert.equal(query.get('anime'),'29803');
        assert.equal(query.has('name'),false);
        assert.equal(w.document.getElementById('liveSave').getAttribute('href'),link.getAttribute('href'));
    } finally { w.close(); }
});

test('Continue card uses the exact season and unfinished episode for simultaneous timestamps',async t=>{
    const ts=Date.now();
    const w=await openPopup({
        store:{ag_watch_history:[{id:12,russian:'Один тайтл',url:'https://animego.me/anime/12'}],
            ag_shared_progress:{'12#2':{ts,position:0},'12#3':{ts,position:179}}},
        replies:{shiki_get_status:{isLoggedIn:true,user:{id:5}},get_shiki_watching_list:{success:true,userId:5,
            items:[{animeId:11,russian:'Один тайтл',episodesTotal:12,episodesWatched:4}]}}
    });
    t.after(()=>w.close());
    await waitFor(()=>w.document.getElementById('continueMeta').textContent.includes('2:59'));
    assert.equal(w.document.getElementById('continueMeta').textContent,'Серия 3 · 2:59');
    assert.equal(w.document.getElementById('continueProgress').hidden,true);
});
