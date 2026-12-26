// Переход из «Моих клипов» к моменту: страница сайта (features/player-bridge.js) и озвучка в кадре плеера
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { read, isValidOriginSource } = require('./helpers');
const { makeContentWindow } = require('./dom-helpers');

const LIBRARY = { url: 'chrome-extension://test-extension/moments/index.html' };
const LD = JSON.stringify({ '@type': 'TVSeries', name: 'Тест' });
const ANIMEGO = `<script type="application/ld+json">${LD}</script><h1>Тест</h1><div class="player__video">
    <div class="active" data-anime-player-episodes-target="episode" data-episode-number="1"><button>1</button></div>
    <div data-anime-player-episodes-target="episode" data-episode-number="2"><button>2</button></div>
    <div class="player-video__online"></div></div>`;

/** Часы страницы идут по команде: ожидание в полторы минуты проверяется сразу */
function start(t, html, url, kept) {
    const { window: w } = makeContentWindow(html, url);
    const doc = w.document;
    if (kept) w.sessionStorage.setItem('ag_clip_jump', kept.replace(/"until":\d+/, '"until":9e6'));
    let now = 1e6;
    let hidden = false;
    let listener;
    const ticks = new Set();
    Object.defineProperty(doc, 'hidden', { get: () => hidden });
    Object.defineProperty(w.HTMLIFrameElement.prototype, 'offsetWidth', { get: () => 800 });
    w.Date.now = () => now;
    w.setInterval = (fn) => { ticks.add(fn); return fn; };
    w.clearInterval = (fn) => ticks.delete(fn);
    const revealed = [];
    w.Element.prototype.scrollIntoView = function () { revealed.push(this.className); };
    w.scrollTo = () => {};
    w.chrome.runtime.onMessage.addListener = (fn) => { listener = fn; };
    for (const file of ['modules/site-selectors.js', 'modules/shared/diag.js', 'modules/shared/episode-switch.js', 'modules/shared/moment-link.js']) w.eval(read(file));
    w.eval(isValidOriginSource().code);
    w.eval(read('features/player-bridge.js'));
    w.AgNativeFs.request = async () => false;
    const site = w.AgSites.byUrl(url);
    const provider = new w.AgProviders.registry[site.provider || site.platform](site, {});
    const scope = new w.AgProviders.Scope();
    w.AgFeatures.playerBridge({ provider, scope, settings: {}, site });
    t.after(() => { scope.dispose(); w.close(); });
    const go = (seconds) => {
        for (let i = 0; i < seconds * 4; i++) {
            now += 250;
            [...ticks].forEach(fn => fn());
        }
    };
    const jump = (path) => {
        let answer = null;
        listener({ type: 'AG_CLIP_JUMP', id: 'j', site: site.id, path, episode: '2', time: 600 }, LIBRARY, (r) => { answer = r; });
        return answer;
    };
    const addFrame = () => {
        const frame = doc.createElement('iframe');
        doc.querySelector('.player-video__online').append(frame);
        const got = [];
        frame.contentWindow.postMessage = (m) => got.push(m);
        const send = async (data) => {
            w.dispatchEvent(new w.MessageEvent('message', { data: { id: 'j', ...data }, origin: 'https://kodikplayer.com', source: frame.contentWindow }));
            await new Promise(r => setTimeout(r, 20));
        };
        return { got, send };
    };
    doc.querySelectorAll('[data-episode-number]').forEach((el, _, all) => el.addEventListener('click', () => {
        all.forEach(x => x.classList.toggle('active', x === el));
    }));
    return {
        stored: () => w.sessionStorage.getItem('ag_clip_jump'),
        url: () => w.location.href,
        provider,
        go, jump, addFrame, revealed, hide: (v) => { hidden = v; },
        cover: () => /Открываем серию/.test(doc.body.textContent),
        note: () => /Откройте серию/.test(doc.body.textContent),
        full: () => !!doc.querySelector('.ag-pfs-active')
    };
}
const PATH = '/anime/test-2221';

test('Сайт грузит плеер при прокрутке: переход сам долистывает до него и командует кадру', async (t) => {
    const page = start(t, ANIMEGO, `https://animego.me${PATH}`);
    assert.equal(page.jump(PATH).ready, true);
    page.go(3);
    assert.ok(page.revealed.includes('player__video'));
    const frame = page.addFrame();
    page.go(1);
    const seek = frame.got.find(m => m.type === 'AG_CLIP_SEEK');
    assert.equal(seek.episode, '2');
    assert.equal(seek.time, 600);
    await frame.send({ type: 'AG_CLIP_READY' });
    assert.equal(page.full(), true);
    assert.equal(page.cover(), false);
});

test('Плеер отвечает дольше 30 секунд: переход не бросаем, плеер разворачиваем, момент досылаем', async (t) => {
    const page = start(t, ANIMEGO, `https://animego.me${PATH}`);
    page.jump(PATH);
    page.go(40);
    assert.equal(page.cover(), true);
    const frame = page.addFrame();
    page.go(1);
    await frame.send({ type: 'AG_CLIP_ALIVE', ad: false });
    page.go(12);
    await new Promise(r => setTimeout(r, 20));
    assert.equal(page.full(), true);
    assert.equal(page.cover(), false);
    const before = frame.got.length;
    page.go(5);
    assert.ok(frame.got.length > before);
    await frame.send({ type: 'AG_CLIP_READY' });
    assert.equal(page.note(), false);
});

test('Перед серией реклама: заставка её не прячет', async (t) => {
    const page = start(t, ANIMEGO, `https://animego.me${PATH}`);
    page.jump(PATH);
    const frame = page.addFrame();
    page.go(3);
    await frame.send({ type: 'AG_CLIP_ALIVE', ad: true });
    assert.equal(page.cover(), false);
    assert.equal(page.full(), true);
});

