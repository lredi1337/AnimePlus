// Древо исправлений (options/fix-tree.js): ветви по местам ошибки, шаги, голос под последним «исправлено»
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { read } = require('./helpers');

const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));

const step = (id, status, extra = {}) => ({ id, status, text: '', version: '', ts: id * 1000, likes: 0, dislikes: 0, ...extra });
const DATA = {
    fixes: [
        { id: 1, area: 'player', title: 'Серия перематывается на две', report: 'Kodik, AnimeGO', image: 555, created: 1, updates: [step(10, 'working'), step(11, 'fixed', { version: '16.6.1', likes: 2, dislikes: 1 })] },
        { id: 2, area: 'site', title: '<img src=x onerror="window.hacked=1">', report: '<b>жирный</b>', image: null, created: 2, updates: [step(20, 'fixed'), step(21, 'working', { text: 'Снова смотрю' })] },
        { id: 3, area: 'idea', title: 'Тёмная тема расписания', report: '', image: null, created: 3, updates: [step(30, 'declined')] }
    ]
};

async function mount({ data = DATA, vote = undefined, myVotes = undefined, fail = false, readOnlyNote } = {}) {
    const dom = new JSDOM('<!doctype html><body><div id="tree"></div></body>', { url: 'chrome-extension://test/options.html', runScripts: 'outside-only' });
    const w = dom.window;
    const calls = [];
    w.fetch = async (url) => {
        calls.push(url);
        if (fail) throw new Error('offline');
        return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(data)) };
    };
    w.eval(read('options/fix-tree.js'));
    const tree = w.AgFixTree.mount(w.document.getElementById('tree'), { vote, myVotes, readOnlyNote });
    await tick();
    return { w, doc: w.document, calls, tree };
}
const card = (doc, title) => [...doc.querySelectorAll('.fix')].find(c => c.querySelector('.fix-title').textContent === title);

test('ветви по местам ошибки, шаги по порядку, статус по последнему шагу', async () => {
    const { doc, calls } = await mount();
    assert.match(calls[0], /\/v1\/fixes$/);
    assert.deepEqual([...doc.querySelectorAll('.fix-branch-title')].map(h => h.firstChild.textContent), ['Плеер', 'Сайт', 'Идеи']);
    const first = card(doc, 'Серия перематывается на две');
    assert.equal(first.querySelector('summary .fix-status').textContent, 'Исправлено');
    assert.deepEqual([...first.querySelectorAll('.fix-step .fix-status')].map(s => s.textContent), ['В работе', 'Исправлено']);
    assert.match(first.querySelector('summary').textContent, /в 16\.6\.1/);
    assert.match(first.querySelector('.fix-shot img').src, /\/v1\/fixes\/1\/image\?v=555$/);
    assert.equal(card(doc, 'Тёмная тема расписания').querySelector('summary .fix-status').textContent, 'Не исправляем');
});

test('текст с сервера остаётся текстом: разметка не выполняется', async () => {
    const { w, doc } = await mount();
    const evil = card(doc, '<img src=x onerror="window.hacked=1">');
    assert.ok(evil, 'заголовок показан как есть');
    assert.equal(evil.querySelector('summary img'), null);
    assert.equal(evil.querySelector('.fix-text b'), null);
    assert.equal(evil.querySelector('.fix-report .fix-text').textContent, '<b>жирный</b>');
    assert.equal(w.hacked, undefined);
});

test('голосуют только за последний шаг «исправлено»', async () => {
    const { doc } = await mount({ vote: async () => ({ likes: 0, dislikes: 0 }) });
    assert.equal(card(doc, 'Серия перематывается на две').querySelectorAll('.fix-vote').length, 1);
    assert.equal(card(doc, '<img src=x onerror="window.hacked=1">').querySelectorAll('.fix-vote').length, 0, 'после «исправлено» снова «в работе»');
    assert.equal(card(doc, 'Тёмная тема расписания').querySelectorAll('.fix-vote').length, 0);
});

