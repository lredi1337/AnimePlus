// Анализ заранее: разбор манифестов настоящих плееров и звук из контейнера TS
const { test } = require('node:test');
const assert = require('node:assert');
const ahead = require('../modules/audio/lookahead.js');

const KODIK_MEDIA = `#EXTM3U
#EXT-X-TARGETDURATION:6
#EXT-X-VERSION:3
#EXTINF:6.000,
./360.mp4:hls:seg-1-v1-a1.ts
#EXTINF:6.000,
./360.mp4:hls:seg-2-v1-a1.ts
#EXTINF:3.500,
./360.mp4:hls:seg-3-v1-a1.ts
#EXT-X-ENDLIST`;

const ALLOHA_MEDIA = `#EXTM3U
#EXT-X-MAP:URI="init-c1-f1-v1-a1.mp4"
#EXTINF:6.000,
seg-1-f1-v1-a1.m4s
#EXTINF:6.000,
seg-2-f1-v1-a1.m4s`;

const AKSOR_MPD = `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011"><Period>
<AdaptationSet contentType="video"><Representation id="0" bandwidth="1253647" codecs="avc1.4d4028"/><SegmentTemplate timescale="12800" initialization="init-stream$RepresentationID$.m4s" media="chunk-stream$RepresentationID$-$Number%05d$.m4s" startNumber="1"><SegmentTimeline><S t="0" d="64000" r="9"/></SegmentTimeline></SegmentTemplate></AdaptationSet>
<AdaptationSet contentType="audio"><Representation id="1" bandwidth="161783" codecs="mp4a.40.2"/><SegmentTemplate timescale="48000" initialization="init-stream$RepresentationID$.m4s" media="chunk-stream$RepresentationID$-$Number%05d$.m4s" startNumber="1">
<SegmentTimeline><S t="0" d="719872"/><S d="720000" r="1"/></SegmentTimeline></SegmentTemplate></AdaptationSet></Period></MPD>`;

test('адрес манифеста узнаётся, сегменты и прочие файлы нет', () => {
    assert.ok(ahead.isManifestUrl('https://cdn/useruploads/x:1/360.mp4:hls:manifest.m3u8'));
    assert.ok(ahead.isManifestUrl('https://cdn/a/1080.mpd'));
    assert.ok(ahead.isManifestUrl('https://cdn/index.m3u8?x=1'));
    assert.ok(!ahead.isManifestUrl('https://cdn/seg-1.ts'));
    assert.ok(!ahead.isManifestUrl('https://cdn/chunk.m4s'));
});

test('из вариантов качества берётся самый лёгкий', () => {
    const master = `#EXTM3U
#EXT-X-STREAM-INF:RESOLUTION=1920x1080,BANDWIDTH=1986000
https://s/1080/index.m3u8
#EXT-X-STREAM-INF:RESOLUTION=640x360,BANDWIDTH=400000
https://s/360/index.m3u8
#EXT-X-STREAM-INF:RESOLUTION=1280x720,BANDWIDTH=1096000
720/index.m3u8`;
    assert.strictEqual(ahead.pickLightest(master, 'https://s/index.m3u8'), 'https://s/360/index.m3u8');
});

test('плейлист Kodik: адреса с двоеточием и время каждого куска', () => {
    const base = 'https://cdn/useruploads/u/hash:1/360.mp4:hls:manifest.m3u8';
    const m = ahead.parseMedia(KODIK_MEDIA, base);
    assert.strictEqual(m.segments.length, 3);
    assert.strictEqual(m.segments[0].url, 'https://cdn/useruploads/u/hash:1/360.mp4:hls:seg-1-v1-a1.ts');
    assert.strictEqual(m.segments[2].at, 12);
    assert.strictEqual(m.total, 15.5);
    assert.strictEqual(m.init, null);
});

