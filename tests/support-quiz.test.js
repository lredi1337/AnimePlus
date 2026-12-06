// Форма поддержки: чего не хватает и как ответы складываются в письмо
const test = require('node:test');
const assert = require('node:assert/strict');
const { read } = require('./helpers');
const Quiz = require('../options/support-quiz.js');

const full = { kind: 'bug', site: 'AnimeGO', title: 'Фрирен', episode: '3', player: 'Kodik', text: 'Пишет «ошибка воспроизведения»' };

test('ошибке нужны сайт, тайтл, плеер и описание; серия необязательна', () => {
    assert.deepEqual(Quiz.missing({ kind: 'bug' }), ['site', 'title', 'player', 'text']);
    assert.deepEqual(Quiz.missing(full), []);
    assert.deepEqual(Quiz.missing({ ...full, episode: '' }), []);
    assert.deepEqual(Quiz.missing({ ...full, title: '   ', text: 'не работ' }), ['title', 'text']);
});

test('не на сайте тайтл и плеер не спрашиваются и в письмо не попадают', () => {
    const a = { kind: 'bug', site: Quiz.NO_SITE, title: 'Фрирен', player: 'Kodik', text: 'Расписание пустое' };
    assert.deepEqual(Quiz.missing({ ...a, title: '', player: '' }), []);
    assert.equal(Quiz.compose(a).message, `${Quiz.NO_SITE}\nСайт: ${Quiz.NO_SITE}\n\nРасписание пустое`);
});

test('идее нужен только текст, уходит без анкеты', () => {
    assert.deepEqual(Quiz.missing({ kind: 'idea', text: 'коротко' }), ['text']);
    assert.deepEqual(Quiz.missing({ kind: 'idea', text: 'Хочу тёмную тему для расписания' }), []);
    assert.deepEqual(Quiz.compose({ kind: 'idea', text: ' Хочу тёмную тему \r\nдля расписания ', site: 'Jut-Su' }), { kind: 'idea', message: 'Хочу тёмную тему \nдля расписания' });
});

test('письмо: «где» в теме и по строке, текст зрителя в конце', () => {
    assert.deepEqual(Quiz.compose(full), {
        kind: 'bug',
        message: 'AnimeGO · Фрирен\nСайт: AnimeGO\nТайтл: Фрирен\nСерия: 3\nПлеер: Kodik\n\nПишет «ошибка воспроизведения»'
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
