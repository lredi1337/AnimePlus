// modules/shared/backup.js
// Копия данных для переезда на другой компьютер: библиотека, история, отметки серий и настройки в одном файле.
// Вход в Shikimori в файл не попадает: ключи перечислены здесь поимённо.

(function (root) {
    'use strict';

    const APP = 'anime-plus';
    const VERSION = 1;
    const MAX_FILE = 5 * 1024 * 1024;
    const HISTORY_MAX = 5;                        // как в modules/bg-shiki.js
    const PROGRESS_MAX = 400, SEEN_MAX = 300, VOICES_MAX = 300;
    const STATUSES = ['planned', 'watching', 'rewatching', 'completed', 'on_hold', 'dropped'];

    const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
    const isTime = (v) => Number.isFinite(v) && v >= 0;
    const text = (v) => (typeof v === 'string' ? v : '');
    const link = (v) => (/^https?:\/\//i.test(text(v)) ? v : '');
    const entries = (v, ok) => Object.fromEntries(Object.entries(isObject(v) ? v : {})
        .filter(([key, item]) => key !== '__proto__' && isObject(item) && ok(key, item)));

    // Из файла берётся только то, что расширение сможет прочитать: битая запись ломала бы всю библиотеку
    const CLEAN = {
        ag_library_v1: (v) => {
            const good = entries(v, (id, t) => Number(id) > 0 && Number.isSafeInteger(Number(id)) && String(t.id) === id
                && typeof t.ru === 'string' && STATUSES.includes(t.status) && isTime(t.updatedAt));
            for (const t of Object.values(good)) t.poster = link(t.poster);
            return good;
        },
        ag_watch_history: (v) => (Array.isArray(v) ? v : [])
            .filter(h => isObject(h) && (text(h.russian) || text(h.name)) && isTime(h.timestamp))
            .map(h => ({ ...h, url: link(h.url), poster: link(h.poster) })),
        ag_shared_progress: (v) => entries(v, (key, p) => /^\d+#[\w.-]{1,12}$/.test(key) && isTime(p.position) && isTime(p.ts)),
        ag_finished_episodes_v1: (v) => entries(v, (key, p) => key.includes('#') && isTime(p.ts)),
        ag_seen_eps: (v) => entries(v, (key, s) => Array.isArray(s.eps) && isTime(s.at)),
        ag_diary_v1: (v) => root.AgDiary.clean(v),
        ag_voice_choice: (v) => entries(v, (key, c) => !!text(c.voice) && isTime(c.at)),
        ag_settings: (v) => Object.fromEntries(Object.entries(isObject(v) ? v : {}).filter(([key]) => key !== '__proto__'))
    };
    const KEYS = Object.keys(CLEAN);

    const clean = (data) => Object.fromEntries(KEYS.filter(k => data && data[k] != null).map(k => [k, CLEAN[k](data[k])]));

    function create(data, now = Date.now()) {
        return JSON.stringify({ app: APP, version: VERSION, saved: new Date(now).toISOString(), data: clean(data) });
    }

    function parse(source) {
        let file = null;
        try { file = JSON.parse(source); } catch (e) {}
        if (!file || file.app !== APP || !isObject(file.data)) throw new Error('Это не похоже на копию Anime+');
        if (file.version !== VERSION) throw new Error('Копия сделана в более новой версии Anime+: обновите расширение');
        return { saved: text(file.saved), data: clean(file.data) };
    }

    const count = (data) => ({
        library: Object.keys(data.ag_library_v1 || {}).length,
        history: (data.ag_watch_history || []).length,
        settings: !!data.ag_settings
    });

    // Записи по ключам: при совпадении остаётся более новая, при переполнении уходят самые старые
    const newer = (mine, theirs, time, max, join) => {
        const out = { ...(mine || {}) };
        for (const [key, item] of Object.entries(theirs)) {
            const old = out[key];
            if (!old) out[key] = item;
            else if (join) out[key] = join(old, item);
            else if (item[time] > old[time]) out[key] = item;
        }
        if (!max) return out;
        return Object.fromEntries(Object.entries(out).sort((a, b) => b[1][time] - a[1][time]).slice(0, max));
    };
    const sameTitle = (a, b) => (a.id && b.id ? String(a.id) === String(b.id)
        : (!!a.url && a.url === b.url) || (a.russian || a.name) === (b.russian || b.name));

    /** Что записать в хранилище, чтобы добавить копию к нынешним данным */
    function merge(current, incoming) {
        const patch = {};
        const add = (key, value) => { if (incoming[key] != null) patch[key] = value(current[key], incoming[key]); };
        add('ag_library_v1', (a, b) => newer(a, b, 'updatedAt'));
        add('ag_watch_history', (a, b) => [...(Array.isArray(a) ? a.filter(Boolean) : []), ...b]
            .sort((x, y) => y.timestamp - x.timestamp)
            .filter((h, i, all) => all.findIndex(other => sameTitle(h, other)) === i)
            .slice(0, HISTORY_MAX));
        add('ag_shared_progress', (a, b) => newer(a, b, 'ts', PROGRESS_MAX));
        add('ag_finished_episodes_v1', (a, b) => newer(a, b, 'ts', PROGRESS_MAX));
        add('ag_seen_eps', (a, b) => newer(a, b, 'at', SEEN_MAX,
            (x, y) => ({ eps: [...new Set([...(x.eps || []), ...y.eps])], at: Math.max(x.at || 0, y.at) })));
        add('ag_diary_v1', (a, b) => root.AgDiary.merge(a, b));
        add('ag_voice_choice', (a, b) => newer(a, b, 'at', VOICES_MAX));
        add('ag_settings', (a, b) => ({ ...(a || {}), ...b }));
        return patch;
    }

    /** Раздел «Копия данных» в настройках. restored() — после загрузки копии */
    function mount(document, restored) {
        const $ = (id) => document.getElementById(id);
        const storage = chrome.storage.local;
        const status = (value) => { $('backupStatus').textContent = value; };
        let pending = null;
        const close = () => { pending = null; $('backupAsk').hidden = true; $('backupFile').value = ''; };

        $('backupSave').addEventListener('click', async () => {
            try {
                const file = create(await storage.get(KEYS));
                const a = document.createElement('a');
                a.href = URL.createObjectURL(new Blob([file], { type: 'application/json' }));
                a.download = `anime-plus-${new Date().toISOString().slice(0, 10)}.json`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(a.href), 30000);
                status('Файл сохранён в «Загрузки».');
            } catch (e) {
                status('Не удалось сохранить файл.');
            }
        });
        $('backupPick').addEventListener('click', () => $('backupFile').click());
        $('backupFile').addEventListener('change', async () => {
            const file = $('backupFile').files[0];
            close();
            if (!file) return;
            try {
                if (file.size > MAX_FILE) throw new Error('Это не похоже на копию Anime+');
                const parsed = parse(await file.text());
                const n = count(parsed.data);
                pending = parsed.data;
                const date = parsed.saved ? new Date(parsed.saved).toLocaleDateString('ru-RU') : '';
                $('backupInfo').textContent = `Копия${date ? ` от ${date}` : ''}. Тайтлов в библиотеке: ${n.library}, в истории: ${n.history}.`
                    + (n.settings ? ' Настройки заменятся на настройки из файла.' : '');
                $('backupAsk').hidden = false;
                status('');
            } catch (e) {
                status(e.message);
            }
        });
        $('backupCancel').addEventListener('click', close);
        $('backupApply').addEventListener('click', async () => {
            const incoming = pending;
            if (!incoming) return;
            close();
            const save = async () => storage.set(merge(await storage.get(KEYS), incoming));
            try {
                // Тот же замок, что у библиотеки (modules/shared/library.js): открытая вкладка Home не затрёт загруженное
                await (navigator.locks ? navigator.locks.request('ag_library_v1', save) : save());
                status('Копия загружена.');
                restored();
            } catch (e) {
                status('Не удалось загрузить копию: не хватает места или нет доступа к хранилищу.');
            }
        });
    }

    root.AgBackup = { KEYS, create, parse, count, merge, mount };
})(typeof globalThis !== 'undefined' ? globalThis : this);