test('плейлист Alloha: начальный сегмент и адреса только со звуком', () => {
    const m = ahead.parseMedia(ALLOHA_MEDIA, 'https://cdn/0/x/index-f1-v1-a1.m3u8');
    assert.strictEqual(m.init, 'https://cdn/0/x/init-c1-f1-v1-a1.mp4');
    assert.strictEqual(ahead.audioOnlyUrl(m.segments[0].url), 'https://cdn/0/x/seg-1-f1-a1.m4s');
    assert.strictEqual(ahead.audioOnlyUrl(m.init), 'https://cdn/0/x/init-c1-f1-a1.mp4');
    // Kodik только со звуком не отдаёт: такой адрес не строим
    assert.strictEqual(ahead.audioOnlyUrl('https://cdn/360.mp4:hls:seg-1-v1-a1.ts'), null);
});

test('манифест Aksor: берётся звук, а не видео', () => {
    const d = ahead.parseDash(AKSOR_MPD, 'https://cdn/a/1080.mpd');
    assert.strictEqual(d.init, 'https://cdn/a/init-stream1.m4s');
    assert.strictEqual(d.segments.length, 3);
    assert.strictEqual(d.segments[1].url, 'https://cdn/a/chunk-stream1-00002.m4s');
    assert.ok(Math.abs(d.segments[1].at - 14.997) < 0.01);
    assert.ok(Math.abs(d.total - 44.997) < 0.01);
});

test('манифест AniBoom: шаблон внутри дорожки', () => {
    const xml = `<MPD><Period><AdaptationSet contentType="video"><Representation id="0" bandwidth="400000"><SegmentTemplate timescale="24000" initialization="x_init_$RepresentationID$.m4s" media="x_chunk_$RepresentationID$_$Number%05d$.m4s" startNumber="1"><SegmentTimeline><S t="0" d="96000"/></SegmentTimeline></SegmentTemplate></Representation></AdaptationSet>
<AdaptationSet contentType="audio"><Representation id="1" bandwidth="128000"><SegmentTemplate timescale="48000" initialization="x_init_$RepresentationID$.m4s" media="x_chunk_$RepresentationID$_$Number%05d$.m4s" startNumber="1"><SegmentTimeline><S t="0" d="192000"/><S d="96000" r="1"/></SegmentTimeline></SegmentTemplate></Representation></AdaptationSet></Period></MPD>`;
    const d = ahead.parseDash(xml, 'https://cdn/a.mpd');
    assert.strictEqual(d.init, 'https://cdn/x_init_1.m4s');
    assert.strictEqual(d.segments[2].url, 'https://cdn/x_chunk_1_00003.m4s');
    assert.strictEqual(d.total, 8);
});

test('манифест CVH: куски в оглавлении файла, дорожка не самая слабая', () => {
    const rep = (id, bw, type) => `<Representation audioSamplingRate="48000" bandwidth="${bw}" codecs="mp4a.40.2" id="${id}"><BaseURL>?expires=1&amp;type=${type}&amp;ct=12</BaseURL><SegmentBase indexRange="838-2093" indexRangeExact="true"><Initialization range="0-837"/></SegmentBase></Representation>`;
    const xml = `<MPD><Period><AdaptationSet id="1"><Representation bandwidth="84620" codecs="avc1.4D400C" id="1" mimeType="video/mp4"><BaseURL>?type=9</BaseURL><SegmentBase indexRange="1-2"><Initialization range="0-0"/></SegmentBase></Representation></AdaptationSet><AdaptationSet id="2" mimeType="audio/mp4">${rep(7, 36163, 4)}${rep(8, 52547, 0)}${rep(9, 96000, 3)}${rep(10, 192000, 5)}</AdaptationSet></Period></MPD>`;
    const d = ahead.parseDash(xml, 'https://ok6-14.vkuser.net/?ch=1&type=1');
    assert.strictEqual(d.init, 'https://ok6-14.vkuser.net/?expires=1&type=3&ct=12');
    assert.strictEqual(d.initRange, '0-837');
    assert.deepStrictEqual(d.index, { url: d.init, range: '838-2093', end: 2093 });
    assert.ok(ahead.isManifestUrl('https://ok6-14.vkuser.net/?expires=1&ch=-16&type=1'));
    assert.ok(!ahead.isManifestUrl('https://ok6-14.vkuser.net/?expires=1&type=3&bytes=0-2093'));
    // С ноября 2026 CVH отдаёт видео и с серверов OK
    assert.ok(ahead.isManifestUrl('https://vd263.okcdn.ru/?expires=1&srcIp=1.2.3.4&pr=90&ch=-1610167797&type=1&id=8975810824944'));
    assert.ok(!ahead.isManifestUrl('https://vd263.okcdn.ru/?expires=1&type=3&bytes=0-2093'));
    assert.ok(!ahead.isManifestUrl('https://iv.okcdn.ru/videoPreview?id=1&ch=2'));
});

