// modules/player/frame/sleep.js
// Таймер сна в кадре плеера: после выбранного числа серий следующая не включается. Счётчик лежит в chrome.storage.local,
// потому что на части сайтов новая серия открывается в новом кадре.

(function (root) {
    'use strict';

    const KEY = 'ag_sleep';
    // Дольше одного вечера таймер не живёт: забытый вчера не должен остановить сегодняшний просмотр
    const MAX_AGE_MS = 6 * 60 * 60 * 1000;
    // Конец одной серии приходит несколько раз подряд: от двух видео кадра и от проверки на последних долях секунды.
    // Дольше ждать нельзя: следующую серию могут досмотреть перемоткой меньше чем за минуту
    const SAME_END_MS = 15 * 1000;

    /** storage — chrome.storage.local, onChanged — его события: выбор мог измениться в другом кадре */
    function create({ storage, onChanged, now = Date.now }) {
        let state = null; // { left, at, countedAt?, stoppedAt? }
        const live = () => (state && now() - state.at < MAX_AGE_MS ? state : null);
        const recent = (time) => !!time && now() - time < SAME_END_MS;
        const save = (next) => {
            state = next;
            return Promise.resolve(storage.set({ [KEY]: next })).catch(() => {});
        };

        const ready = Promise.resolve(storage.get(KEY)).then((saved) => { state = (saved && saved[KEY]) || null; }).catch(() => {});
        if (onChanged) onChanged.addListener((changes, area) => {
            if (area === 'local' && changes[KEY]) state = changes[KEY].newValue || null;
        });

        return {
            ready,
            /** Сколько серий досмотреть, считая текущую. 0 — таймер выключен */
            left: () => (live() && state.left) || 0,
            set: (count) => save(count > 0 ? { left: count, at: now() } : null),
            /** Эта серия последняя: перед самым концом её ставят на паузу, чтобы сайт сам не увёл дальше */
            due: () => !!live() && (recent(state.stoppedAt) || (state.left === 1 && !recent(state.countedAt))),
            /** Серия кончилась. stop — следующую не включаем, first — сообщить об этом зрителю */
            episodeEnded() {
                if (!live()) return { stop: false, first: false };
                if (recent(state.stoppedAt)) return { stop: true, first: false };
                if (!state.left || recent(state.countedAt)) return { stop: false, first: false };
                if (state.left === 1) {
                    save({ left: 0, at: now(), stoppedAt: now() });
                    return { stop: true, first: true };
                }
                // Возраст считается от последней досмотренной серии: длинный таймер идёт дольше шести часов
                save({ left: state.left - 1, at: now(), countedAt: now() });
                return { stop: false, first: false };
            }
        };
    }

    root.AgFrameSleep = { create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
