// modules/shared/diary.js
// Дневник просмотра: какие серии и когда досмотрены. Пишет фон (по сообщению учёта серий), читает home/diary.html.
// Хранится в chrome.storage.local: названия отдельно, чтобы не повторять их в каждой записи.

(function (root) {
    'use strict';

    const KEY = 'ag_diary_v1';
    const LOG_MAX = 5000;

    const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
    const text = (v) => (typeof v === 'string' ? v : '');
    const link = (v) => (/^https?:\/\//i.test(text(v)) ? v : '');
    const dayStart = (ts) => new Date(ts).setHours(0, 0, 0, 0);
    // Через календарь, а не вычитанием 24 часов: при переводе часов сутки бывают другой длины
    const daysBack = (day, n) => { const d = new Date(day); d.setDate(d.getDate() - n); return d.getTime(); };
    const same = (row) => `${row.key}|${row.ep}|${dayStart(row.ts)}`;

    /** Только то, что страница сможет показать. Без аргумента — пустой дневник */
    function clean(value) {
        const titles = {};
        for (const [key, t] of Object.entries(isObject(value?.titles) ? value.titles : {})) {
            if (key === '__proto__' || !isObject(t) || !(text(t.russian) || text(t.name))) continue;
            titles[key] = { id: Number(t.id) > 0 ? Number(t.id) : null, russian: text(t.russian), name: text(t.name), poster: link(t.poster), url: link(t.url) };
        }
        const log = (Array.isArray(value?.log) ? value.log : [])
            .filter(r => isObject(r) && Number.isFinite(r.ts) && r.ts > 0 && Object.hasOwn(titles, r.key) && text(r.ep))
            .map(r => ({ ts: r.ts, key: r.key, ep: r.ep, sec: r.sec > 0 ? Math.round(r.sec) : 0 }));
        return { titles, log };
    }

    // Записи по времени, лишние самые старые уходят вместе с названиями, на которые никто не ссылается
    function pack(titles, rows) {
        const log = rows.sort((a, b) => a.ts - b.ts).slice(-LOG_MAX);
        const used = new Set(log.map(r => r.key));
        return { titles: Object.fromEntries(Object.entries(titles).filter(([key]) => used.has(key))), log };
    }

    /** Досмотрена серия. Повтор в тот же день только сдвигает время записи */
    function add(diary, item, now = Date.now()) {
        const current = clean(diary);
        const name = text(item?.russian) || text(item?.name);
        const ep = String(item?.episode ?? '').slice(0, 12);
        if (!name || !ep) return current;
        const id = Number(item.id) > 0 ? Number(item.id) : null;
        const key = id ? `id:${id}` : `t:${name.trim().toLowerCase()}`;
        const old = current.titles[key];
        current.titles[key] = {
            id, russian: text(item.russian) || old?.russian || '', name: text(item.name) || old?.name || '',
            poster: link(item.poster) || old?.poster || '', url: link(item.url) || old?.url || ''
        };
        const row = { ts: now, key, ep, sec: item.seconds > 0 ? Math.round(item.seconds) : 0 };
        return pack(current.titles, [...current.log.filter(r => same(r) !== same(row)), row]);
    }

    function remove(diary, key, stamps) {
        const current = clean(diary);
        const gone = new Set(Array.isArray(stamps) ? stamps : []);
        return pack(current.titles, current.log.filter(r => !(r.key === key && gone.has(r.ts))));
    }

    /** Сложить два дневника (загрузка копии): одна серия в один день остаётся одной записью */
    function merge(a, b) {
        const mine = clean(a), theirs = clean(b);
        const rows = new Map();
        for (const row of [...mine.log, ...theirs.log].sort((x, y) => x.ts - y.ts)) rows.set(same(row), row);
        return pack({ ...theirs.titles, ...mine.titles }, [...rows.values()]);
    }

    /** [{ day, count, seconds, groups: [{ key, title, episodes, stamps, last }] }], свежие сверху */
    function byDay(diary) {
        const { titles, log } = clean(diary);
        const days = new Map();
        for (const row of [...log].sort((a, b) => b.ts - a.ts)) {
            const day = dayStart(row.ts);
            if (!days.has(day)) days.set(day, { day, count: 0, seconds: 0, groups: new Map() });
            const entry = days.get(day);
            entry.count++;
            entry.seconds += row.sec;
            if (!entry.groups.has(row.key)) entry.groups.set(row.key, { key: row.key, title: titles[row.key], episodes: [], stamps: [], last: row.ts });
            const group = entry.groups.get(row.key);
            group.episodes.push(row.ep);
            group.stamps.push(row.ts);
        }
        return [...days.values()].map(d => ({ ...d, groups: [...d.groups.values()] }));
    }

    function stats(diary, now = Date.now()) {
        const { log } = clean(diary);
        const today = dayStart(now);
        const counts = new Map();
        for (const row of log) counts.set(dayStart(row.ts), (counts.get(dayStart(row.ts)) || 0) + 1);
        const last30 = Array.from({ length: 30 }, (_, i) => {
            const day = daysBack(today, 29 - i);
            return { day, count: counts.get(day) || 0 };
        });
        const sum = (days) => days.reduce((n, d) => n + d.count, 0);
        // Ряд не обрывается, пока не закончился сегодняшний день
        let from = counts.has(today) ? today : daysBack(today, 1);
        let streak = 0;
        while (counts.has(from)) { streak++; from = daysBack(from, 1); }
        return { week: sum(last30.slice(-7)), month: sum(last30), total: log.length, seconds: log.reduce((n, r) => n + r.sec, 0), streak, last30 };
    }

    /** «Серия 4», «Серии 3–5, 7» */
    function episodeText(episodes) {
        const unique = [...new Set(episodes)];
        const numbers = unique.filter(e => /^\d+$/.test(e)).map(Number).sort((a, b) => a - b);
        const parts = [];
        for (let i = 0; i < numbers.length; i++) {
            let end = i;
            while (numbers[end + 1] === numbers[end] + 1) end++;
            if (end > i) { parts.push(`${numbers[i]}–${numbers[end]}`); i = end; }
            else parts.push(String(numbers[i]));
        }
        parts.push(...unique.filter(e => !/^\d+$/.test(e)));
        return `${unique.length > 1 ? 'Серии' : 'Серия'} ${parts.join(', ')}`;
    }

    root.AgDiary = { KEY, LOG_MAX, clean, add, remove, merge, byDay, stats, episodeText };
})(typeof globalThis !== 'undefined' ? globalThis : this);