test('оглавление sidx: куски и их байты', () => {
    const b = new ArrayBuffer(32 + 24);
    const v = new DataView(b);
    v.setUint32(0, 56);
    v.setUint32(4, 0x73696478);
    v.setUint32(16, 1000);
    v.setUint32(24, 10);
    v.setUint16(30, 2);
    v.setUint32(32, 500);
    v.setUint32(36, 4000);
    v.setUint32(44, 700);
    v.setUint32(48, 2000);
    const segs = ahead.parseSidx(b, 'u', 99);
    assert.deepStrictEqual(segs, [
        { url: 'u', range: '110-609', at: 0, dur: 4 },
        { url: 'u', range: '610-1309', at: 4, dur: 2 }
    ]);
    assert.deepStrictEqual(ahead.parseSidx(new ArrayBuffer(8), 'u', 0), []);
});

test('sidx версии 1: сдвиг первого куска не путается с числом кусков', () => {
    const v = new DataView(new ArrayBuffer(40 + 2 * 12));
    v.setUint32(0, v.byteLength);
    v.setUint32(4, 0x73696478);
    v.setUint8(8, 1);
    v.setUint32(16, 1000);
    v.setUint32(32, 10); // first_offset: старшая половина 28, младшая 32
    v.setUint16(38, 2);
    [[500, 4000], [700, 2000]].forEach(([size, dur], i) => {
        v.setUint32(40 + i * 12, size);
        v.setUint32(44 + i * 12, dur);
    });
    assert.deepStrictEqual(ahead.parseSidx(v.buffer, 'u', 99).map(s => s.range), ['110-609', '610-1309']);
});

test('Kodik: лёгкое качество того же плейлиста', () => {
    assert.strictEqual(ahead.kodikLightUrl('https://c/x:1/720.mp4:hls:manifest.m3u8'), 'https://c/x:1/360.mp4:hls:manifest.m3u8');
    assert.strictEqual(ahead.kodikLightUrl('https://c/index.m3u8'), null);
});

test('манифест без звуковой дорожки не ломает разбор', () => {
    assert.strictEqual(ahead.parseDash('<MPD><AdaptationSet contentType="video"><Representation id="0" bandwidth="1"/></AdaptationSet></MPD>', 'https://c/a.mpd'), null);
});

test('порции: только нужный участок, не длиннее минуты', () => {
    const segments = Array.from({ length: 50 }, (_, i) => ({ url: `s${i}`, at: i * 6, dur: 6 }));
    const batches = ahead.batchesFor(segments, 10, 130);
    assert.strictEqual(batches[0].segments[0].url, 's1');
    assert.ok(batches.every(b => b.segments.length <= 10));
    const all = batches.flatMap(b => b.segments);
    assert.strictEqual(all[all.length - 1].url, 's21');
});

