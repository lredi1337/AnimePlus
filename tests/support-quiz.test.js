// Форма поддержки: чего не хватает и как ответы складываются в письмо
const test = require('node:test');
const assert = require('node:assert/strict');
const { read } = require('./helpers');
const Quiz = require('../options/support-quiz.js');

const full = { topic: 'player', site: 'AnimeGO', title: 'Фрирен', episode: '3', player: 'Kodik', text: 'Пишет «ошибка воспроизведения»' };

test('без выбора «что случилось» отправлять нечего', () => {
    assert.deepEqual(Quiz.missing({ text: 'Что-то не работает совсем' }), ['topic']);
});

test('ошибке в плеере нужны сайт, тайтл, плеер и описание; серия необязательна', () => {
    assert.deepEqual(Quiz.missing({ topic: 'player' }), ['site', 'title', 'player', 'text']);
    assert.deepEqual(Quiz.missing(full), []);
    assert.deepEqual(Quiz.missing({ ...full, episode: '' }), []);
    assert.deepEqual(Quiz.missing({ ...full, title: '   ', text: 'не работ' }), ['title', 'text']);
});

test('у остальных мест спрашивается только своё', () => {
    assert.deepEqual(Quiz.missing({ topic: 'site', text: 'Поиск ничего не находит' }), ['site']);
    assert.deepEqual(Quiz.missing({ topic: 'site', site: 'Jut-Su', text: 'Поиск ничего не находит' }), []);
    assert.deepEqual(Quiz.missing({ topic: 'shiki', text: 'Серии не отмечаются' }), []);
    assert.deepEqual(Quiz.missing({ topic: 'ext', text: 'Расписание пустое' }), []);
    // Что осталось в скрытых полях, в письмо не попадает
    assert.equal(Quiz.compose({ ...full, topic: 'ext', text: 'Расписание пустое' }).message, 'Окно расширения, расписание, настройки\n\nРасписание пустое');
    assert.equal(Quiz.compose({ ...full, topic: 'site' }).message, 'Ошибка на сайте · AnimeGO · Фрирен\nСайт: AnimeGO\nТайтл: Фрирен\n\nПишет «ошибка воспроизведения»');
});

test('идее нужен только текст, уходит без анкеты', () => {
    assert.deepEqual(Quiz.missing({ topic: 'idea', text: 'коротко' }), ['text']);
    assert.deepEqual(Quiz.compose({ topic: 'idea', text: ' Хочу тёмную тему \r\nдля расписания ', site: 'Jut-Su' }), { kind: 'idea', message: 'Хочу тёмную тему \nдля расписания' });
});

test('письмо: место в теме и по строке, текст зрителя в конце', () => {
    assert.deepEqual(Quiz.compose(full), {
        kind: 'bug',
        message: 'Ошибка в плеере · AnimeGO · Фрирен\nСайт: AnimeGO\nТайтл: Фрирен\nСерия: 3\nПлеер: Kodik\n\nПишет «ошибка воспроизведения»'
    });
});

test('письмо укладывается в лимит сервера при самых длинных ответах', () => {
    const long = 'я'.repeat(5000);
    const { message } = Quiz.compose({ ...full, title: long, site: long, text: long });
    const max = Number(read('server/timings/src/feedback.js').match(/const MAX_LEN = (\d+)/)[1]);
    assert.ok(message.length <= max, `${message.length} > ${max}`);
});

test('плееры формы те же, что знает оболочка плеера', () => {
    const names = [...read('modules/player/adapters.js').matchAll(/^\s{8}name: '([^']+)'/gm)].map(m => m[1]);
    assert.deepEqual([...Quiz.PLAYERS].sort(), [...new Set(names)].sort());
});

// Письмо без личных данных может попасть в «Что исправлено» (options/fix-tree.js). Кто против, ставит отметку,
// и разработчик видит её в конце письма
test('отметка «не публиковать» видна в конце письма, без неё письмо прежнее', () => {
    assert.match(Quiz.compose({ ...full, private: true }).message, /\n\nНе публиковать в «Что исправлено»$/);
    assert.equal(Quiz.compose({ ...full, private: false }).message, Quiz.compose(full).message);
    const idea = Quiz.compose({ topic: 'idea', text: 'Хочу тёмную тему', private: true });
    assert.equal(idea.message, 'Хочу тёмную тему\n\nНе публиковать в «Что исправлено»');
    const long = 'я'.repeat(5000);
    const { message } = Quiz.compose({ ...full, title: long, site: long, text: long, private: true });
    assert.ok(message.length <= 2000);
    assert.match(message, /Не публиковать/, 'отметка не обрезается лимитом');
});
