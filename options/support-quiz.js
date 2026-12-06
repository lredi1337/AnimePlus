// options/support-quiz.js
// Форма поддержки. Раньше было одно пустое поле, и приходило «не работает» без сайта, тайтла и плеера.
// Что случилось, зритель описывает сам, а форма только спрашивает, где: сайт, тайтл, серию и плеер.
// Ответы складываются в начало письма, поэтому сервер (server/timings/src/feedback.js) получает обычный текст.

(function (root) {
    'use strict';

    // Названия как в шапке оболочки плеера («Плеер Kodik»): modules/player/adapters.js
    const PLAYERS = ['Kodik', 'Alloha', 'Aksor', 'CVH', 'Parlorate', 'AniBoom', 'AnimeVost'];
    const UNKNOWN_PLAYER = 'Не знаю';
    const OTHER_SITE = 'Другой сайт';
    // Ошибка не в плеере, а в окне расширения, расписании или настройках: тайтл и плеер не нужны
    const NO_SITE = 'Не на сайте';

    const MIN_TEXT = 10;
    // Сервер принимает до 2000 знаков, остальное место у ответов
    const MAX_TEXT = 1500;
    const MAX_FIELD = 120;
    const MAX_MESSAGE = 2000;

    const clean = (value, max = MAX_FIELD) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
    const text = (a) => String(a.text || '').replace(/\r\n?/g, '\n').trim().slice(0, MAX_TEXT);
    /** Спрашивать ли тайтл, серию и плеер */
    const onSite = (a) => clean(a.site) !== NO_SITE;

    /** Каких ответов не хватает: список полей по порядку */
    function missing(answers) {
        const a = answers || {};
        const gaps = [];
        if (a.kind !== 'idea') {
            if (!clean(a.site)) gaps.push('site');
            if (onSite(a) && !clean(a.title)) gaps.push('title');
            if (onSite(a) && !clean(a.player)) gaps.push('player');
        }
        if (text(a).length < MIN_TEXT) gaps.push('text');
        return gaps;
    }

    /** Письмо: первая строка идёт в тему, ниже «где», в конце текст зрителя */
    function compose(answers) {
        const a = answers || {};
        if (a.kind === 'idea') return { kind: 'idea', message: text(a) };
        const site = clean(a.site);
        const place = onSite(a);
        const rows = [
            ['Сайт', site],
            ['Тайтл', place ? clean(a.title) : ''],
            ['Серия', place ? clean(a.episode, 20) : ''],
            ['Плеер', place ? clean(a.player) : '']
        ].filter(([, v]) => v);
        const head = [site, place && clean(a.title)].filter(Boolean).join(' · ');
        const lines = [head, ...rows.map(([k, v]) => `${k}: ${v}`), '', text(a)];
        return { kind: 'bug', message: lines.join('\n').slice(0, MAX_MESSAGE) };
    }

    const api = { PLAYERS, UNKNOWN_PLAYER, OTHER_SITE, NO_SITE, MIN_TEXT, MAX_TEXT, missing, compose };
    root.AgSupportQuiz = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