// Пакет TS: заголовок, полезная часть и заполнение
function packet(pid, start, payload) {
    const p = new Uint8Array(188).fill(0xff);
    p[0] = 0x47;
    p[1] = (start ? 0x40 : 0) | (pid >> 8);
    p[2] = pid & 0xff;
    const room = 184 - payload.length;
    if (room > 0) {
        p[3] = 0x30;
        p[4] = room - 1;
        if (room > 1) p[5] = 0;
    } else {
        p[3] = 0x10;
    }
    p.set(payload, 4 + Math.max(0, room));
    return p;
}

function tsSample() {
    const pat = [0, 0, 0xb0, 13, 0, 1, 0xc1, 0, 0, 0, 1, 0xe1, 0x00, 0, 0, 0, 0];
    const pmt = [0, 2, 0xb0, 23, 0, 1, 0xc1, 0, 0, 0xe1, 0x01, 0xf0, 0, 0x1b, 0xe1, 0x01, 0xf0, 0, 0x0f, 0xe1, 0x02, 0xf0, 0, 0, 0, 0, 0];
    const pes = [0, 0, 1, 0xc0, 0, 0, 0x80, 0x80, 2, 9, 9];
    const parts = [
        packet(0, true, pat),
        packet(0x100, true, pmt),
        packet(0x101, true, [1, 2, 3]),
        packet(0x102, true, [...pes, 0xff, 0xf1, 0x50]),
        packet(0x101, false, [4, 5]),
        packet(0x102, false, [0x80, 0x01])
    ];
    const out = new Uint8Array(parts.length * 188);
    parts.forEach((p, i) => out.set(p, i * 188));
    return out;
}

test('из TS вынимается только звук, без видео и служебных заголовков', () => {
    const ts = tsSample();
    assert.ok(ahead.isTs(ts));
    assert.deepStrictEqual([...ahead.demuxTs(ts)], [0xff, 0xf1, 0x50, 0x80, 0x01]);
    assert.ok(!ahead.isTs(new Uint8Array([0, 0, 0, 0x18])));
});

test('опенинг ищется и после первых 5 минут: впереди просмотра, до середины серии', () => {
    // Магическая битва, 2 серия: опенинг на 345 с, первых 5 минут не хватало
    assert.deepEqual(ahead.opPlan(1435), { head: 300, end: 717.5 });
    // Короткая серия: заранее только треть, дальше впереди просмотра
    assert.deepEqual(ahead.opPlan(600), { head: 200, end: 300 });
});

test('поиск впереди просмотра: не дальше двух минут, просмотренное не качается', () => {
    assert.equal(ahead.followStep(300, 200), 'go');
    assert.equal(ahead.followStep(330, 200), 'wait');
    assert.equal(ahead.followStep(400, 290), 'go');
    // Зритель перемотал дальше: этот кусок уже звучал, его слушает обычное прослушивание
    assert.equal(ahead.followStep(300, 500), 'skip');
    assert.equal(ahead.followStep(300, 330), 'go');
});

test('анализ заранее не отнимает канал у плеера: ждёт, пока у плеера наберётся запас', () => {
    const r = (...pairs) => ({ length: pairs.length / 2, start: i => pairs[i * 2], end: i => pairs[i * 2 + 1] });
    // Серия только началась, у плеера 3 с впереди: ждём
    assert.equal(ahead.bufferStep(r(0, 3), 0, 1420, false), 'wait');
    // Запас 25 с: качаем
    assert.equal(ahead.bufferStep(r(0, 125), 100, 1420, false), 'go');
    // Запас считается от места просмотра, а не от любого куска: после перемотки старый кусок не в счёт
    assert.equal(ahead.bufferStep(r(0, 300, 600, 604), 601, 1420, false), 'wait');
    // На паузе плеер не подвиснет
    assert.equal(ahead.bufferStep(r(0, 3), 0, 1420, true), 'go');
    // У самого конца больше остатка запаса не будет
    assert.equal(ahead.bufferStep(r(0, 1420), 1410, 1420, false), 'go');
    // Ещё ничего не загружено
    assert.equal(ahead.bufferStep(r(), 0, 1420, false), 'wait');
});

