// options/support-quiz.js
// Форма поддержки. Раньше было одно пустое поле, и приходило «не работает» без сайта, тайтла и плеера.
// Зритель выбирает, где ошибка (плеер, сайт, Shikimori, окно расширения или идея), форма спрашивает только нужное
// для этого места, а что случилось, зритель описывает сам.
// Ответы складываются в начало письма, поэтому сервер (server/timings/src/feedback.js) получает обычный текст.

(function (root) {
    'use strict';

    // Названия как в шапке оболочки плеера («Плеер Kodik»): modules/player/adapters.js
    const PLAYERS = ['Kodik', 'Alloha', 'Aksor', 'CVH', 'Parlorate', 'AniBoom', 'AnimeVost'];
    const UNKNOWN_PLAYER = 'Не знаю';
    const OTHER_SITE = 'Другой сайт';

    // place: какие поля «где» показать. true — обязательно, false — можно не заполнять, нет ключа — не спрашиваем
    const TOPICS = [
        {
            id: 'player', label: 'Ошибка в плеере', note: 'пропуск, серии, озвучка, звук, клавиши',
            place: { site: true, title: true, episode: false, player: true },
            hint: 'Что делали и что увидели. Например: опенинг на 1:30, а пропустило с 0:10 до 1:40'
        },
        {
            id: 'site', label: 'Ошибка на сайте', note: 'страница, поиск, кнопки Anime+ на сайте',
            place: { site: true, title: false },
            hint: 'Что делали и что увидели. Например: в поиске нет тайтла, который есть на сайте'
        },
        {
            id: 'shiki', label: 'Shikimori', note: 'отметки серий, вход',
            place: { title: false },
            hint: 'Например: досмотрел серию до конца, а в списке её нет'
        },
        {
            id: 'ext', label: 'Окно расширения, расписание, настройки', note: '',
            hint: 'Где именно и что увидели'
        },
        {
            id: 'idea', label: 'Идея или пожелание', note: '', kind: 'idea',
            hint: 'Что хотелось бы добавить или изменить'
        }
    ];

    const MIN_TEXT = 10;
    // Сервер принимает до 2000 знаков, остальное место у ответов
    const MAX_TEXT = 1500;
    const MAX_FIELD = 120;
    const MAX_MESSAGE = 2000;
    // Письма без личных данных разработчик показывает в «Что исправлено» (options/fix-tree.js). Кто против, ставит отметку
    const PRIVATE = 'Не публиковать в «Что исправлено»';

    const byId = (id) => TOPICS.find(t => t.id === id) || null;
    const clean = (value, max = MAX_FIELD) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
    const text = (a) => String(a.text || '').replace(/\r\n?/g, '\n').trim().slice(0, MAX_TEXT);

    /** Каких ответов не хватает: список полей по порядку */
    function missing(answers) {
        const a = answers || {};
        const topic = byId(a.topic);
        if (!topic) return ['topic'];
        const place = topic.place || {};
        const gaps = ['site', 'title', 'player'].filter(name => place[name] && !clean(a[name]));
        if (text(a).length < MIN_TEXT) gaps.push('text');
        return gaps;
    }

    /** Письмо: первая строка идёт в тему, ниже «где», в конце текст зрителя */
    function compose(answers) {
        const a = answers || {};
        // Отметка в самом конце и не обрезается лимитом
        const tail = a.private ? `\n\n${PRIVATE}` : '';
        const topic = byId(a.topic);
        if (!topic || topic.kind === 'idea') return { kind: 'idea', message: text(a) + tail };
        const place = topic.place || {};
        const value = (name, max) => (name in place ? clean(a[name], max) : '');
        const rows = [
            ['Сайт', value('site')],
            ['Тайтл', value('title')],
            ['Серия', value('episode', 20)],
            ['Плеер', value('player')]
        ].filter(([, v]) => v);
        const head = [topic.label, value('site'), value('title')].filter(Boolean).join(' · ');
        const lines = [head, ...rows.map(([k, v]) => `${k}: ${v}`), '', text(a)];
        return { kind: 'bug', message: lines.join('\n').slice(0, MAX_MESSAGE - tail.length) + tail };
    }

    const api = { TOPICS, PLAYERS, UNKNOWN_PLAYER, OTHER_SITE, MIN_TEXT, MAX_TEXT, PRIVATE, byId, missing, compose };
    root.AgSupportQuiz = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
