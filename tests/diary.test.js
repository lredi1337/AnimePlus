// Дневник просмотра: записи, подсчёты и страница (modules/shared/diary.js, home/diary.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { read } = require('./helpers');

function load() {
    const sandbox = {};
    new Function('globalThis', read('modules/shared/diary.js'))(sandbox);
    return sandbox.AgDiary;
}
const D = load();

// Местное время: дневник делит дни по часам зрителя
const at = (day, hour = 20, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const item = (episode, extra = {}) => ({ id: 1, episode: String(episode), russian: 'Фрирен', name: 'Frieren', poster: 'https://a.ru/p.jpg', url: 'https://animego.me/anime/f-1', seconds: 1420, ...extra });
const filled = (...rows) => rows.reduce((diary, [ts, episode, extra]) => D.add(diary, item(episode, extra), ts), D.clean());

test('серия записывается с названием один раз за день, в другой день снова', () => {
    const diary = filled([at(20, 10), 1], [at(20, 23), 1], [at(21), 1], [at(21, 21), 2]);
    assert.deepEqual(diary.log.map(r => [r.ep, r.ts]), [['1', at(20, 23)], ['1', at(21)], ['2', at(21, 21)]]);
    assert.equal(Object.keys(diary.titles).length, 1);
    assert.equal(diary.titles['id:1'].russian, 'Фрирен');
});

test('тайтл без номера на Shikimori узнаётся по названию, без названия и серии не пишется', () => {
    const diary = filled([at(20), 1, { id: null }], [at(20, 21), 2, { id: null }]);
    assert.deepEqual(Object.keys(diary.titles), ['t:фрирен']);
    assert.equal(D.add(diary, item(3, { russian: '', name: '' }), at(20)).log.length, 2);
    assert.equal(D.add(diary, item(''), at(20)).log.length, 2);
});

test('дни: свежие сверху, серии одного тайтла собраны в строку', () => {
    const diary = filled([at(20), 5], [at(21, 18), 3], [at(21, 19), 4], [at(21, 20), 7], [at(21, 21), 5],
        [at(21, 22), 1, { id: 2, russian: 'Бибоп' }]);
    const days = D.byDay(diary);
    assert.deepEqual(days.map(d => [new Date(d.day).getDate(), d.count, d.seconds]), [[21, 5, 7100], [20, 1, 1420]]);
    assert.deepEqual(days[0].groups.map(g => [g.title.russian, D.episodeText(g.episodes)]), [['Бибоп', 'Серия 1'], ['Фрирен', 'Серии 3–5, 7']]);
});

test('подсчёты: неделя, месяц, всего, часы и дни подряд', () => {
    const diary = filled([at(1), 1], [at(10), 2], [at(24), 3], [at(25), 4], [at(26, 1), 5]);
    const s = D.stats(diary, at(26, 23));
    assert.deepEqual([s.week, s.month, s.total, s.streak], [3, 5, 5, 3]);
    assert.equal(s.seconds, 7100);
    assert.equal(s.last30.length, 30);
    assert.deepEqual(s.last30.slice(-3).map(d => d.count), [1, 1, 1]);
    // Сегодня ещё не смотрели: вчерашний ряд не обрывается
    assert.equal(D.stats(diary, at(27, 9)).streak, 3);
    assert.equal(D.stats(diary, at(28, 9)).streak, 0);
});

test('строку можно убрать: остальные записи и названия остаются', () => {
    const diary = filled([at(20), 1], [at(20, 21), 2], [at(21), 1, { id: 2, russian: 'Бибоп' }]);
    const group = D.byDay(diary)[1].groups[0];
    const next = D.remove(diary, group.key, group.stamps);
    assert.deepEqual(next.log.map(r => r.key), ['id:2']);
    assert.deepEqual(Object.keys(next.titles), ['id:2']);
});

test('копии складываются без повторов, мусор из файла отбрасывается', () => {
    const mine = filled([at(20), 1], [at(21), 2]);
    const theirs = filled([at(20, 22), 1], [at(22), 3]);
    assert.deepEqual(D.merge(mine, theirs).log.map(r => r.ep), ['1', '2', '3']);
    const dirty = D.clean({ titles: { 'id:1': { russian: 'A', url: 'javascript:alert(1)' }, bad: null },
        log: [{ ts: at(20), key: 'id:1', ep: '1' }, { ts: 'x', key: 'id:1', ep: '2' }, { ts: at(20), key: 'нет', ep: '1' }, null] });
    assert.equal(dirty.log.length, 1);
    assert.equal(dirty.titles['id:1'].url, '');
});

// ---------- Страница дневника ----------

async function openPage(store) {
    const dom = new JSDOM(read('home/diary.html'), { url: 'chrome-extension://test/home/diary.html', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    const sent = [], listeners = [];
    w.chrome = {
        storage: { local: { get: async () => structuredClone(store) }, onChanged: { addListener: (fn) => listeners.push(fn) } },
        runtime: { sendMessage: async (message) => {
            sent.push(message);
            if (message.action === 'diary_remove') {
                store.ag_diary_v1 = D.remove(store.ag_diary_v1, message.key, message.stamps);
                listeners.forEach(fn => fn({ ag_diary_v1: {} }, 'local'));
            }
            return { success: true };
        } }
    };
    for (const file of ['modules/shared/diary.js', 'home/diary.js']) w.eval(read(file));
    await new Promise(r => setTimeout(r, 30));
    const $ = (s) => w.document.querySelector(s);
    const all = (s) => [...w.document.querySelectorAll(s)];
    return { dom, w, $, all, sent };
}

test('страница: счётчики, дни, ссылка на тайтл и удаление строки', async () => {
    const now = Date.now();
    const store = { ag_diary_v1: D.add(D.add(D.clean(), item(1, { russian: '<i>Фрирен</i>' }), now - 1000), item(2, { russian: '<i>Фрирен</i>' }), now) };
    const page = await openPage(store);
    assert.equal(page.$('#empty').hidden, true);
    assert.deepEqual(page.all('#stats dd').map(e => e.textContent), ['2', '2', '2', '1']);
    assert.equal(page.all('#chart .bar').length, 30);
    assert.equal(page.$('.day h2').textContent.startsWith('Сегодня'), true);
    assert.equal(page.$('.entry b').textContent, '<i>Фрирен</i>', 'название выводится текстом');
    assert.match(page.$('.entry small').textContent, /Серии 1–2/);
    assert.equal(page.$('.entry a').href, 'https://animego.me/anime/f-1');
    page.$('.entry .remove').click();
    assert.equal(page.sent.length, 0, 'первое нажатие только переспрашивает');
    page.$('.entry .remove').click();
    await new Promise(r => setTimeout(r, 30));
    assert.equal(page.sent[0].action, 'diary_remove');
    assert.equal(page.$('#empty').hidden, false);
    assert.equal(page.all('.day').length, 0);
    page.dom.window.close();
});

test('пустой дневник объясняет, когда появится запись', async () => {
    const page = await openPage({});
    assert.equal(page.$('#empty').hidden, false);
    assert.equal(page.$('#overview').hidden, true);
    page.dom.window.close();
});

test('длинный дневник открывается частями', async () => {
    let diary = D.clean();
    for (let i = 0; i < 20; i++) diary = D.add(diary, item(i + 1), Date.now() - i * 86400000);
    const page = await openPage({ ag_diary_v1: diary });
    assert.equal(page.all('.day').length, 14);
    assert.equal(page.$('#more').hidden, false);
    page.$('#more').click();
    assert.equal(page.all('.day').length, 20);
    assert.equal(page.$('#more').hidden, true);
    page.dom.window.close();
});