test('после первых минут опенинг ищется впереди просмотра, а не качается сразу до середины', () => {
    assert.deepEqual(ahead.opScan(0, 1435, true), { from: 0, to: 717.5, follow: 300 });
    // Без песен в базе только первые минуты
    assert.deepEqual(ahead.opScan(0, 1435, false), { from: 0, to: 300, follow: 300 });
    assert.equal(ahead.opScan(800, 1435, true), null);
});

// ---------- Обычный файл MP4 (AnimeVost) ----------

const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const box = (type, ...parts) => {
    const body = parts.flat();
    return [...u32(body.length + 8), ...type.split('').map(c => c.charCodeAt(0)), ...body];
};
const full = (type, ...parts) => box(type, [0, 0, 0, 0], ...parts);
const table = (rows) => [...u32(rows.length), ...rows.flat().flatMap(u32)];

/** moov с дорожкой видео и звуком AAC: кадры по 1024 отсчёта при 1024 Гц, то есть по секунде */
function makeMoov({ sizes, chunkOffsets, perChunk, aot = 2 }) {
    const asc = [(aot << 3) | (4 >> 1), ((4 & 1) << 7) | (2 << 3)];
    const esds = full('esds', [0x03, 23, 0, 1, 0], [0x04, 15, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0x05, 2, ...asc], [0x06, 1, 2]);
    const mp4a = box('mp4a', new Array(6).fill(0), [0, 1], new Array(8).fill(0), [0, 2, 0, 16, 0, 0, 0, 0], u32(44100 << 16 >>> 0), esds);
    const soun = box('trak', box('mdia',
        full('mdhd', u32(0), u32(0), u32(1024), u32(sizes.length * 1024), [0, 0, 0, 0]),
        full('hdlr', u32(0), [0x73, 0x6f, 0x75, 0x6e], new Array(12).fill(0), [0]),
        box('minf', box('stbl',
            full('stsd', u32(1), mp4a),
            full('stts', table([[sizes.length, 1024]])),
            full('stsc', table(perChunk.map(([first, per]) => [first, per, 1]))),
            full('stsz', u32(0), table(sizes)),
            full('stco', table(chunkOffsets))))));
    const vide = box('trak', box('mdia',
        full('mdhd', u32(0), u32(0), u32(25), u32(100), [0, 0, 0, 0]),
        full('hdlr', u32(0), [0x76, 0x69, 0x64, 0x65], new Array(12).fill(0), [0])));
    return new Uint8Array(box('moov', vide, soun)).buffer;
}

test('MP4: обычный файл узнаётся, повторы с номером запроса одинаковы', () => {
    assert.ok(ahead.isMp4Url('https://vn5614.tigerlips.org/720/875498396.mp4?md5=x&time=1&ip=1.2.3.4'));
    assert.ok(!ahead.isMp4Url('https://cdn/useruploads/x:1/360.mp4:hls:manifest.m3u8'));
    assert.ok(!ahead.isMp4Url('https://cdn/seg-1.ts'));
    assert.strictEqual(ahead.mp4Key('https://a/1.mp4?md5=x&wsn=2'), ahead.mp4Key('https://a/1.mp4?md5=x'));
});

