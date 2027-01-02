// Вопрос о переносе библиотеки и состояние синхронизации (modules/shared/library-sync.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { read } = require('./helpers');
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)); };

async function setup(t, data, options) {
    const dom = new JSDOM('<div id="box" hidden></div><div id="menu"></div><i id="left"></i>', { url: 'https://extension.test/', runScripts: 'outside-only' });
    const w = dom.window;
    t.after(() => w.close());
    const sent = [];
    w.chrome = {
        storage: { local: { get: async () => data }, onChanged: { addListener() {} } },
        runtime: { sendMessage: async (m) => { sent.push(JSON.parse(JSON.stringify(m))); return { success: true }; } }
    };
    w.eval(read('modules/shared/library.js'));
    w.eval(read('modules/shared/library-sync.js'));
    const box = w.document.getElementById('box');
    const menu = w.document.getElementById('menu'), progress = w.document.getElementById('left');
    w.AgLibrarySync.mount(box, options?.menu ? { ...options, menu, progress } : options);
    await settle();
    return { box, sent, menu, progress };
}
const library = { 1: { id: 1, ru: 'Один', status: 'watching', updatedAt: 1 }, 2: { id: 2, ru: 'Два', status: 'completed', updatedAt: 1 } };
const user = { id: 9, nickname: 'fox' };
const state = (extra = {}) => ({ owner: 9, at: 1000, push: null, base: {}, ...extra });

test('после входа спрашивает о переносе один раз, ответ уходит в фон', async (t) => {
    const data = { ag_library_v1: library, shiki_user: user, ag_library_sync_v1: state() };
    const { box, sent } = await setup(t, data, { onlyQuestion: true });
    assert.equal(box.hidden, false);
    assert.match(box.textContent, /Shikimori \(fox\)\?Там не хватает ваших отметок: 2 тайтла\./);
    assert.deepEqual(sent, [{ action: 'library_sync', auto: true }]);
    box.querySelector('.is-main').click();
    data.ag_library_sync_v1.push = true;
    await settle();
    assert.deepEqual(sent[1], { action: 'library_sync_push', on: true });
    assert.equal(box.hidden, true, 'в окне расширения кроме вопроса ничего нет');
});

test('отказались: вопроса больше нет, отправку можно включить в библиотеке', async (t) => {
    const { box, sent } = await setup(t, { ag_library_v1: library, shiki_user: user, ag_library_sync_v1: state({ push: false }) });
    assert.equal(box.classList.contains('is-question'), false);
    const toggle = box.querySelector('input');
    assert.equal(toggle.checked, false);
    toggle.click();
    await settle();
    assert.deepEqual(sent[1], { action: 'library_sync_push', on: true });
});

test('вход устарел: вместо вопроса просит войти заново', async (t) => {
    const { box } = await setup(t, { ag_library_v1: library, shiki_user: user, shiki_auth_error: true, ag_library_sync_v1: state() });
    assert.equal(box.classList.contains('is-question'), false);
    assert.match(box.textContent, /Войдите заново/);
});

test('без входа предлагает войти только там, где есть кнопка входа', async (t) => {
    let opened = 0;
    const home = await setup(t, { ag_library_v1: library }, { login: () => { opened++; } });
    home.box.querySelector('button').click();
    assert.equal(opened, 1);
    const popup = await setup(t, { ag_library_v1: library }, { onlyQuestion: true });
    assert.equal(popup.box.hidden, true);
});

test('с меню на странице видно только важное: отправка, свежее удаление, ошибка', async (t) => {
    const base = { 1: { s: 'watching' }, 2: { s: 'completed' } };
    const show = (extra) => setup(t, { ag_library_v1: library, shiki_user: user, ag_library_sync_v1: state({ push: true, base, ...extra }) }, { menu: true });
    const calm = await show({});
    assert.equal(calm.box.hidden, true);
    assert.equal(calm.progress.textContent, '');
    assert.match(calm.menu.textContent, /Списки Shikimori загружены.*Обновить сейчас/);
    const busy = await show({ base: {} });
    assert.equal(busy.box.hidden, true);
    assert.equal(busy.progress.textContent, 'отправляем в Shikimori · 2');
    const trash = (ago) => ({ trash: { at: Date.now() - ago, items: [{ record: { id: 5 } }] } });
    const fresh = await show(trash(1000));
    assert.equal(fresh.box.textContent, 'Вернуть убранное · 1');
    const later = await show(trash(36e5));
    assert.equal(later.box.hidden, true);
    assert.match(later.menu.textContent, /Вернуть убранное · 1/);
    const failed = await show({ error: true });
    assert.match(failed.box.textContent, /Shikimori не ответил/);
});
