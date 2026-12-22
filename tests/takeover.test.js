// Смена плеера: новый плеер занимает место прежнего (modules/player/frame/takeover.js)
const test = require('node:test');
const assert = require('node:assert/strict');

// Часы теста идут по полсекунды: за один большой шаг Date сразу показал бы конец
const run = (t, ms) => { for (let i = 0; i < ms; i += 500) t.mock.timers.tick(500); };

test('Реклама длиннее 45 секунд не отменяет место, громкость и запуск серии', t => {
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
    let onMessage;
    const old = globalThis.window;
    globalThis.window = { focus() {}, addEventListener: (type, fn) => { onMessage = fn; } };
    t.after(() => { globalThis.window = old; });
    require('../modules/player/frame/takeover');

    let ad = 'playing';
    let volume = 1;
    const video = { duration: 1420, currentTime: 0, volume: 1, paused: true, seeking: false, readyState: 4, muted: false,
        play() { this.paused = false; return Promise.resolve(); } };
    const takeover = globalThis.AgFrameTakeover.create({
        player: { read: () => [], video: () => video, adState: () => ad, listsStable: () => true, started: () => true, start() {} },
        link: { isParentSiteOrigin: () => true },
        sound: { volume: () => volume, setVolume: (value) => { volume = value; }, muteUntilAction() {} },
        getSettings: () => ({}), listsReady: () => true, setPendingSeek() {}, minEpisodeSec: 60
    });
    onMessage({ origin: '', data: { type: 'AG_HANDOFF', episode: null, time: 500, volume: 0.4, play: true } });

    run(t, 90000);
    assert.equal(takeover.takingOver(), true);
    ad = 'none';
    run(t, 3000);
    assert.equal(video.volume, 0.4);
    assert.equal(video.currentTime, 500);
    assert.equal(video.paused, false);
    assert.equal(takeover.takingOver(), false);
});

test('Плеер сменился сам, без нажатия: реклама, которой браузер не разрешил звук, идёт без звука', async () => {
    const { JSDOM } = require('jsdom');
    const w = new JSDOM('<body><video class="ad-module-player"></video></body>', { runScripts: 'outside-only' }).window;
    w.eval(require('node:fs').readFileSync(require.resolve('../modules/player/adapters.js'), 'utf8'));
    const ad = w.document.querySelector('video');
    let paused = true;
    Object.defineProperties(ad, { paused: { get: () => paused }, readyState: { value: 4 } });
    ad.play = async () => {
        if (!ad.muted) throw Object.assign(new Error(), { name: 'NotAllowedError' });
        paused = false;
    };
    const cvh = w.AgPlayerAdapters.byHost('player.cdnvideohub.com');
    await cvh.resumeAd();
    assert.equal(paused, false);
    assert.equal(ad.muted, true);
    w.close();
});

test('Если плеер так и не показал серию, ожидание заканчивается', t => {
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
    let onMessage;
    const old = globalThis.window;
    globalThis.window = { focus() {}, addEventListener: (type, fn) => { onMessage = fn; } };
    t.after(() => { globalThis.window = old; });
    require('../modules/player/frame/takeover');
    for (const ad of ['none', 'visible']) {
        const takeover = globalThis.AgFrameTakeover.create({
            player: { read: () => [], video: () => (ad === 'none' ? null : { duration: 1420, currentTime: 500 }), adState: () => ad, listsStable: () => true, started: () => false, start() {} },
            link: { isParentSiteOrigin: () => true },
            sound: { volume: () => 1, setVolume() {}, muteUntilAction() {} },
            getSettings: () => ({}), listsReady: () => true, setPendingSeek() {}, minEpisodeSec: 60
        });
        onMessage({ origin: '', data: { type: 'AG_HANDOFF', episode: null, time: 500, play: true } });
        run(t, 6 * 60000);
        assert.equal(takeover.takingOver(), false, ad);
    }
});