test('Пока вкладка в фоне, время перехода не идёт', (t) => {
    const page = start(t, ANIMEGO, `https://animego.me${PATH}`);
    page.hide(true);
    page.jump(PATH);
    page.go(300);
    assert.equal(page.cover(), true);
    page.hide(false);
    const frame = page.addFrame();
    page.go(3);
    assert.ok(frame.got.some(m => m.type === 'AG_CLIP_SEEK'));
});

test('Плеер так и не появился: подсказка со временем вместо вечной заставки', (t) => {
    const page = start(t, ANIMEGO, `https://animego.me${PATH}`);
    page.jump(PATH);
    page.go(95);
    assert.equal(page.cover(), false);
    assert.equal(page.note(), true);
});

test('Плеер попросил перезагрузить страницу: переход продолжается после загрузки', async (t) => {
    const page = start(t, ANIMEGO, `https://animego.me${PATH}`);
    page.jump(PATH);
    const frame = page.addFrame();
    page.go(1);
    assert.equal(page.stored(), null);
    await frame.send({ type: 'AG_RELOAD_PAGE' });
    const kept = page.stored();
    assert.equal(JSON.parse(kept).request.time, 600);
    const again = start(t, ANIMEGO, `https://animego.me${PATH}`, kept);
    assert.equal(again.cover(), true);
    assert.equal(again.stored(), null);
});

test('Сайт сменил адрес тайтла: переход работает, а на странице без тайтла нет', (t) => {
    const html = '<h1>Тест</h1><div data-player-anime-id="8522"><div class="video-inside"></div></div>';
    const page = start(t, html, 'https://yummyanime.tv/8522-monolog-farmacevta-3-sezon-n2.html');
    assert.equal(page.jump('/8522-monolog-farmacevta-3-sezon-u1.html').ready, true);
    const home = start(t, '<h1>Каталог</h1>', 'https://yummyanime.tv/');
    assert.equal(home.jump('/8522-monolog-farmacevta-3-sezon-u1.html'), null);
});

test('Озвучка клипа остаётся после перезагрузки кадра: автовыбор её не меняет', async (t) => {
    const html = `<div class="serial-translations-box"><select><option selected>AniLibria.TV</option><option>РуАниме / DEEP</option></select></div>`;
    const load = async (clip) => {
        const w = new JSDOM(html, { url: 'https://kodikplayer.com/season/1', runScripts: 'outside-only' }).window;
        t.after(() => w.close());
        w.eval(read('modules/player/frame/voice.js'));
        if (clip) w.AgFrameVoice.keepForClip(clip);
        w.eval(read('modules/shared/voice-choice.js'));
        await w.AgFrameVoice.start({ getSettings: () => ({ voice_priority_list: ['AniLibria'] }), isKodik: true, player: {}, listsReady: () => true });
        return w.document.querySelector('select').value;
    };
    assert.equal(await load(null), 'AniLibria.TV');
    assert.equal(await load('РуАниме / DEEP'), 'РуАниме / DEEP');
});

test('Страница открыта по ссылке на момент: переход начинается сам, а метка из адреса убирается', async (t) => {
    const page = start(t, ANIMEGO, `https://animego.me${PATH}?from=1#animeplus=1&ep=2&t=600-630&voice=AniDUB`);
    assert.equal(page.cover(), true);
    assert.equal(page.url(), `https://animego.me${PATH}?from=1`);
    page.go(3);
    const frame = page.addFrame();
    for (let i = 0; i < 8; i++) { page.go(0.25); await new Promise(r => setImmediate(r)); }
    const seek = frame.got.find(m => m.type === 'AG_CLIP_SEEK');
    assert.deepEqual([seek.episode, seek.time, seek.end, seek.voice, seek.path], ['2', 600, 630, 'AniDUB', PATH]);
});

test('Обычный якорь страницы перехода не запускает и остаётся на месте', (t) => {
    const page = start(t, ANIMEGO, `https://animego.me${PATH}#comments`);
    assert.equal(page.cover(), false);
    assert.equal(page.url(), `https://animego.me${PATH}#comments`);
});

test('Озвучка из списка самого сайта переключается до перемотки, и нажатие, которое сайт пропустил, повторяется', async (t) => {
    const page = start(t, ANIMEGO, `https://animego.me${PATH}#animeplus=1&ep=2&t=600-630&voice=AnimeVost`);
    const picks = [];
    page.provider.getShellSite = async () => ({ voices: [{ index: 0, title: 'AniDUB', selected: picks.length < 2 }, { index: 1, title: 'AnimeVost', selected: picks.length >= 2 }] });
    page.provider.shellPick = async (kind, index) => { picks.push([kind, index]); };
    const frame = page.addFrame();
    const run = async (seconds) => { for (let i = 0; i < seconds * 4; i++) { page.go(0.25); await new Promise(r => setImmediate(r)); } };
    const seeks = () => frame.got.filter(m => m.type === 'AG_CLIP_SEEK').length;
    await run(3);
    assert.deepEqual(picks, [['voices', 1]]);
    assert.equal(seeks(), 0);
    await run(8);
    assert.deepEqual(picks, [['voices', 1], ['voices', 1]]);
    assert.ok(seeks() > 0);
});

test('Нужной озвучки на сайте нет: момент открывается с той, что есть', async (t) => {
    const page = start(t, ANIMEGO, `https://animego.me${PATH}#animeplus=1&ep=2&t=600&voice=NoSuch`);
    const frame = page.addFrame();
    for (let i = 0; i < 16; i++) { page.go(0.25); await new Promise(r => setImmediate(r)); }
    assert.ok(frame.got.some(m => m.type === 'AG_CLIP_SEEK'));
});
