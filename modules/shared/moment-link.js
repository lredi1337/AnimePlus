// modules/shared/moment-link.js
// Ссылка на момент серии: обычный адрес страницы, а после # — что на ней открыть.
// Часть после # на сайт не отправляется; без расширения по такой ссылке откроется просто страница.

(function (root) {
    'use strict';

    const MARK = 'animeplus';
    const MAX_LEN = 60.01;
    const num = (n) => String(Math.round(n * 10) / 10);

    /** m — запись из «Моих клипов»: source, episode, start, end, voice, season, kind */
    function make(m) {
        const url = new URL(m.source);
        const data = new URLSearchParams({ [MARK]: '1', ep: String(m.episode),
            t: m.kind === 'shot' ? num(m.start) : `${num(m.start)}-${num(m.end)}` });
        if (m.voice) data.set('voice', m.voice);
        if (m.season) data.set('season', m.season);
        url.hash = data.toString();
        return url.href;
    }

    // Ссылку присылает кто угодно: берём только то, что похоже на серию и отрезок
    function parse(href) {
        let data;
        try { data = new URLSearchParams(new URL(href).hash.slice(1)); } catch (e) { return null; }
        if (data.get(MARK) !== '1') return null;
        const episode = data.get('ep') || '';
        const span = /^(\d+(?:\.\d+)?)(?:-(\d+(?:\.\d+)?))?$/.exec(data.get('t') || '');
        if (!/^[\p{L}\p{N} ._-]{1,20}$/u.test(episode) || !span) return null;
        const time = Number(span[1]);
        const end = span[2] === undefined ? time : Number(span[2]);
        if (!(time <= 86400) || end < time || end - time > MAX_LEN) return null;
        const text = (key) => (data.get(key) || '').slice(0, 100);
        return { episode, time, end, season: text('season'), voice: text('voice') };
    }

    root.AgMomentLink = { make, parse };
})(typeof globalThis !== 'undefined' ? globalThis : this);
