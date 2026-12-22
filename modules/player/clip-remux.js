// modules/player/clip-remux.js
// Клип из потоков, которые нельзя взять готовыми кусками fMP4: MPEG-TS (Kodik, Parlorate) и обычный файл MP4 (AnimeVost).
// Кадры H.264 и звук AAC не перекодируются: вынимаем их из контейнера и складываем в fMP4, который разбирает редактор (moments/trim.js).

(function (root) {
    'use strict';

    const TS_PACKET = 188;
    const TS_CLOCK = 90000;
    const TS_WRAP = 2 ** 33;
    const STREAM_AVC = 0x1b;
    const STREAM_AAC = 0x0f;
    const AAC_FRAME = 1024;
    const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
    const NAL_IDR = 5;
    const NAL_SPS = 7;
    const NAL_PPS = 8;
    // Разделитель кадров и заполнитель: в MP4 они не нужны
    const NAL_DROP = [9, 12];
    // Запрос по диапазону: мелкие куски дают плавный счётчик и не упираются в таймаут на медленной сети
    const RANGE_BYTES = 1024 * 1024;
    // Зеркала AnimeVost отдают около 2 МБ за 10 секунд на соединение: по одному куску отрывок собирался больше минуты
    const RANGE_LANES = 3;
    // Соседние кадры качаем вместе, даже если между ними лежит немного чужих байтов
    const RANGE_GAP = 256 * 1024;
    const MP4_HEAD_BYTES = 64 * 1024;
    const MP4_MAX_MOOV = 16 * 1024 * 1024;

    const fail = (code) => { throw new Error(code); };
    const need = (ok, code = 'unsupported') => { if (!ok) fail(code); };

    // ---------- Запись fMP4 ----------

    const ascii = (s) => Uint8Array.from(s, c => c.charCodeAt(0));
    const zeros = (n) => new Uint8Array(n);
    function words(...values) {
        const out = new Uint8Array(values.length * 4);
        const view = new DataView(out.buffer);
        values.forEach((x, i) => view.setUint32(i * 4, x));
        return out;
    }
    function join(...parts) {
        const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let at = 0;
        for (const p of parts) {
            out.set(p, at);
            at += p.length;
        }
        return out;
    }
    const box = (type, ...parts) => join(words(8 + parts.reduce((n, p) => n + p.length, 0)), ascii(type), ...parts);
    const MATRIX = words(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

    function trackHeader(track, id) {
        const video = id === 1;
        const tkhd = box('tkhd', words(7, 0, 0, id, 0, 0, 0, 0, 0, video ? 0 : 0x1000000), MATRIX,
            words((track.width || 0) * 65536, (track.height || 0) * 65536));
        const table = box('stbl', box('stsd', words(0, 1), track.entry), box('stts', words(0, 0)), box('stsc', words(0, 0)),
            box('stsz', words(0, 0, 0)), box('stco', words(0, 0)));
        const media = video ? box('vmhd', words(1, 0, 0)) : box('smhd', words(0, 0));
        // Кадры показываются не в порядке декодирования: общую задержку показа снимает список правок
        const edts = track.delay ? box('edts', box('elst', words(0, 1, 0, track.delay, 0x10000))) : zeros(0);
        return box('trak', tkhd, edts, box('mdia', box('mdhd', words(0, 0, 0, track.scale, 0, 0x55c40000)),
            box('hdlr', words(0, 0), ascii(video ? 'vide' : 'soun'), zeros(13)),
            box('minf', media, box('dinf', box('dref', words(0, 1), box('url ', words(1)))), table)));
    }

    function fragment(seq, runs) {
        const size = (samples) => samples.reduce((n, s) => n + s.data.length, 0);
        const build = (offsets) => box('moof', box('mfhd', words(0, seq)), ...runs.map(({ id, samples }, i) => {
            const rows = [];
            for (const s of samples) rows.push(s.dur, s.data.length, s.key ? 0x2000000 : 0x1010000, s.cts);
            return box('traf', box('tfhd', words(0x20000, id)), box('tfdt', words(0x1000000, Math.floor(samples[0].dts / 2 ** 32), samples[0].dts >>> 0)),
                box('trun', words(0x1000f01, samples.length, offsets[i], ...rows)));
        }));
        const head = build(runs.map(() => 0)).length + 8;
        let at = head;
        const moof = build(runs.map(({ samples }) => {
            const start = at;
            at += size(samples);
            return start;
        }));
        return [moof, words(at - moof.length), ascii('mdat'), ...runs.flatMap(r => r.samples.map(s => s.data))];
    }

    /**
     * Файл из кадров: { video: { entry, scale, width, height, samples }, audio: { entry, scale, samples } }.
     * Кадр: { dts, cts, dur, key, data }, время в тиках своей дорожки от начала файла. Фрагмент начинается с ключевого кадра.
     */
    function write({ video, audio }) {
        need(video.samples.length && video.samples[0].key && audio.samples.length, 'tracks');
        const trex = (id) => box('trex', words(0, id, 1, 0, 0, 0));
        const parts = [box('ftyp', ascii('isom'), words(512), ascii('isomiso5avc1mp41')),
            box('moov', box('mvhd', words(0, 0, 0, 1000, 0, 0x10000, 0x1000000, 0, 0), MATRIX, zeros(24), words(3)),
                trackHeader(video, 1), trackHeader(audio, 2), box('mvex', trex(1), trex(2)))];
        let seq = 0;
        let heard = 0;
        for (let i = 0; i < video.samples.length;) {
            let end = i + 1;
            while (end < video.samples.length && !video.samples[end].key) end++;
            const until = end < video.samples.length ? video.samples[end].dts / video.scale : Infinity;
            let next = heard;
            while (next < audio.samples.length && audio.samples[next].dts / audio.scale < until) next++;
            const runs = [{ id: 1, samples: video.samples.slice(i, end) }];
            if (next > heard) runs.push({ id: 2, samples: audio.samples.slice(heard, next) });
            parts.push(...fragment(++seq, runs));
            heard = next;
            i = end;
        }
        return new Blob(parts, { type: 'video/mp4' });
    }

    /**
     * Общая сборка: кадры со временем показа в секундах (pts, dts) от начала серии, порядок декодирования.
     * Отрывок начинается с ключевого кадра. Кадры, которые показываются раньше него, ссылаются на вырезанное, поэтому не нужны.
     */
    function assemble(video, audio, from) {
        const first = video.samples.findIndex(s => s.key);
        need(first >= 0, 'tracks');
        const key = video.samples[first];
        const picked = video.samples.slice(first).filter(s => s.pts >= key.pts - 0.0001);
        const sound = audio.samples.filter(s => s.pts >= from - 0.0001);
        need(sound.length, 'tracks');
        const zero = key.pts - from;
        const tick = (t, scale) => Math.round(t * scale);
        const start = tick(zero, video.scale);
        const frames = picked.map(s => {
            const dts = start + tick(s.dts - key.dts, video.scale);
            return { dts, cts: tick(s.pts - from, video.scale) - dts, key: s.key, data: s.data, dur: 0 };
        });
        frames.forEach((s, i) => { s.dur = i + 1 < frames.length ? frames[i + 1].dts - s.dts : (frames[i - 1] || { dur: tick(1 / 25, video.scale) }).dur; });
        need(frames.every(s => s.dur > 0), 'unsupported');
        // Отрицательный сдвиг показа браузер понимает иначе, и картинка отставала бы от звука на кадр
        const delay = Math.max(0, ...frames.map(s => -s.cts));
        frames.forEach(s => { s.cts += delay; });
        const beats = sound.map(s => ({ dts: tick(s.pts - from, audio.scale), cts: 0, dur: s.dur, key: true, data: s.data }));
        const end = picked.reduce((n, s) => Math.max(n, s.pts), 0) + frames[frames.length - 1].dur / video.scale;
        return { file: write({ video: { ...video, delay, samples: frames }, audio: { ...audio, samples: beats } }), end, lead: Math.max(0, zero) };
    }

    // ---------- MPEG-TS ----------

    /** Кадры из одного куска: { video: [{ pts, dts, data }], audio: { bytes, marks: [{ at, pts }] } }, время в тиках 90 кГц */
    function readTs(buffer) {
        const b = new Uint8Array(buffer);
        need(b.length >= TS_PACKET && b[0] === 0x47, 'layout');
        let pmtPid = -1;
        const pids = {};
        const open = {};
        const video = [];
        const sound = [];
        const marks = [];
        let soundSize = 0;
        const stamp = (p) => (b[p] & 0x0e) * 2 ** 29 + ((b[p + 1] << 22) | ((b[p + 2] & 0xfe) << 14) | (b[p + 3] << 7) | (b[p + 4] >> 1));
        const flush = () => {
            if (open.video) video.push({ pts: open.video.pts, dts: open.video.dts, data: join(...open.video.parts) });
            open.video = null;
        };
        for (let i = 0; i + TS_PACKET <= b.length; i += TS_PACKET) {
            need(b[i] === 0x47, 'layout');
            const pid = ((b[i + 1] & 0x1f) << 8) | b[i + 2];
            const start = (b[i + 1] & 0x40) !== 0;
            const control = (b[i + 3] >> 4) & 3;
            if (!(control & 1)) continue;
            let p = i + 4;
            if (control === 3) p += 1 + b[p];
            const end = i + TS_PACKET;
            if (p >= end) continue;
            if (pid === 0 && start && pmtPid < 0) {
                p += 1 + b[p];
                pmtPid = ((b[p + 10] & 0x1f) << 8) | b[p + 11];
            } else if (pid === pmtPid && start && !pids.done) {
                p += 1 + b[p];
                const last = p + 3 + (((b[p + 1] & 0xf) << 8) | b[p + 2]) - 4;
                let q = p + 12 + (((b[p + 10] & 0xf) << 8) | b[p + 11]);
                while (q < last) {
                    const id = ((b[q + 1] & 0x1f) << 8) | b[q + 2];
                    if (b[q] === STREAM_AVC && pids.video === undefined) pids.video = id;
                    if (b[q] === STREAM_AAC && pids.audio === undefined) pids.audio = id;
                    q += 5 + (((b[q + 3] & 0xf) << 8) | b[q + 4]);
                }
                pids.done = true;
            } else if (pids.done && (pid === pids.video || pid === pids.audio)) {
                need(!(b[i + 3] & 0xc0), 'protected');
                const visual = pid === pids.video;
                if (start) {
                    const flags = b[p + 7] >> 6;
                    const body = p + 9 + b[p + 8];
                    const pts = flags & 2 ? stamp(p + 9) : null;
                    const dts = flags === 3 ? stamp(p + 14) : pts;
                    if (visual && pts !== null) {
                        flush();
                        open.video = { pts, dts, parts: [] };
                    }
                    if (!visual && pts !== null) marks.push({ at: soundSize, pts });
                    p = body;
                }
                if (p >= end) continue;
                const piece = b.subarray(p, end);
                if (visual) {
                    if (open.video) open.video.parts.push(piece);
                } else {
                    sound.push(piece);
                    soundSize += piece.length;
                }
            }
        }
        flush();
        need(pids.video !== undefined && pids.audio !== undefined, 'codec');
        return { video, audio: { bytes: join(...sound), marks } };
    }

    /** Блоки NAL из потока с метками 00 00 01 */
    function nals(b) {
        const out = [];
        let from = -1;
        const push = (end) => {
            while (end > from && b[end - 1] === 0) end--;
            if (from >= 0 && end > from) out.push(b.subarray(from, end));
        };
        for (let i = 0; i + 2 < b.length;) {
            if (b[i + 2] > 1) i += 3;
            else if (b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 1) {
                push(i);
                from = i + 3;
                i += 3;
            } else i++;
        }
        push(b.length);
        return out;
    }

    /** Размер кадра из SPS */
    function spsSize(sps) {
        const bytes = [];
        for (let i = 1; i < sps.length; i++) {
            if (sps[i] === 3 && sps[i - 1] === 0 && sps[i - 2] === 0) continue;
            bytes.push(sps[i]);
        }
        let pos = 0;
        const bit = () => {
            const x = (bytes[pos >> 3] >> (7 - (pos & 7))) & 1;
            pos++;
            return x;
        };
        const ue = () => {
            let n = 0;
            while (!bit()) need(++n < 32 && pos < bytes.length * 8, 'layout');
            let x = 1;
            for (let i = 0; i < n; i++) x = x * 2 + bit();
            return x - 1;
        };
        const se = () => {
            const k = ue();
            return k & 1 ? (k + 1) / 2 : -k / 2;
        };
        const profile = bytes[0];
        pos = 24;
        ue();
        let chroma = 1;
        if ([100, 110, 122, 244, 44, 83, 86, 118, 128].includes(profile)) {
            chroma = ue();
            if (chroma === 3) bit();
            ue();
            ue();
            bit();
            if (bit()) {
                for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) {
                    if (!bit()) continue;
                    let last = 8;
                    let next = 8;
                    for (let j = 0; j < (i < 6 ? 16 : 64); j++) {
                        if (next) next = (last + se() + 256) % 256;
                        last = next || last;
                    }
                }
            }
        }
        ue();
        const order = ue();
        if (order === 0) ue();
        else if (order === 1) {
            bit();
            se();
            se();
            for (let i = ue(); i > 0; i--) se();
        }
        ue();
        bit();
        const mbWidth = ue() + 1;
        const mapHeight = ue() + 1;
        const frameOnly = bit();
        if (!frameOnly) bit();
        bit();
        const crop = bit() ? [ue(), ue(), ue(), ue()] : [0, 0, 0, 0];
        const unitX = chroma === 1 || chroma === 2 ? 2 : 1;
        const unitY = (chroma === 1 ? 2 : 1) * (2 - frameOnly);
        return { width: mbWidth * 16 - (crop[0] + crop[1]) * unitX, height: mapHeight * 16 * (2 - frameOnly) - (crop[2] + crop[3]) * unitY };
    }

    const sameBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

    function avcEntry(sps, pps, { width, height }) {
        const half = (n) => new Uint8Array([n >> 8, n & 255]);
        const avcC = box('avcC', new Uint8Array([1, sps[1], sps[2], sps[3], 0xff, 0xe1]), half(sps.length), sps, new Uint8Array([1]), half(pps.length), pps);
        return box('avc1', zeros(6), half(1), zeros(16), half(width), half(height), words(0x480000, 0x480000, 0), half(1), zeros(32), half(24), half(0xffff), avcC);
    }

    function aacEntry({ type, rate, channels }) {
        const config = new Uint8Array([(type << 3) | (rate >> 1), ((rate & 1) << 7) | (channels << 3)]);
        const tag = (id, ...parts) => {
            const body = join(...parts);
            return join(new Uint8Array([id, body.length]), body);
        };
        const esds = box('esds', words(0), tag(3, new Uint8Array([0, 2, 0]),
            tag(4, new Uint8Array([0x40, 0x15, 0, 0, 0]), words(0, 0), tag(5, config)), tag(6, new Uint8Array([2]))));
        const half = (n) => new Uint8Array([n >> 8, n & 255]);
        return box('mp4a', zeros(6), half(1), zeros(8), half(channels), half(16), zeros(4), words(AAC_RATES[rate] * 65536), esds);
    }

    /** Кадры AAC из потока ADTS. Время берём из меток контейнера, между ними считаем по 1024 отсчёта */
    function adtsFrames({ bytes, marks }, state) {
        const out = [];
        let mark = 0;
        let pts = null;
        for (let p = 0; p + 7 <= bytes.length;) {
            if (bytes[p] !== 0xff || (bytes[p + 1] & 0xf6) !== 0xf0) {
                p++;
                continue;
            }
            const size = ((bytes[p + 3] & 3) << 11) | (bytes[p + 4] << 3) | (bytes[p + 5] >> 5);
            const head = bytes[p + 1] & 1 ? 7 : 9;
            if (size <= head || p + size > bytes.length) break;
            const format = { type: (bytes[p + 2] >> 6) + 1, rate: (bytes[p + 2] >> 2) & 15, channels: ((bytes[p + 2] & 1) << 2) | (bytes[p + 3] >> 6) };
            need(AAC_RATES[format.rate] && format.channels, 'codec');
            state.format = state.format || format;
            need(format.rate === state.format.rate && format.channels === state.format.channels, 'layout');
            while (mark < marks.length && marks[mark].at <= p) pts = marks[mark++].pts;
            if (pts !== null) {
                out.push({ pts, data: bytes.subarray(p + head, p + size) });
                pts += AAC_FRAME * TS_CLOCK / AAC_RATES[format.rate];
            }
            p += size;
        }
        return out;
    }

    /** Отрывок из кусков TS, идущих подряд. from — место первого куска в серии */
    function fromTs(buffers, from) {
        const state = {};
        const frames = [];
        const beats = [];
        let sps = null;
        let pps = null;
        for (const buffer of buffers) {
            const { video, audio } = readTs(buffer);
            for (const unit of video) {
                const keep = [];
                let key = false;
                for (const nal of nals(unit.data)) {
                    const type = nal[0] & 31;
                    if (NAL_DROP.includes(type)) continue;
                    if (type === NAL_SPS) {
                        sps = sps || nal.slice();
                        if (sameBytes(sps, nal)) continue;
                    }
                    if (type === NAL_PPS) {
                        pps = pps || nal.slice();
                        if (sameBytes(pps, nal)) continue;
                    }
                    if (type === NAL_IDR) key = true;
                    keep.push(words(nal.length), nal);
                }
                if (keep.length) frames.push({ pts: unit.pts, dts: unit.dts, key, data: join(...keep) });
            }
            beats.push(...adtsFrames(audio, state));
        }
        need(sps && pps && frames.length && beats.length, 'tracks');
        // Плейлист нарезан по видео, звук в куске начинается чуть раньше: место в серии считаем от первого кадра.
        // Счётчик времени 33-битный и раз в сутки начинается заново
        const zero = frames[0].pts;
        const seconds = (t) => {
            let d = t - zero;
            if (d < -TS_WRAP / 2) d += TS_WRAP;
            if (d > TS_WRAP / 2) d -= TS_WRAP;
            return from + d / TS_CLOCK;
        };
        const size = spsSize(sps);
        const rate = AAC_RATES[state.format.rate];
        // Куски могут нести один и тот же звуковой кадр на стыке: второй раз он не нужен
        let last = -Infinity;
        const half = AAC_FRAME / rate / 2;
        const sound = beats.map(s => ({ pts: seconds(s.pts), dur: AAC_FRAME, data: s.data })).filter(s => {
            if (s.pts < last + half) return false;
            last = s.pts;
            return true;
        });
        return { start: from, ...assemble(
            { entry: avcEntry(sps, pps, size), scale: TS_CLOCK, ...size, samples: frames.map(s => ({ ...s, pts: seconds(s.pts), dts: seconds(s.dts) })) },
            { entry: aacEntry(state.format), scale: rate, samples: sound }, from) };
    }

    // ---------- Обычный файл MP4 ----------

    function boxes(view, start, end) {
        const out = [];
        for (let p = start; p + 8 <= end;) {
            let size = view.getUint32(p);
            let head = 8;
            if (size === 1) {
                need(p + 16 <= end, 'layout');
                size = Number(view.getBigUint64(p + 8));
                head = 16;
            } else if (size === 0) size = end - p;
            need(size >= head && p + size <= end, 'layout');
            out.push({ type: String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + p + 4, 4)), at: p, start: p + head, end: p + size });
            p += size;
        }
        return out;
    }
    const child = (view, parent, type) => (parent ? boxes(view, parent.start, parent.end).find(b => b.type === type) : null) || null;

    /** Дорожки из блока moov: кадры со временем и местом в файле */
    function readMoov(buffer) {
        const view = new DataView(buffer);
        const u = (p) => view.getUint32(p);
        const moov = boxes(view, 0, view.byteLength).find(b => b.type === 'moov');
        const mvhd = child(view, moov, 'mvhd');
        need(mvhd, 'layout');
        const movieScale = u(mvhd.start + (view.getUint8(mvhd.start) ? 20 : 12));
        const tracks = {};
        for (const trak of boxes(view, moov.start, moov.end).filter(b => b.type === 'trak')) {
            const mdia = child(view, trak, 'mdia');
            const hdlr = child(view, mdia, 'hdlr');
            const kind = hdlr && { 0x76696465: 'video', 0x736f756e: 'audio' }[u(hdlr.start + 8)];
            if (!kind || tracks[kind]) continue;
            const mdhd = child(view, mdia, 'mdhd');
            const stbl = child(view, child(view, mdia, 'minf'), 'stbl');
            const table = Object.fromEntries(boxes(view, stbl.start, stbl.end).map(b => [b.type, b.start]));
            const stsd = child(view, stbl, 'stsd');
            const entry = boxes(view, stsd.start + 8, stsd.end)[0];
            need(entry && entry.type === (kind === 'video' ? 'avc1' : 'mp4a'), 'codec');
            need(mdhd && table.stts && table.stsc && table.stsz && (table.stco || table.co64), 'layout');
            const scale = u(mdhd.start + (view.getUint8(mdhd.start) ? 20 : 12));
            need(scale, 'layout');

            // Сдвиг показа: пустая правка задерживает дорожку, время начала отрезает задержку кодировщика
            let shift = 0;
            const elst = child(view, child(view, trak, 'edts'), 'elst');
            if (elst) {
                const wide = view.getUint8(elst.start) === 1;
                for (let i = 0, p = elst.start + 8; i < u(elst.start + 4); i++, p += wide ? 20 : 12) {
                    const media = wide ? Number(view.getBigInt64(p + 8)) : view.getInt32(p + 4);
                    if (media >= 0) {
                        shift -= media / scale;
                        break;
                    }
                    shift += (wide ? Number(view.getBigUint64(p)) : u(p)) / movieScale;
                }
            }

            const count = u(table.stsz + 8);
            const fixed = u(table.stsz + 4);
            const samples = new Array(count);
            const runs = (start, each) => {
                let i = 0;
                for (let k = 0; k < u(start + 4); k++) {
                    const value = view.getInt32(start + 12 + k * 8);
                    for (let n = u(start + 8 + k * 8); n > 0 && i < count; n--) each(i++, value);
                }
            };
            let ticks = 0;
            runs(table.stts, (i, delta) => {
                samples[i] = { dts: ticks / scale + shift, pts: ticks / scale + shift, dur: delta, size: fixed || u(table.stsz + 12 + i * 4), key: !table.stss };
                ticks += delta;
            });
            need(count && samples[count - 1], 'layout');
            if (table.ctts) runs(table.ctts, (i, offset) => { samples[i].pts += offset / scale; });
            if (table.stss) for (let k = 0; k < u(table.stss + 4); k++) samples[u(table.stss + 8 + k * 4) - 1].key = true;
            const chunks = u((table.stco || table.co64) + 4);
            let next = 0;
            for (let k = 0; k < u(table.stsc + 4); k++) {
                const row = table.stsc + 8 + k * 12;
                const last = k + 1 < u(table.stsc + 4) ? u(row + 12) - 1 : chunks;
                for (let c = u(row) - 1; c < last; c++) {
                    let at = table.stco ? u(table.stco + 8 + c * 4) : Number(view.getBigUint64(table.co64 + 8 + c * 8));
                    for (let n = u(row + 4); n > 0 && next < count; n--) {
                        samples[next].at = at;
                        at += samples[next++].size;
                    }
                }
            }
            need(next === count, 'layout');
            tracks[kind] = { scale, samples, total: ticks / scale, entry: new Uint8Array(buffer, entry.at, entry.end - entry.at) };
            if (kind === 'video') {
                tracks.video.width = view.getUint16(entry.start + 24);
                tracks.video.height = view.getUint16(entry.start + 26);
            }
        }
        need(tracks.video && tracks.audio, 'tracks');
        return tracks;
    }

    /** Оглавление файла: moov бывает и в начале, и в конце. null — это не MP4 */
    async function openMp4(range) {
        const head = await range(0, MP4_HEAD_BYTES - 1);
        const top = new DataView(head);
        if (head.byteLength < 16 || top.getUint32(4) !== 0x66747970) return null;
        for (let pos = 0, i = 0; i < 16; i++) {
            const v = new DataView(pos + 16 <= head.byteLength ? head.slice(pos, pos + 16) : await range(pos, pos + 15));
            if (v.byteLength < 16) return null;
            const size = v.getUint32(0) === 1 ? Number(v.getBigUint64(8)) : v.getUint32(0);
            if (size < 8) return null;
            if (v.getUint32(4) === 0x6d6f6f76) {
                need(size <= MP4_MAX_MOOV, 'size');
                return readMoov(pos + size <= head.byteLength ? head.slice(pos, pos + size) : await range(pos, pos + size - 1));
            }
            pos += size;
        }
        return null;
    }

    /** Отрывок [a, b] из файла: качаем только байты нужных кадров */
    async function fromMp4({ video, audio }, a, b, limit, range, progress) {
        let first = 0;
        video.samples.forEach((s, i) => { if (s.key && s.pts <= a + 0.001) first = i; });
        let last = first;
        video.samples.forEach((s, i) => { if (i > first && s.pts < b - 0.001) last = i; });
        // Кадр показа раньше последнего мог попасть в файл позже него: без таких кадров в конце были бы дыры
        for (let top = -Infinity, i = first; i < video.samples.length && i <= last + 16; i++) {
            if (i <= last) top = Math.max(top, video.samples[i].pts);
            else if (video.samples[i].pts < top) {
                for (; last < i;) top = Math.max(top, video.samples[++last].pts);
            }
        }
        const start = Math.max(0, video.samples[first].pts);
        if (b - start > limit) fail('Segment limit');
        const pictures = video.samples.slice(first, last + 1);
        const sound = audio.samples.filter(s => s.pts >= start - 0.0001 && s.pts < b);
        need(sound.length, 'tracks');

        const spans = [];
        for (const s of [...pictures, ...sound].sort((x, y) => x.at - y.at)) {
            const span = spans[spans.length - 1];
            if (span && s.at - span.end <= RANGE_GAP) span.end = Math.max(span.end, s.at + s.size);
            else spans.push({ at: s.at, end: s.at + s.size });
        }
        const jobs = [];
        for (const span of spans) {
            span.bytes = new Uint8Array(span.end - span.at);
            for (let p = span.at; p < span.end; p += RANGE_BYTES) jobs.push({ span, from: p, to: Math.min(p + RANGE_BYTES, span.end) });
        }
        const total = jobs.length;
        let done = 0;
        let failed = false;
        const lane = async () => {
            while (jobs.length && !failed) {
                const { span, from, to } = jobs.shift();
                try {
                    const part = new Uint8Array(await range(from, to - 1));
                    need(part.length === to - from, 'network');
                    span.bytes.set(part, from - span.at);
                } catch (e) {
                    failed = true;
                    throw e;
                }
                progress(++done, total);
            }
        };
        await Promise.all(Array.from({ length: RANGE_LANES }, lane));
        const load = (s) => {
            const span = spans.find(x => s.at >= x.at && s.at + s.size <= x.end);
            return { ...s, data: span.bytes.subarray(s.at - span.at, s.at - span.at + s.size) };
        };
        return { start, ...assemble({ ...video, samples: pictures.map(load) }, { ...audio, samples: sound.map(load) }, start) };
    }

    root.AgClipRemux = { fromTs, openMp4, fromMp4 };
})(typeof globalThis !== 'undefined' ? globalThis : this);
