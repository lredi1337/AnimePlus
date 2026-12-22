// Клип на всех плеерах: MPEG-TS (Kodik, Parlorate), обычный MP4 (AnimeVost), куски по токену (Alloha), DASH с общими настройками в trex (CVH).
// Образцы в tests/fixtures/clip: 12 секунд, 66x50, 12 кадров/с, ключевой кадр каждые 2 с, B-кадры. Кадр в кадр формат сверяет tools/stand/clips.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('../modules/audio/lookahead');
require('../modules/player/clip-remux');
require('../modules/player/clip-mp4');
require('../moments/trim');

const sample = (name) => fs.readFileSync(path.join(__dirname, 'fixtures/clip', name));
const signal = () => new AbortController().signal;
const near = (a, b, limit = 0.09) => assert.ok(Math.abs(a - b) < limit, `${a} вместо ${b}`);

/** Страница плеера: seen — запросы от старых к новым, answer(url, range) — ответ сервера */
function page(t, seen, answer) {
    const asked = [];
    asked.options = [];
    t.mock.method(performance, 'getEntriesByType', () => seen.map(name => ({ name })));
    t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
        const { headers } = options;
        asked.push(url);
        asked.options.push(options);
        const { body = '', status = 200, at = url } = answer(url, headers && headers.Range);
        const res = new Response(body, { status });
        Object.defineProperty(res, 'url', { value: at });
        return res;
    });
    return asked;
}
const playlist = (names, dur = 2) => `#EXTM3U\n${names.map(n => `#EXTINF:${dur},\n${n}`).join('\n')}\n#EXT-X-ENDLIST`;
const TS = ['s0.ts', 'list1.ts', 'list2.ts', 'list3.ts', 's4.ts', 's5.ts'];

test('Kodik: плейлист с редиректом и куски TS превращаются в клип', async t => {
    const asked = page(t, ['https://cdn.test/ab/360.mp4:hls:manifest.m3u8', 'https://one.cdn.test/ab/list2.ts'], (url) => (url.endsWith('.m3u8')
        ? { body: playlist(TS.map(n => `./${n}`)), at: 'https://two.cdn.test/ab/360.mp4:hls:manifest.m3u8' }
        : { body: sample(path.basename(url)) }));
    const r = await globalThis.AgClipMp4.prepare({ currentSrc: 'blob:x', duration: 12 }, 2.5, 7.5, signal(), () => {});
    assert.deepEqual(asked.slice(1), [1, 2, 3].map(i => `https://two.cdn.test/ab/list${i}.ts`));
    assert.deepEqual([r.start, r.end], [2, 8]);
    // Aksor без Referer отвечает 403, а cookies серверу видео не нужны
    assert.ok(asked.options.every(o => o.referrerPolicy === undefined && o.credentials === 'omit'));
    const { video, audio } = globalThis.ClipTrim.parse(await r.file.arrayBuffer());
    assert.equal(video.samples.length, 72);
    assert.equal(video.samples.filter(s => s.key).length, 3);
    assert.deepEqual([video.entry[33], video.entry[35]], [66, 50]);
    const shown = video.samples.map(s => s.time).sort((a, b) => a - b);
    near(shown[0], 0, 0.001);
    shown.forEach((x, i) => near(x, i / 12, 0.002));
    near(audio.samples[0].time, 0, 0.03);
    near(audio.samples.at(-1).time, 6, 0.25);
});

test('Kodik: прошлая серия на том же сервере не попадает в клип', async t => {
    const asked = page(t, ['https://cdn.test/old/m.m3u8', 'https://one.test/old/list1.ts', 'https://cdn.test/new/m.m3u8', 'https://one.test/new/list1.ts'], (url) => {
        if (url.endsWith('.ts')) return { body: sample(path.basename(url)) };
        // Плейлист прошлой серии случайно ведёт на тот же сервер, нынешней — на другой
        return { body: playlist(TS), at: url.includes('/old/') ? 'https://one.test/old/m.m3u8' : 'https://two.test/new/m.m3u8' };
    });
    await globalThis.AgClipMp4.prepare({ currentSrc: 'blob:x', duration: 12 }, 2.5, 5.5, signal(), () => {});
    assert.ok(asked.filter(u => u.endsWith('.ts')).every(u => u.includes('/new/')), asked.join(' '));
});

test('Parlorate: новый токен в адресах не мешает узнать качество, которое смотрит зритель', async t => {
    const list = (q) => `https://c.test/s/VtUFjJgyVYPXNzYaJytZuw/1797933181/29/${q}/index.m3u8`;
    const asked = page(t, [list(360), list(1080), 'https://s8.test/s/AAAAAAAAAAAAAAAAAAAAAA/1797933183/29/1080/list1.ts'], (url) => {
        if (url.endsWith('.ts')) return { body: sample(path.basename(url)) };
        const q = url.split('/').at(-2);
        return { body: playlist(TS.map(n => `https://s8.test/s/BBBBBBBBBBBBBBBBBBBBBB/1797933196/29/${q}/${n}`)) };
    });
    await globalThis.AgClipMp4.prepare({ currentSrc: 'blob:x', duration: 12 }, 2.5, 5.5, signal(), () => {});
    assert.ok(asked.filter(u => u.endsWith('.ts')).every(u => u.includes('/1080/')));
});

