// Вопросы формы поддержки: чего не хватает и как ответы складываются в письмо
const test = require('node:test');
const assert = require('node:assert/strict');
const { read } = require('./helpers');
const Quiz = require('../options/support-quiz.js');

const full = { topic: 'player', detail: 'Ошибка в плеере', site: 'AnimeGO', title: 'Фрирен', episode: '3', player: 'Kodik', without: 'Не проверено', repeat: 'Иногда', text: '' };

test('ошибке нужны тема, уточнение, сайт, тайтл, плеер и две проверки', () => {
    assert.deepEqual(Quiz.missing({}), ['topic']);
    assert.deepEqual(Quiz.missing({ topic: 'skip' }), ['detail', 'site', 'title', 'player', 'without', 'repeat']);
    assert.deepEqual(Quiz.missing(full), []);
    assert.deepEqual(Quiz.missing({ ...full, title: '   ' }), ['title']);
});

test('свой текст обязателен, только когда без него письмо пустое', () => {
    assert.deepEqual(Quiz.missing({ ...full, detail: Quiz.OTHER }), ['text']);
    assert.deepEqual(Quiz.missing({ ...full, detail: Quiz.OTHER, text: 'После рекламы видео идёт без звука' }), []);
    assert.deepEqual(Quiz.missing({ topic: 'idea', text: 'коротко' }), ['text']);
    assert.deepEqual(Quiz.missing({ topic: 'idea', text: 'Хочу тёмную тему для расписания' }), []);
});

test('у каждой темы с уточнениями есть «Другое», у тем без места нет вопросов о плеере', () => {
    for (const t of Quiz.TOPICS) if (t.details.length) assert.equal(t.details.at(-1), Quiz.OTHER, t.id);
    assert.ok(!Quiz.missing({ topic: 'shiki', detail: 'Серии не отмечаются', site: 'Jut-Su', without: 'Не проверено', repeat: 'Иногда' }).length);
});

test('письмо: тема в первой строке, ответы по строке, текст зрителя в конце', () => {
    const { kind, message } = Quiz.compose({ ...full, text: 'Пишет «ошибка воспроизведения»' });
    assert.equal(kind, 'bug');
    assert.equal(message, [
        'Плеер: ошибка в плеере · AnimeGO · Фрирен',
        '',
        'Что случилось: Плеер не грузится или не играет, ошибка в плеере',
        'Сайт: AnimeGO',
        'Тайтл: Фрирен',
        'Серия: 3',
        'Плеер: Kodik',
        'Без Anime+: Не проверено',
        'Повторяется: иногда',
        '',
        'Пишет «ошибка воспроизведения»'
    ].join('\n'));
    // Плеер и серию не спрашивали: в письме их нет, даже если в форме что-то осталось
    assert.doesNotMatch(Quiz.compose({ ...full, topic: 'shiki', detail: 'Не получается войти' }).message, /Плеер: Kodik|Серия:/);
});

test('идея уходит своим текстом, без анкеты', () => {
    assert.deepEqual(Quiz.compose({ topic: 'idea', text: ' Хочу тёмную тему \r\nдля расписания ', site: 'Jut-Su' }), { kind: 'idea', message: 'Хочу тёмную тему \nдля расписания' });
});

test('письмо укладывается в лимит сервера при самых длинных ответах', () => {
    const long = 'я'.repeat(5000);
    const { message } = Quiz.compose({ ...full, detail: Quiz.OTHER, title: long, site: long, text: long });
    const server = read('server/timings/src/feedback.js');
    const max = Number(server.match(/const MAX_LEN = (\d+)/)[1]);
    assert.ok(message.length <= max, `${message.length} > ${max}`);
});

test('плееры формы те же, что знает оболочка плеера', () => {
    const names = [...read('modules/player/adapters.js').matchAll(/^\s{8}name: '([^']+)'/gm)].map(m => m[1]);
    assert.deepEqual([...Quiz.PLAYERS].sort(), [...new Set(names)].sort());
});
