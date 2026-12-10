// Страница поддержки на GitHub Pages (ссылка из Chrome Web Store): те же вопросы, что в расширении
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { read } = require('./helpers');

const tick = (ms = 30) => new Promise(r => setTimeout(r, ms));

// Сборка кладёт вопросы и список сайтов рядом со страницей: здесь они берутся из расширения
const SOURCES = { 'sites.js': 'modules/shared/sites.js', 'support-quiz.js': 'options/support-quiz.js', 'support.js': 'pages/support.js', 'fix-tree.js': 'options/fix-tree.js' };

function openPage() {
    const html = read('pages/index.html').replace(/<script src="[^"]+"><\/script>/g, '');
    const dom = new JSDOM(html, { url: 'https://lredi1337.github.io/AnimePlus/', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    w.Element.prototype.scrollIntoView = () => {};
    const calls = [];
    w.fetch = async (url, options) => { calls.push({ url, body: JSON.parse(options.body) }); return { ok: true, status: 200, json: async () => ({ ok: true }) }; };
    for (const file of Object.values(SOURCES)) w.eval(read(file));
    return { w, doc: w.document, calls };
}
const choose = (w, doc, group, value) => {
    const input = [...doc.querySelectorAll(`input[name="${group}"]`)].find(i => i.value === value);
    input.checked = true;
    input.dispatchEvent(new w.Event('change', { bubbles: true }));
};
const set = (w, doc, id, value) => {
    const el = doc.getElementById(id);
    el.value = value;
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
};
const submit = (w, doc) => doc.getElementById('feedbackForm').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));

test('страница подключает файлы, которые сборка кладёт рядом', () => {
    const html = read('pages/index.html');
    // С core.autocrlf=true в рабочей копии Windows строки кончаются на \r\n
    const workflow = read('.github/workflows/pages.yml').replace(/\r\n/g, '\n');
    const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map(m => m[1]);
    assert.deepEqual(scripts, Object.keys(SOURCES));
    for (const [name, source] of Object.entries(SOURCES)) {
        if (source.startsWith('pages/')) continue;
        assert.ok(workflow.includes(`cp ${source} pages/${name}`), `сборка копирует ${source}`);
        assert.ok(workflow.includes(`      - ${source}\n`), `правка ${source} пересобирает страницу`);
    }
});

test('страница поддержки: те же варианты, поля «где» по ответу', () => {
    const { w, doc } = openPage();
    const Quiz = require('../options/support-quiz.js');
    assert.deepEqual([...doc.querySelectorAll('input[name="quiz-topic"]')].map(i => i.value), Quiz.TOPICS.map(t => t.id));
    assert.equal(doc.querySelector('.q[data-q="place"]').hidden, true);
    assert.equal(doc.getElementById('quizActions').hidden, true);
    choose(w, doc, 'quiz-topic', 'player');
    const fields = [...doc.querySelectorAll('[data-field]')].filter(f => !f.hidden).map(f => f.dataset.field);
    assert.deepEqual(fields, ['site', 'title', 'episode', 'player']);
    assert.ok([...doc.querySelectorAll('#quizSite option')].some(o => o.value === 'Jut-Su'), 'сайты из расширения');
    choose(w, doc, 'quiz-topic', 'idea');
    assert.equal(doc.querySelector('.q[data-q="place"]').hidden, true);
    w.close();
});

test('страница поддержки: без места ошибка не уходит, с ним уходит анкетой', async () => {
    const { w, doc, calls } = openPage();
    choose(w, doc, 'quiz-topic', 'player');
    set(w, doc, 'feedbackMessage', 'Не пропускает опенинг');
    submit(w, doc);
    await tick();
    assert.equal(calls.length, 0);
    assert.deepEqual([...doc.querySelectorAll('.q-missing')].map(el => el.dataset.field), ['site', 'title', 'player']);
    assert.match(doc.getElementById('feedbackResult').textContent, /отмеченные поля/);

    set(w, doc, 'quizSite', 'AnimeGO');
    set(w, doc, 'quizTitle', 'Фрирен');
    choose(w, doc, 'quiz-player', 'Kodik');
    set(w, doc, 'feedbackContact', '@viewer');
    submit(w, doc);
    await tick();
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/v1\/feedback$/);
    assert.deepEqual(calls[0].body, {
        kind: 'bug',
        message: 'Ошибка в плеере · AnimeGO · Фрирен\nСайт: AnimeGO\nТайтл: Фрирен\nПлеер: Kodik\n\nНе пропускает опенинг',
        contact: '@viewer',
        website: ''
    });
    assert.equal(doc.getElementById('feedbackMessage').value, '');
    assert.match(doc.getElementById('feedbackResult').textContent, /отправлено/);
    w.close();
});

test('страница поддержки: то же предупреждение о публикации и отметка «не публиковать»', async () => {
    const { w, doc, calls } = openPage();
    assert.match(doc.getElementById('feedbackForm').textContent, /без почты, имени и ника/);
    choose(w, doc, 'quiz-topic', 'idea');
    set(w, doc, 'feedbackMessage', 'Хочу тёмную тему для расписания');
    doc.getElementById('feedbackPrivate').checked = true;
    submit(w, doc);
    await tick();
    assert.match(calls[0].body.message, /Не публиковать/);
    w.close();
});