test('MP4: звук по оглавлению, куски по 10 с подряд в файле', () => {
    // 25 кадров звука по секунде, по одному в чанке, между ними видео
    const sizes = Array.from({ length: 25 }, (_, i) => 10 + i);
    const chunkOffsets = sizes.map((_, i) => 1000 + i * 100);
    const s = ahead.parseMp4Audio(makeMoov({ sizes, chunkOffsets, perChunk: [[1, 1]] }), 'https://a/1.mp4');
    assert.deepStrictEqual(s.aac, { aot: 2, freq: 4, chan: 2 });
    assert.strictEqual(s.total, 25);
    assert.deepStrictEqual(s.segments.map(x => [x.at, x.dur]), [[0, 10], [10, 10], [20, 5]]);
    const second = s.segments[1];
    assert.strictEqual(second.url, 'https://a/1.mp4');
    // Кадры 10-19: с 2000 до конца кадра 19 (2900 + 29 байт)
    assert.strictEqual(second.range, '2000-2928');
    assert.deepStrictEqual(second.samples[0], [0, 20]);
    assert.deepStrictEqual(second.samples[1], [100, 21]);
    assert.strictEqual(ahead.batchesFor(s.segments, 12, 18).length, 1);
});

test('MP4: несколько кадров в чанке и HE-AAC как AAC LC', () => {
    const sizes = [5, 6, 7, 8, 9];
    const s = ahead.parseMp4Audio(makeMoov({ sizes, chunkOffsets: [100, 300], perChunk: [[1, 2], [2, 3]], aot: 5 }), 'u');
    assert.strictEqual(s.aac.aot, 2);
    assert.deepStrictEqual(s.segments[0].samples, [[0, 5], [5, 6], [200, 7], [207, 8], [215, 9]]);
    assert.strictEqual(s.segments[0].range, '100-323');
    assert.strictEqual(ahead.parseMp4Audio(new Uint8Array(box('moov', box('trak', box('mdia')))).buffer, 'u'), null);
});

test('MP4: кадры AAC получают заголовки ADTS', () => {
    const seg = { samples: [[0, 3], [5, 2]] };
    const adts = ahead.mp4ToAdts([new Uint8Array([1, 2, 3, 9, 9, 4, 5]).buffer], [seg], { aot: 2, freq: 4, chan: 1 });
    assert.strictEqual(adts.length, 3 + 7 + 2 + 7);
    assert.deepStrictEqual([...adts.subarray(0, 7)], [0xff, 0xf1, 0x50, 0x40, 0x01, 0x5f, 0xfc]);
    assert.deepStrictEqual([...adts.subarray(7, 10)], [1, 2, 3]);
    assert.strictEqual(((adts[10 + 3] & 3) << 11) | (adts[10 + 4] << 3) | (adts[10 + 5] >> 5), 9);
    assert.deepStrictEqual([...adts.subarray(17)], [4, 5]);
});

// Замер 2026-11-17: в каждой пачке из 10 кусков один отвечал 8-14 с при остальных 1-5 с, а один зависший кусок
// обрывал весь поиск опенинга («signal timed out»). Повторный запрос такого куска приходит быстро
const timeoutError = () => Object.assign(new Error('signal timed out'), { name: 'TimeoutError' });

test('застрявший кусок запрашивается снова, и каждая попытка ждёт дольше прежней', async () => {
    const tries = [];
    const data = await ahead.fetchRetry('seg-4.ts', 'buffer', null, {
        fetchImpl: async (url, ms) => {
            tries.push(ms);
            if (tries.length === 1) throw timeoutError();
            return new ArrayBuffer(8);
        }
    });
    assert.strictEqual(data.byteLength, 8);
    assert.strictEqual(tries.length, 2);
    assert.ok(tries[0] < 20000, `первая попытка ждёт меньше прежних 20 с: ${tries[0]}`);
    assert.ok(tries[1] > tries[0]);
});

test('куска нет на сервере: повторять незачем', async () => {
    let calls = 0;
    await assert.rejects(ahead.fetchRetry('seg-4.ts', 'buffer', null, {
        fetchImpl: async () => { calls++; throw Object.assign(new Error('статус 404'), { status: 404 }); }
    }), /404/);
    assert.strictEqual(calls, 1);
});

