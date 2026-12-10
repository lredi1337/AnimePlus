// Общий замок переключения серий (modules/shared/episode-switch.js) на подставных часах
const test = require('node:test');
const assert = require('node:assert/strict');
const { read } = require('./helpers');

function load() {
    const sandbox = {};
    new Function('globalThis', read('modules/shared/episode-switch.js'))(sandbox);
    return sandbox.AgEpisodeSwitch;
}

function gate() {
    const api = load();
    let clock = 1000000;
    const notes = [];
    const g = api.create({ now: () => clock, note: (where, detail) => notes.push(`${where} ${detail}`) });
    return { g, api, notes, wait: (ms) => { clock += ms; } };
}

const LIST = ['1', '2', '3', '4', '5', '6'];

test('переход идёт к номеру соседней серии, вторая команда до загрузки отсекается', () => {
    const { g, notes } = gate();
    assert.deepEqual({ ...g.request({ dir: 'next', current: '3', list: LIST, source: 'key' }) }, { to: '4' });
    assert.equal(g.request({ dir: 'next', current: '4', list: LIST, source: 'end' }), null);
    assert.ok(notes.some(n => /drop-locked end 3>4 key/.test(n)), notes.join('\n'));
});

test('новая серия загрузилась — замок снят, следующая команда идёт с неё', () => {
    const { g } = gate();
    g.request({ dir: 'next', current: '3', list: LIST, source: 'button' });
    assert.equal(g.done({ episode: '4', fresh: false }), false, 'сообщение старой серии замок не снимает');
    assert.equal(g.done({ episode: '3', fresh: true }), false, 'не та серия');
    assert.equal(g.done({ episode: '4', fresh: true }), true);
    assert.deepEqual({ ...g.request({ dir: 'next', current: '4', list: LIST, source: 'button' }) }, { to: '5' });
});

test('новая серия так и не сообщила о себе: замок снимается по тайм-ауту', () => {
    const { g, api, wait } = gate();
    g.request({ dir: 'next', current: '3', list: LIST, source: 'media' });
    wait(api.LOCK_MS - 1);
    assert.equal(g.busy(), true);
    wait(1);
    assert.equal(g.busy(), false);
});

test('на последней серии команда ничего не делает и не запирает', () => {
    const { g } = gate();
    assert.deepEqual({ ...g.request({ dir: 'next', current: '6', list: LIST }) }, { edge: true });
    assert.equal(g.busy(), false);
    assert.deepEqual({ ...g.request({ dir: 'prev', current: '6', list: LIST }) }, { to: '5' });
});

test('номер неизвестен: остаётся только замок', () => {
    const { g } = gate();
    assert.deepEqual({ ...g.request({ dir: 'next', source: 'end' }) }, { to: null });
    assert.equal(g.request({ dir: 'next', source: 'end' }), null);
    assert.equal(g.done({ fresh: true }), true);
});

test('команда со старой серии: повтор и опоздавшая команда записываются, но не исполняются', () => {
    const { g, notes, api } = gate();
    assert.equal(g.request({ dir: 'next', from: '3', current: '4', list: LIST, source: 'end', changedAt: 1000000 - 500 }), null);
    assert.equal(g.request({ dir: 'next', from: '2', current: '4', list: LIST, source: 'key', changedAt: 1000000 - 500 }), null);
    assert.ok(notes.some(n => /drop-repeat end 3>4/.test(n)));
    assert.ok(notes.some(n => /drop-stale key 2>4/.test(n)));
    // Серия сменилась давно: номер, с которым кадр открылся, устарел, а команда — новая
    assert.deepEqual({ ...g.request({ dir: 'next', from: '3', current: '4', list: LIST, source: 'key', changedAt: 1000000 - api.STALE_MS }) }, { to: '5' });
});

test('серия ушла дальше цели без зрителя — возврат на цель один раз, и он записан', () => {
    const { g, notes, wait } = gate();
    g.request({ dir: 'next', current: '3', list: LIST, source: 'end' });
    g.done({ episode: '4', fresh: true });
    assert.equal(g.check('4', LIST), null);
    wait(3000);
    assert.equal(g.check('5', LIST), '4');
    assert.ok(notes.some(n => /back after 5>4/.test(n)), notes.join('\n'));
    // Сайт упорно уводит дальше: спорить с ним бесконечно нельзя
    g.done({ episode: '4', fresh: true });
    assert.equal(g.check('5', LIST), null);
});

test('серия ушла дальше ещё до загрузки цели — тоже возврат', () => {
    const { g } = gate();
    g.request({ dir: 'next', current: '3', list: LIST, source: 'end' });
    assert.equal(g.check('5', LIST), '4');
});

test('«назад» тоже под слежкой: дальше значит меньше', () => {
    const { g } = gate();
    g.request({ dir: 'prev', current: '4', list: LIST });
    g.done({ episode: '3', fresh: true });
    assert.equal(g.check('2', LIST), '3');
});

test('после слежки серия меняется как угодно', () => {
    const { g, api, wait } = gate();
    g.request({ dir: 'next', current: '3', list: LIST });
    g.done({ episode: '4', fresh: true });
    wait(api.GUARD_MS);
    assert.equal(g.check('6', LIST), null);
});

test('зритель сам выбрал серию или нажал что-то сам — серию не возвращаем', () => {
    const picked = gate();
    picked.g.request({ dir: 'next', current: '3', list: LIST });
    picked.g.viewer();
    assert.equal(picked.g.busy(), false);
    assert.equal(picked.g.check('6', LIST), null);

    const touched = gate();
    touched.g.request({ dir: 'next', current: '3', list: LIST });
    touched.g.touched();
    assert.equal(touched.g.check('6', LIST), null);
    assert.equal(touched.g.request({ dir: 'next', current: '4', list: LIST }), null, 'повтор команды замок по-прежнему отсекает');
});

test('команду исполняет другая сторона: здесь только замок, вернувшуюся команду можно исполнить', () => {
    const { g } = gate();
    g.request({ dir: 'next', current: '3', remote: true });
    assert.equal(g.request({ dir: 'next', current: '3' }), null);
    g.takeBack();
    assert.deepEqual({ ...g.request({ dir: 'next', current: '3', list: LIST }) }, { to: '4' });
});