test('Alloha: сервер не отдаёт чужое, клип собирается из загруженного вокруг места просмотра', async t => {
    const names = Array.from({ length: 6 }, (_, i) => `list${i}.ts`);
    const cached = new Set(['list1.ts', 'list2.ts', 'list3.ts']);
    const answer = (url) => {
        const name = path.basename(url);
        if (name === 'm.m3u8') return { body: playlist(names) };
        return cached.has(name) ? { body: sample(name) } : { status: 403 };
    };
    page(t, ['https://a.test/m.m3u8', 'https://a.test/list2.ts'], answer);
    const video = { currentSrc: 'blob:x', duration: 12, currentTime: 5 };
    const r = await globalThis.AgClipMp4.prepare(video, 0, 12, signal(), () => {});
    assert.deepEqual([r.start, r.end, r.partial], [2, 8, true]);
    // Загруженного слишком мало или место просмотра не загружено: просим досмотреть сцену
    await assert.rejects(globalThis.AgClipMp4.prepare({ ...video, currentTime: 11 }, 0, 12, signal(), () => {}), /denied/);
    cached.delete('list3.ts');
    await assert.rejects(globalThis.AgClipMp4.prepare(video, 0, 12, signal(), () => {}), /denied/);
});

test('AnimeVost: из обычного MP4 качается только нужный участок, реклама другой длины пропускается', async t => {
    const file = sample('episode.mp4');
    let loaded = 0;
    const answer = (url, range) => {
        if (url.includes('ad.mp4')) return { status: 404 };
        const [, from, to] = range.match(/(\d+)-(\d+)/).map(Number);
        const body = file.subarray(from, to + 1);
        loaded += body.length;
        return { body, status: 206 };
    };
    page(t, ['https://hd1.test/720/1.mp4?wsn=1', 'https://ads.test/ad.mp4'], answer);
    const r = await globalThis.AgClipMp4.prepare({ currentSrc: 'blob:x', duration: 12 }, 4.5, 7.5, signal(), () => {});
    near(r.start, 4, 0.001);
    assert.ok(r.end >= 7.5 && r.end < 8.1);
    const { video, audio } = globalThis.ClipTrim.parse(await r.file.arrayBuffer());
    assert.ok(video.samples[0].key);
    const shown = video.samples.map(s => s.time).sort((a, b) => a - b);
    shown.forEach((x, i) => near(x, i / 12, 0.002));
    near(audio.samples[0].time, 0, 0.03);
    assert.ok(loaded > 0);
});

test('Сервер без диапазонов не заставляет качать всю серию', async t => {
    page(t, ['https://hd1.test/1.mp4'], () => ({ body: sample('episode.mp4'), status: 200 }));
    await assert.rejects(globalThis.AgClipMp4.prepare({ currentSrc: 'blob:x', duration: 12 }, 4, 8, signal(), () => {}), /network/);
});

test('CVH: длительность и признак ключевого кадра берутся из trex, если фрагмент их не указал', async t => {
    page(t, ['https://a.test/m.m3u8', 'https://a.test/list1.ts'], (url) => (url.endsWith('m3u8') ? { body: playlist(TS) } : { body: sample(path.basename(url)) }));
    const r = await globalThis.AgClipMp4.prepare({ currentSrc: 'blob:x', duration: 12 }, 2.5, 3.5, signal(), () => {});
    const buffer = await r.file.arrayBuffer();
    const view = new DataView(buffer);
    const text = new TextDecoder('latin1').decode(buffer);
    const trex = text.indexOf('trex');
    view.setUint32(trex + 16, 7500);
    view.setUint32(trex + 24, 0x10000);
    // Первый trun видео: убираем из строк длительность и признаки, оставляем размер и сдвиг показа
    const run = text.indexOf('trun');
    const count = view.getUint32(run + 8);
    const rows = Array.from({ length: count }, (_, i) => [view.getUint32(run + 20 + i * 16), view.getUint32(run + 28 + i * 16)]);
    view.setUint32(run + 4, 0x1000a05);
    view.setUint32(run + 16, 0x2000000);
    rows.flat().forEach((x, i) => view.setUint32(run + 20 + i * 4, x));
    const { video } = globalThis.ClipTrim.parse(buffer);
    assert.deepEqual(video.samples.slice(0, 3).map(s => [s.duration, s.key]), [[7500, true], [7500, false], [7500, false]]);
});
