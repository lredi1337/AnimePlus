// Таймер сна: после выбранного числа серий следующая не включается (modules/player/frame/sleep.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { read, loadPlayerFrame } = require('./helpers');

const tick = (ms = 30) => new Promise(r => setTimeout(r, ms));
const HOUR = 3600 * 1000;

function memoryStorage(data = {}) {
    return {
        data,
        get: async () => structuredClone(data),
        set: async (patch) => { Object.assign(data, structuredClone(patch)); }
    };
}

function loadSleep() {
    const sandbox = {};
    new Function('globalThis', read('modules/player/frame/sleep.js'))(sandbox);
    return sandbox.AgFrameSleep;
}

async function timer(data) {
    let clock = 1000 * HOUR;
    const storage = memoryStorage(data);
    const sleep = loadSleep().create({ storage, now: () => clock });
    await sleep.ready;
    return { sleep, storage, wait: (ms) => { clock += ms; }, now: () => clock };
}

const EPISODE = 23 * 60 * 1000;

test('выключенный таймер ничего не останавливает', async () => {
    const { sleep } = await timer();
    assert.equal(sleep.left(), 0);
    assert.equal(sleep.due(), false);
    assert.deepEqual(sleep.episodeEnded(), { stop: false, first: false });
});

test('«2 серии»: после первой переход идёт, после второй нет, и таймер выключается', async () => {
    const { sleep, wait } = await timer();
    await sleep.set(2);
    assert.equal(sleep.due(), false);
    assert.equal(sleep.episodeEnded().stop, false);
    assert.equal(sleep.left(), 1);
    wait(EPISODE);
    assert.equal(sleep.due(), true);
    assert.deepEqual(sleep.episodeEnded(), { stop: true, first: true });
    assert.equal(sleep.left(), 0);
});

test('конец одной серии, пришедший дважды, считается один раз', async () => {
    const { sleep, wait } = await timer();
    await sleep.set(2);
    sleep.episodeEnded();
    assert.equal(sleep.due(), false, 'доигрывающее видео прошлой серии не останавливаем');
    assert.equal(sleep.episodeEnded().stop, false);
    assert.equal(sleep.left(), 1);
    wait(EPISODE);
    sleep.episodeEnded();
    assert.deepEqual(sleep.episodeEnded(), { stop: true, first: false });
    assert.equal(sleep.due(), true);
});

test('длинный таймер не забывается, пока серии идут: двадцать серий дольше шести часов', async () => {
    const { sleep, wait } = await timer();
    await sleep.set(20);
    for (let i = 0; i < 19; i++) {
        wait(EPISODE);
        assert.equal(sleep.episodeEnded().stop, false);
    }
    assert.equal(sleep.left(), 1);
    wait(EPISODE);
    assert.equal(sleep.episodeEnded().stop, true);
});

test('следующая серия, досмотренная через двадцать секунд после первой, считается', async () => {
    const { sleep, wait } = await timer();
    await sleep.set(2);
    sleep.episodeEnded();
    wait(20000);
    assert.equal(sleep.due(), true);
    assert.equal(sleep.episodeEnded().stop, true);
});

test('таймер переживает новый кадр плеера, но не следующий вечер', async () => {
    const first = await timer();
    await first.sleep.set(3);
    const next = await timer(first.storage.data);
    assert.equal(next.sleep.left(), 3);
    next.wait(7 * HOUR);
    assert.equal(next.sleep.left(), 0);
    assert.equal(next.sleep.episodeEnded().stop, false);
});

// ---------- Настоящий кадр Kodik ----------

async function startKodik(store) {
    const dom = new JSDOM('<!doctype html><iframe></iframe>', { url: 'https://yummyanime.tv/8522-x.html', runScripts: 'outside-only', pretendToBeVisual: true });
    const frame = dom.window.document.querySelector('iframe').contentWindow;
    const items = [1, 2, 3, 4, 5].map(n => `<div class="item${n === 3 ? ' selected' : ''}"><span>${n} серия</span></div>`).join('');
    frame.document.body.innerHTML = `<video></video><div class="serial-panel"><div class="serial-series-box"><div class="dropdown-content">${items}</div></div></div>`;
    const storage = memoryStorage({ ag_settings: { auto_select_voice: false }, ...store });
    frame.chrome = {
        runtime: { id: 'test', getURL: (p) => p, sendMessage() {}, onMessage: { addListener() {} } },
        storage: { local: storage, onChanged: { addListener() {} } }
    };
    const clicked = [];
    frame.document.addEventListener('click', (e) => {
        const item = e.target.closest('.item');
        if (item) clicked.push(item.textContent.trim());
    }, true);
    const video = frame.document.querySelector('video');
    Object.defineProperty(video, 'currentTime', { value: 1420, configurable: true, writable: true });
    Object.defineProperty(video, 'duration', { value: 1420, configurable: true });
    loadPlayerFrame(frame);
    await tick(150);
    frame.document.body.appendChild(frame.document.createElement('span'));
    await tick(50);
    return { dom, frame, video, clicked, storage };
}

