// options/support-quiz.js
// Вопросы формы поддержки. Раньше было одно пустое поле, и приходило «не работает» без сайта, тайтла и плеера.
// Теперь зритель выбирает, что случилось, и отвечает на короткие вопросы. Ответы складываются в начало письма,
// поэтому сервер (server/timings/src/feedback.js) остаётся прежним: он получает обычный текст.

(function (root) {
    'use strict';

    // Названия как в шапке оболочки плеера («Плеер Kodik»): modules/player/adapters.js
    const PLAYERS = ['Kodik', 'Alloha', 'Aksor', 'CVH', 'Parlorate', 'AniBoom', 'AnimeVost'];
    const UNKNOWN_PLAYER = 'Не знаю';
    const OTHER = 'Другое';

    // place: какие сведения о месте нужны. title и player: true — обязателен, false — можно не указывать, нет ключа — не спрашиваем
    const TOPICS = [
        {
            id: 'skip', label: 'Пропуск опенинга или эндинга', short: 'Пропуск',
            details: ['Не пропустил', 'Пропустил не то место', 'Пропустил не до конца', 'Нет кнопки пропуска'],
            place: { title: true, episode: true, player: true },
            hint: 'Например: опенинг на 1:30, а пропустило с 0:10 до 1:40'
        },
        {
            id: 'player', label: 'Плеер не грузится или не играет', short: 'Плеер',
            details: ['Чёрный экран или вечная загрузка', 'Нет оболочки Anime+, обычный плеер сайта', 'Ошибка в плеере', 'Видео тормозит или прерывается'],
            place: { title: true, episode: true, player: true },
            hint: 'Например: после рекламы экран чёрный, звук есть'
        },
        {
            id: 'episodes', label: 'Серии и автопереход', short: 'Серии',
            details: ['Не переходит на следующую серию', 'Включает не ту серию или сезон', 'Не продолжает с места остановки'],
            place: { title: true, episode: true, player: true },
            hint: 'Например: после 5 серии снова включилась 1'
        },
        {
            id: 'voice', label: 'Озвучка', short: 'Озвучка',
            details: ['Выбирает не ту озвучку', 'Озвучка не переключается', 'Нужной озвучки нет в списке'],
            place: { title: true, episode: true, player: true },
            hint: 'Какую озвучку ждали и какая включилась'
        },
        {
            id: 'controls', label: 'Звук, клавиши, полный экран', short: 'Управление',
            details: ['Нет звука или он тихий', 'Не работают клавиши', 'Не работает полный экран', 'Не работает перемотка или скорость'],
            place: { title: false, episode: true, player: true },
            hint: 'Например: клавиша S не пропускает, а кнопка мышью пропускает'
        },
        {
            id: 'shiki', label: 'Shikimori', short: 'Shikimori',
            details: ['Серии не отмечаются', 'Не получается войти', 'Отмечается не тот тайтл'],
            place: { title: false },
            hint: 'Например: досмотрел серию до конца, в списке её нет'
        },
        {
            id: 'pages', label: 'Сайт, поиск, расписание', short: 'Сайт',
            details: ['Тайтл не находится', 'Сломалась страница сайта', 'Расписание, топ или подбор', 'Окно расширения'],
            place: { title: false },
            hint: 'Что искали или на какой странице это было'
        },
        {
            id: 'other', label: 'Другая ошибка', short: 'Ошибка',
            details: [],
            place: { title: false, episode: true, player: false },
            hint: 'Что делали и что увидели'
        },
        {
            id: 'idea', label: 'Идея или пожелание', short: 'Идея', kind: 'idea',
            details: [],
            hint: 'Что хотелось бы добавить или изменить'
        }
    ];

    // Ни один вариант не подошёл: тогда зритель описывает сам
    for (const topic of TOPICS) if (topic.details.length) topic.details.push(OTHER);

    // Общие вопросы для ошибок: чья это ошибка и насколько она устойчива
    const WITHOUT = ['Без Anime+ работает', 'Без Anime+ тоже не работает', 'Не проверено'];
    const REPEAT = ['Каждый раз', 'Иногда', 'Один раз'];

    const MIN_TEXT = 10;
    // Сервер принимает до 2000 знаков, остальное место у ответов
    const MAX_TEXT = 1300;
    const MAX_FIELD = 120;
    const MAX_MESSAGE = 2000;

    const byId = (id) => TOPICS.find(t => t.id === id) || null;
    const isBug = (topic) => !!topic && topic.kind !== 'idea';
    const clean = (value, max = MAX_FIELD) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);

    /** Свой текст обязателен, когда без него письмо пустое: идея, «другая ошибка» или уточнение «Другое» */
    const needsText = (topic, answers) => !topic || !topic.details.length || answers.detail === OTHER;

    /** Каких ответов не хватает: список id полей формы по порядку */
    function missing(answers) {
        const a = answers || {};
        const topic = byId(a.topic);
        if (!topic) return ['topic'];
        const gaps = [];
        if (topic.details.length && !clean(a.detail)) gaps.push('detail');
        const place = topic.place;
        if (place) {
            if (!clean(a.site)) gaps.push('site');
            if (place.title && !clean(a.title)) gaps.push('title');
            if (place.player && !clean(a.player)) gaps.push('player');
        }
        if (isBug(topic)) {
            if (!clean(a.without)) gaps.push('without');
            if (!clean(a.repeat)) gaps.push('repeat');
        }
        if (needsText(topic, a) && clean(a.text, MAX_TEXT).length < MIN_TEXT) gaps.push('text');
        return gaps;
    }

    /** Письмо: первая строка идёт в тему, ниже ответы по строке, в конце свой текст зрителя */
    function compose(answers) {
        const a = answers || {};
        const topic = byId(a.topic);
        const text = String(a.text || '').replace(/\r\n?/g, '\n').trim().slice(0, MAX_TEXT);
        // У идеи вопросов нет: тема письма из первой строки её текста
        if (!isBug(topic)) return { kind: 'idea', message: text };
        const detail = clean(a.detail);
        const site = clean(a.site);
        const title = clean(a.title);
        const head = [topic.short + (detail && detail !== OTHER ? `: ${detail.toLowerCase()}` : ''), site, title].filter(Boolean).join(' · ');
        const place = topic.place || {};
        const rows = [
            ['Что случилось', `${topic.label}${detail ? `, ${detail.toLowerCase()}` : ''}`],
            ['Сайт', site],
            ['Тайтл', title],
            ['Серия', 'episode' in place ? clean(a.episode, 20) : ''],
            ['Плеер', 'player' in place ? clean(a.player) : ''],
            ['Без Anime+', clean(a.without).replace(/^Без Anime\+ /, '')],
            ['Повторяется', clean(a.repeat).toLowerCase()]
        ];
        const lines = [head, '', ...rows.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`)];
        if (text) lines.push('', text);
        return { kind: 'bug', message: lines.join('\n').slice(0, MAX_MESSAGE) };
    }

    const api = { TOPICS, PLAYERS, UNKNOWN_PLAYER, OTHER, WITHOUT, REPEAT, MIN_TEXT, MAX_TEXT, byId, isBug, missing, compose };
    root.AgSupportQuiz = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