test('кусок так и не пришёл: ошибка после нескольких попыток, а не бесконечно', async () => {
    let calls = 0;
    await assert.rejects(ahead.fetchRetry('seg-4.ts', 'buffer', null, {
        fetchImpl: async () => { calls++; throw timeoutError(); }
    }), /timed out/);
    assert.ok(calls >= 2 && calls <= 4, `попыток ${calls}`);
});

test('потерянная минута не обрывает поиск, две подряд обрывают', () => {
    assert.strictEqual(ahead.batchFailed(0), 'next');
    assert.strictEqual(ahead.batchFailed(1), 'stop');
});

test('куски пачки качаются не больше чем по 4 сразу, порядок ответов сохраняется', async () => {
    let now = 0;
    let most = 0;
    const out = await ahead.fetchPool([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], async (x) => {
        now++;
        most = Math.max(most, now);
        await new Promise(r => setTimeout(r, (11 - x) * 3));
        now--;
        return x * 10;
    });
    assert.deepStrictEqual(out, [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
    assert.ok(most <= 4 && most > 1, `одновременно ${most}`);
});

test('один кусок не пришёл: пачка сообщает об ошибке и не ждёт остальных зря', async () => {
    let started = 0;
    await assert.rejects(ahead.fetchPool([1, 2, 3, 4, 5, 6, 7, 8], async (x) => {
        started++;
        if (x === 2) throw new Error('signal timed out');
        await new Promise(r => setTimeout(r, 5));
        return x;
    }), /timed out/);
    assert.ok(started < 8, `после ошибки новые куски не запрашиваются: начато ${started}`);
});

// Плеер (Alloha) меняет серию в том же кадре: манифесты прошлых серий остаются в списке запросов страницы,
// а его размер ограничен, и запрос новой серии туда может уже не попасть. Серии одной длины путаются
const allohaPlaylist = (n) => `#EXTM3U\n${Array.from({ length: n }, (_, i) => `#EXTINF:6.000,\nseg-${i + 1}-f1-v1-a1.m4s`).join('\n')}\n#EXT-X-ENDLIST`;

async function withPage(urls, run) {
    const saved = { perf: globalThis.performance, fetch: globalThis.fetch };
    const entries = urls.map(name => ({ name }));
    Object.defineProperty(globalThis, 'performance', { value: { ...saved.perf, getEntriesByType: () => entries, now: () => Date.now() }, configurable: true, writable: true });
    globalThis.fetch = async (url) => ({ ok: true, status: 200, text: async () => allohaPlaylist(237), arrayBuffer: async () => new ArrayBuffer(0) });
    try {
        return await run(entries);
    } finally {
        Object.defineProperty(globalThis, 'performance', { value: saved.perf, configurable: true, writable: true });
        globalThis.fetch = saved.fetch;
    }
}

test('поток прошлой серии той же длины не берётся для следующей серии в том же кадре', async () => {
    const ep10 = 'https://cdn.alloha.test/ep10/index-f1-v1-a1.m3u8';
    const ep11 = 'https://cdn.alloha.test/ep11/index-f1-v1-a1.m3u8';
    await withPage([ep10], async (entries) => {
        const first = await ahead.findStream(1422, new Set(), '49220|10');
        assert.ok(first && first.segments[0].url.startsWith('https://cdn.alloha.test/ep10/'));
        // Серия 11: её манифест в список не попал, остался только манифест серии 10 той же длины
        assert.strictEqual(await ahead.findStream(1422, new Set(), '49220|11'), null);
        // Появился свой манифест: берётся он
        entries.push({ name: ep11 });
        const own = await ahead.findStream(1422, new Set(), '49220|11');
        assert.ok(own && own.segments[0].url.startsWith('https://cdn.alloha.test/ep11/'));
        // Вернулись к серии 10: её поток снова её
        const back = await ahead.findStream(1422, new Set(), '49220|10');
        assert.ok(back && back.segments[0].url.startsWith('https://cdn.alloha.test/ep10/'));
    });
});