test('Kodik: на последней по таймеру серии следующая не включается', async () => {
    const env = await startKodik({ ag_sleep: { left: 1, at: Date.now() } });
    env.video.dispatchEvent(new env.frame.Event('ended'));
    await tick();
    assert.deepEqual(env.clicked, []);
    assert.equal(env.storage.data.ag_sleep.left, 0);
    env.dom.window.close();
});

test('Kodik: пока серии по таймеру остались, следующая включается как обычно', async () => {
    const env = await startKodik({ ag_sleep: { left: 2, at: Date.now() } });
    env.video.dispatchEvent(new env.frame.Event('ended'));
    await tick();
    assert.deepEqual(env.clicked, ['4 серия']);
    assert.equal(env.storage.data.ag_sleep.left, 1);
    env.dom.window.close();
});

test('Kodik: перед самым концом последней серии видео встаёт на паузу, чтобы сайт не увёл дальше', async () => {
    const env = await startKodik({ ag_sleep: { left: 1, at: Date.now() } });
    let paused = 0;
    Object.defineProperty(env.video, 'paused', { value: false, configurable: true });
    env.video.pause = () => { paused++; };
    // События времени идут раз в четверть секунды: последнее перед концом бывает и за секунду до него
    env.video.currentTime = 1419.2;
    env.video.dispatchEvent(new env.frame.Event('timeupdate'));
    await tick();
    assert.equal(paused, 1);
    assert.equal(env.storage.data.ag_sleep.left, 0);
    assert.deepEqual(env.clicked, []);
    env.dom.window.close();
});

// ---------- Настройки в плеере ----------

function mountShell({ autoNext = true, left = 0 } = {}) {
    const dom = new JSDOM('<!doctype html><body class="active-player"><div class="fp-player"><video class="fp-engine"></video></div></body>',
        { url: 'https://kodikplayer.com/seria/1/a/720p', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    w.chrome = { storage: { local: { get: async () => ({}), set: async () => {} } } };
    for (const file of ['modules/player/adapters.js', 'modules/player/shell-view.js', 'modules/player/shell.js']) w.eval(read(file));
    const picked = [];
    let value = left;
    const shell = w.AgPlayerShell.create({
        getSettings: () => ({ autoNext }), patchSettings: async () => {}, getTimings: () => ({ op: { start: 0, end: 0 }, ed: { start: 0, end: 0 } }),
        nav() {}, toggleFs() {}, onVoicePicked() {},
        sleep: { left: () => value, set: (n) => { value = n; picked.push(n); } }
    });
    const root = w.document.getElementById('ag-shell').shadowRoot;
    root.querySelector('[data-act="settings"]').click();
    const row = () => root.querySelector('.panel [data-screen="sleep"]');
    const menu = row()?.querySelector('.meta').textContent;
    row()?.click();
    const box = () => root.querySelector('.panel .sleep');
    const button = (label) => box() && [...box().querySelectorAll('button')].find(b => b.getAttribute('aria-label') === label);
    const shown = () => box().querySelector('.sleep-value').textContent;
    return { dom, shell, root, box, button, shown, picked, menu };
}

test('в настройках плеера можно выставить любое число серий, не теряя места в панели', () => {
    const env = mountShell();
    const off = env.button('Выключить таймер'), more = env.button('На серию больше'), less = env.button('На серию меньше');
    assert.equal(env.menu, 'Выкл');
    assert.equal(off.hidden, true);
    assert.equal(less.disabled, true);
    assert.equal(env.shown(), 'Выкл');
    more.click();
    assert.equal(env.shown(), '1 серия');
    for (let i = 0; i < 5; i++) more.click();
    assert.equal(env.shown(), '6 серий');
    assert.equal(env.picked.at(-1), 6);
    assert.equal(off.hidden, false);
    // Панель не перерисовывается: кнопка остаётся под мышью, и по ней можно нажимать дальше
    assert.equal(env.button('На серию больше'), more);
    less.click();
    assert.equal(env.shown(), '5 серий');
    less.click();
    assert.equal(env.shown(), '4 серии');
    off.click();
    assert.equal(env.picked.at(-1), 0);
    assert.equal(env.shown(), 'Выкл');
    env.shell.destroy();
    env.dom.window.close();
});

test('выбранное раньше число показывается при открытии настроек, двадцать одна серия склоняется верно', () => {
    const env = mountShell({ left: 21 });
    assert.equal(env.shown(), '21 серия');
    env.shell.destroy();
    env.dom.window.close();
});

test('без автоперехода таймер не нужен и не показывается', () => {
    const env = mountShell({ autoNext: false });
    assert.equal(env.box(), null);
    env.shell.destroy();
    env.dom.window.close();
});
