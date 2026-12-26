// Скриншот кадра: уходит в «Мои клипы» с таймингом, как клип (modules/player/frame/snapshot.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { read, loadPlayerFrame } = require('./helpers');

function mount({ tainted = false, answer = { success: true, place: 'folder' } } = {}) {
    const { window: w } = new JSDOM('<video></video>', { url: 'https://kodikplayer.com/seria/1/a/720p', runScripts: 'outside-only' });
    const drawn = [], saved = [], notes = [], downloads = [];
    w.HTMLCanvasElement.prototype.getContext = () => ({ drawImage: (...args) => drawn.push(args) });
    w.HTMLCanvasElement.prototype.toDataURL = function () {
        if (tainted) throw new w.DOMException('Tainted canvases may not be exported.', 'SecurityError');
        return 'data:image/png;base64,UE5H';
    };
    w.HTMLAnchorElement.prototype.click = function () { downloads.push(this.download); };
    w.eval(read('modules/player/frame/snapshot.js'));
    const shot = w.AgFrameSnapshot.create({
        save: async (payload) => { saved.push({ ...payload }); if (!answer) throw new Error('Extension context invalidated'); return answer; },
        note: (text) => notes.push(text)
    });
    const video = w.document.querySelector('video');
    Object.defineProperty(video, 'videoWidth', { value: 1920, configurable: true });
    Object.defineProperty(video, 'videoHeight', { value: 1080 });
    Object.defineProperty(video, 'currentTime', { value: 754.6 });
    return { shot, video, drawn, saved, notes, downloads };
}

test('кадр в полном размере уходит в «Мои клипы» с таймингом, а не в «Загрузки»', async () => {
    const env = mount();
    assert.equal(await env.shot.take(env.video), true);
    assert.deepEqual(env.drawn[0].slice(1), [0, 0, 1920, 1080]);
    assert.deepEqual(env.saved, [{ data: 'UE5H', time: 754.6 }]);
    assert.deepEqual(env.downloads, []);
    assert.equal(env.notes.at(-1), 'Скриншот сохранён в «Моих клипах»');
});

test('место хранения ещё не выбрано или папка недоступна: зритель знает, куда зайти', async () => {
    const env = mount({ answer: { success: true, place: 'waiting' } });
    await env.shot.take(env.video);
    assert.match(env.notes.at(-1), /Откройте «Мои клипы»/);
});

test('сохранить не вышло: об этом сказано', async () => {
    for (const answer of [{ success: false }, null]) {
        const env = mount({ answer });
        assert.equal(await env.shot.take(env.video), false);
        assert.equal(env.notes.at(-1), 'Не получилось сохранить скриншот');
    }
});

test('плеер не отдаёт картинку: зритель это видит, ничего не сохраняется', async () => {
    const env = mount({ tainted: true });
    assert.equal(await env.shot.take(env.video), false);
    assert.deepEqual(env.saved, []);
    assert.equal(env.notes.at(-1), 'Этот плеер не даёт снять кадр');
});

test('серия ещё не пошла: снимать нечего', async () => {
    const env = mount();
    Object.defineProperty(env.video, 'videoWidth', { value: 0 });
    assert.equal(await env.shot.take(env.video), false);
    assert.equal(env.notes.at(-1), 'Дождитесь начала серии');
});

test('клавиша C в кадре плеера снимает кадр', async () => {
    const dom = new JSDOM('<!doctype html><iframe></iframe>', { url: 'https://yummyanime.tv/8522-x.html', runScripts: 'outside-only', pretendToBeVisual: true });
    const frame = dom.window.document.querySelector('iframe').contentWindow;
    frame.document.body.innerHTML = '<video></video>';
    frame.chrome = {
        runtime: { id: 'test', getURL: (p) => p, sendMessage() {}, onMessage: { addListener() {} } },
        storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } }
    };
    loadPlayerFrame(frame);
    await new Promise(r => setTimeout(r, 150));
    const taken = [];
    frame.AgFrameSnapshot.current.take = async (v) => { taken.push(v.tagName); return true; };
    frame.document.dispatchEvent(new frame.KeyboardEvent('keydown', { key: 'с', code: 'KeyC', bubbles: true }));
    assert.deepEqual(taken, ['VIDEO']);
    dom.window.close();
});
