// Копия данных в файл и обратно (modules/shared/backup.js и раздел «Копия данных» в настройках)
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { read } = require('./helpers');

function load() {
    const sandbox = {};
    for (const file of ['modules/shared/diary.js', 'modules/shared/backup.js']) new Function('globalThis', read(file))(sandbox);
    return sandbox.AgBackup;
}
const B = load();

const title = (id, extra = {}) => ({ id, ru: `Тайтл ${id}`, en: '', poster: '', year: 2024, kind: 'tv', status: 'planned', favorite: false, updatedAt: 1000, ...extra });
const data = () => ({
    ag_library_v1: { 1: title(1, { status: 'watching' }) },
    ag_watch_history: [{ id: 1, russian: 'Тайтл 1', name: '', poster: '', url: 'https://animego.me/anime/a-1', timestamp: 500 }],
    ag_shared_progress: { '1#3': { position: 700, duration: 1420, ts: 500 } },
    ag_finished_episodes_v1: { '1#2': { ts: 400 } },
    ag_seen_eps: { 'тайтл 1': { eps: ['1', '2'], at: 400 } },
    ag_voice_choice: { 'тайтл 1': { voice: 'AniDUB', at: 400 } },
    ag_settings: { autoSkip: false },
    ag_diary_v1: { titles: { 'id:1': { id: 1, russian: 'Тайтл 1', name: '', poster: '', url: '' } }, log: [{ ts: 400, key: 'id:1', ep: '2', sec: 1420 }] },
    shiki_access_token: 'secret', shiki_refresh_token: 'secret', ag_diag_log: ['x']
});

test('в файл попадают списки, история, отметки и настройки, а вход в Shikimori — нет', () => {
    const text = B.create(data(), 1700000000000);
    assert.doesNotMatch(text, /secret|shiki|diag/);
    const file = B.parse(text);
    assert.deepEqual(Object.keys(file.data).sort(), Object.keys(data()).filter(k => B.KEYS.includes(k)).sort());
    assert.deepEqual(B.count(file.data), { library: 1, history: 1, settings: true });
});

test('чужой файл и мусор внутри отклоняются, не ломая библиотеку', () => {
    assert.throws(() => B.parse('не json'), /не похож/);
    assert.throws(() => B.parse('{"a":1}'), /не похож/);
    assert.throws(() => B.parse(JSON.stringify({ app: 'anime-plus', version: 99, data: {} })), /новой версии/);
    const file = B.parse(JSON.stringify({ app: 'anime-plus', version: 1, data: {
        ag_library_v1: { 1: title(1), 2: title(2, { status: 'чужой' }), x: title(3), 4: { id: 4 } },
        ag_watch_history: [null, { russian: 'Опасная', url: 'javascript:alert(1)', timestamp: 1 }, { url: 'https://a.ru' }],
        ag_shared_progress: { '1#3': { position: -5, ts: 1 }, плохой: { position: 1, ts: 1 } },
        shiki_access_token: 'подсунутый'
    } }));
    assert.deepEqual(Object.keys(file.data.ag_library_v1), ['1']);
    assert.deepEqual(file.data.ag_watch_history.map(h => [h.russian, h.url]), [['Опасная', '']]);
    assert.deepEqual(file.data.ag_shared_progress, {});
    assert.equal(file.data.shiki_access_token, undefined);
});

test('загрузка дополняет то, что уже есть: выигрывает более новая запись', () => {
    const current = {
        ag_library_v1: { 1: title(1, { status: 'completed', updatedAt: 9000 }), 2: title(2) },
        ag_watch_history: [{ id: 2, russian: 'Тайтл 2', url: '', timestamp: 900 }],
        ag_shared_progress: { '1#3': { position: 100, ts: 100 } },
        ag_seen_eps: { 'тайтл 1': { eps: ['5'], at: 900 } },
        ag_settings: { playbackRate: 1.5, autoSkip: true }
    };
    const patch = B.merge(current, B.parse(B.create(data(), 1)).data);
    assert.equal(patch.ag_library_v1[1].status, 'completed', 'свежая запись на этом компьютере не затирается старой');
    assert.ok(patch.ag_library_v1[2]);
    assert.deepEqual(patch.ag_watch_history.map(h => h.id), [2, 1]);
    assert.equal(patch.ag_shared_progress['1#3'].position, 700);
    assert.deepEqual(patch.ag_seen_eps['тайтл 1'].eps.sort(), ['1', '2', '5']);
    assert.deepEqual(patch.ag_settings, { playbackRate: 1.5, autoSkip: false }, 'настройки из файла поверх здешних');
});

test('раздел настроек: файл сохраняется, а загрузка спрашивает подтверждение', async () => {
    const { window: w } = new JSDOM(`<button id="backupSave"></button><button id="backupPick"></button><input type="file" id="backupFile">
        <div id="backupAsk" hidden><p id="backupInfo"></p><button id="backupApply"></button><button id="backupCancel"></button></div><p id="backupStatus"></p>`,
        { url: 'https://example.org/', runScripts: 'outside-only' });
    const store = data();
    w.chrome = { storage: { local: {
        get: async (keys) => Object.fromEntries(keys.filter(k => k in store).map(k => [k, structuredClone(store[k])])),
        set: async (patch) => { Object.assign(store, structuredClone(patch)); }
    } } };
    const files = [];
    w.URL.createObjectURL = (blob) => { files.push(blob); return 'blob:copy'; };
    w.URL.revokeObjectURL = () => {};
    const names = [];
    w.HTMLAnchorElement.prototype.click = function () { names.push(this.download); };
    w.eval(read('modules/shared/diary.js'));
    w.eval(read('modules/shared/backup.js'));
    let restored = 0;
    w.AgBackup.mount(w.document, () => { restored++; });
    const $ = (id) => w.document.getElementById(id);
    const tick = () => new Promise(r => setTimeout(r, 20));

    $('backupSave').click();
    await tick();
    assert.match(names[0], /^anime-plus-\d{4}-\d{2}-\d{2}\.json$/);

    const incoming = B.create({ ag_library_v1: { 7: title(7) } }, 1);
    Object.defineProperty($('backupFile'), 'files', { configurable: true, value: [{ size: incoming.length, text: async () => incoming }] });
    $('backupFile').dispatchEvent(new w.Event('change'));
    await tick();
    assert.equal($('backupAsk').hidden, false);
    assert.match($('backupInfo').textContent, /1/);
    assert.equal(store.ag_library_v1[7], undefined, 'без подтверждения ничего не меняется');
    $('backupApply').click();
    await tick();
    assert.ok(store.ag_library_v1[7]);
    assert.ok(store.ag_library_v1[1]);
    assert.equal(restored, 1);
});
