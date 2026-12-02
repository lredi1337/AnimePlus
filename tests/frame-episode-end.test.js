// Конец серии в кадре плеера (modules/player/frame/episode-end.js): конец рекламы не переключает серию
const test = require('node:test');
const assert = require('node:assert/strict');
const { read } = require('./helpers');

function load() {
    const sandbox = {};
    new Function('globalThis', read('modules/player/frame/episode-end.js'))(sandbox);
    return sandbox.AgFrameEpisodeEnd;
}

const video = (currentTime, duration, ended = false) => ({ currentTime, duration, ended });

function mount({ main, ad = 'none' }) {
    let clock = 100000;
    const player = { ad, main, video: () => player.main, adState: () => player.ad };
    const guard = load().create({ player, minEpisodeSec: 60, now: () => clock });
    return { player, guard, wait: (ms) => { clock += ms; } };
}

test('серия, досмотренная до конца, заканчивается', () => {
    const main = video(1420, 1420, true);
    const { guard } = mount({ main });
    assert.equal(guard.isEpisodeEnd(main), true);
});

test('короткая реклама в том же видео концом серии не считается', () => {
    const main = video(30, 30, true);
    const { guard } = mount({ main });
    assert.equal(guard.isEpisodeEnd(main), false);
});

test('реклама длиннее минуты в отдельном видео не заканчивает серию', () => {
    const main = video(0, 1420);
    const ad = video(90, 90, true);
    const { guard } = mount({ main });
    assert.equal(guard.isEpisodeEnd(ad), false);
});

test('реклама посреди серии: серия стоит на месте, её конец не наступил', () => {
    const main = video(700, 1420);
    const ad = video(95, 95, true);
    const { guard } = mount({ main });
    assert.equal(guard.isEpisodeEnd(ad), false);
});

test('служебное видео Kodik сообщает конец, когда серия и правда дошла до конца', () => {
    const main = video(1419.5, 1420);
    const service = video(1420, 1420, true);
    const { guard } = mount({ main });
    assert.equal(guard.isEpisodeEnd(service), true);
});

test('пока плеер показывает рекламу, конец видео не конец серии', () => {
    const main = video(120, 120, true);
    const { guard } = mount({ main, ad: 'playing' });
    assert.equal(guard.isEpisodeEnd(main), false);
});

test('реклама только что кончилась: её конец не принимается за конец серии', () => {
    const main = video(120, 120, true);
    const { player, guard, wait } = mount({ main, ad: 'playing' });
    guard.check();
    player.ad = 'none';
    wait(1000);
    assert.equal(guard.isEpisodeEnd(main), false);
    wait(guard.AD_GRACE_MS);
    assert.equal(guard.isEpisodeEnd(main), true);
});

test('нет данных о длине: переключать не на что опереться', () => {
    const main = video(0, NaN, true);
    const { guard } = mount({ main });
    assert.equal(guard.isEpisodeEnd(main), false);
    assert.equal(guard.isEpisodeEnd(null), false);
});

// Весь кадр Kodik: рекламный ролик лежит в разметке раньше серии, конец ролика раньше уводил на следующую серию
const { JSDOM } = require('jsdom');
const { loadPlayerFrame } = require('./helpers');

async function startKodikWithAd() {
    const dom = new JSDOM('<!doctype html><iframe></iframe>', { url: 'https://yummyanime.tv/8522-x.html', runScripts: 'outside-only', pretendToBeVisual: true });
    const frame = dom.window.document.querySelector('iframe').contentWindow;
    const options = [1, 2, 3, 4, 5].map(n => `<option value="${n}"${n === 3 ? ' selected' : ''}>${n} серия</option>`).join('');
    const items = [1, 2, 3, 4, 5].map(n => `<div class="item${n === 3 ? ' selected' : ''}"><div class="inner-item"><span>${n} серия</span></div></div>`).join('');
    frame.document.body.innerHTML = `<div class="creative-player"><video class="ad"></video></div><video class="fp-engine"></video>
        <div class="serial-panel"><div class="serial-series-box"><select>${options}</select><div class="dropdown"><div class="dropdown-content">${items}</div></div></div>
        <div class="serial-next-button"></div></div>`;
    const toTop = [];
    dom.window.addEventListener('message', (e) => { if (e.data && e.data.type) toTop.push(e.data); });
    frame.chrome = {
        runtime: { id: 'test', getURL: (p) => p, sendMessage() {}, onMessage: { addListener() {} } },
        storage: { local: { get: async () => ({ ag_settings: { auto_select_voice: false } }), set: async () => {} }, onChanged: { addListener() {} } }
    };
    const clicked = [];
    frame.document.addEventListener('click', (e) => {
        const item = e.target.closest('.item');
        if (item) clicked.push(item.textContent.trim());
        if (e.target.closest('.serial-next-button')) clicked.push('next-button');
    }, true);
    const set = (v, currentTime, duration) => {
        Object.defineProperty(v, 'currentTime', { value: currentTime, configurable: true, writable: true });
        Object.defineProperty(v, 'duration', { value: duration, configurable: true });
    };
    const ad = frame.document.querySelector('video.ad');
    const main = frame.document.querySelector('video.fp-engine');
    set(main, 0, 1420);
    set(ad, 90, 90);
    loadPlayerFrame(frame);
    await new Promise(r => setTimeout(r, 150));
    // Наблюдатель за плеером привязывает видео при изменении разметки
    frame.document.body.appendChild(frame.document.createElement('span'));
    await new Promise(r => setTimeout(r, 50));
    const switched = () => clicked.length > 0 || toTop.some(m => m.type === 'AG_NAV' || m.type === 'AG_EPISODE_END');
    return { dom, frame, ad, main, set, switched };
}

test('Kodik: конец рекламного ролика не переключает серию, конец самой серии переключает', async () => {
    const { dom, frame, ad, main, set, switched } = await startKodikWithAd();
    ad.dispatchEvent(new frame.Event('ended'));
    assert.equal(switched(), false, 'серия ещё не началась, а плеер уже ушёл дальше');
    await new Promise(r => setTimeout(r, 3100));
    set(main, 1420, 1420);
    main.dispatchEvent(new frame.Event('ended'));
    assert.equal(switched(), true, 'досмотренная серия должна переключиться');
    dom.window.close();
});