test('дизлайк открывает комментарий и уходит вместе с ним, повторное нажатие снимает голос', async () => {
    const sent = [];
    const { doc } = await mount({
        vote: async (id, value, comment) => { sent.push([id, value, comment]); return { likes: 2, dislikes: value === -1 ? 2 : 1 }; },
        myVotes: async () => ({})
    });
    let fix = card(doc, 'Серия перематывается на две');
    fix.querySelector('.fix-btn.bad').click();
    assert.equal(sent.length, 0, 'сначала спрашиваем, что осталось');
    const comment = fix.querySelector('.fix-comment');
    assert.equal(comment.hidden, false);
    comment.querySelector('textarea').value = 'Снова через одну, серия 3';
    comment.querySelector('button').click();
    await tick();
    assert.deepEqual(sent, [[11, -1, 'Снова через одну, серия 3']]);
    fix = card(doc, 'Серия перематывается на две');
    assert.equal(fix.open, true, 'карточка осталась открытой');
    assert.equal(fix.querySelector('.fix-btn.bad').getAttribute('aria-pressed'), 'true');
    assert.match(fix.querySelector('.fix-btn.bad').textContent, /2/);
    assert.match(fix.querySelector('.fix-vote-result').textContent, /посмотрит/);
    fix.querySelector('.fix-btn.bad').click();
    await tick();
    assert.deepEqual(sent[1], [11, 0, '']);
});

test('свой прежний голос отмечен, ошибка сервера понятна и кнопки снова работают', async () => {
    const { doc } = await mount({
        myVotes: async () => ({ 11: 1 }),
        vote: async () => { throw Object.assign(new Error('x'), { status: 429 }); }
    });
    const fix = card(doc, 'Серия перематывается на две');
    const like = fix.querySelector('.fix-btn:not(.bad)');
    assert.equal(like.getAttribute('aria-pressed'), 'true');
    like.click();
    await tick();
    assert.match(fix.querySelector('.fix-vote-result').textContent, /слишком много/);
    assert.equal(like.disabled, false);
});

test('запись обновилась, пока зритель голосовал: список перезагружается', async () => {
    const { doc, calls } = await mount({ vote: async () => { throw Object.assign(new Error('x'), { status: 409 }); } });
    card(doc, 'Серия перематывается на две').querySelector('.fix-btn:not(.bad)').click();
    await tick();
    assert.equal(calls.length, 2);
});

test('на странице поддержки только счёт и подсказка, где голосовать', async () => {
    const { doc } = await mount({ readOnlyNote: 'Голосовать можно в расширении' });
    assert.equal(doc.querySelectorAll('.fix-btn').length, 0);
    assert.match(doc.querySelector('.fix-note').textContent, /в расширении/);
    assert.match(card(doc, 'Серия перематывается на две').querySelector('.fix-vote').textContent, /👍 2.*👎 1/);
});

test('фильтр показывает одну ветвь, пустой список и сбой сети объяснены', async () => {
    const { doc } = await mount();
    const chip = [...doc.querySelectorAll('.fix-filter')].find(b => b.textContent.startsWith('Идеи'));
    assert.deepEqual([...doc.querySelectorAll('.fix-filter')].map(b => b.firstChild.textContent), ['Все', 'Плеер', 'Сайт', 'Идеи'], 'пустых ветвей в фильтре нет');
    chip.click();
    assert.deepEqual([...doc.querySelectorAll('.fix-title')].map(t => t.textContent), ['Тёмная тема расписания']);
    assert.equal([...doc.querySelectorAll('.fix-filter')].find(b => b.textContent.startsWith('Идеи')).getAttribute('aria-pressed'), 'true');

    const empty = await mount({ data: { fixes: [] } });
    assert.match(empty.doc.querySelector('.fix-empty').textContent, /пока нет/);
    const offline = await mount({ fail: true });
    assert.match(offline.doc.getElementById('tree').textContent, /Не удалось загрузить/);
    assert.ok(offline.doc.querySelector('#tree button'), 'можно повторить');
});
