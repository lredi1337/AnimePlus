// modules/shared/episode-switch.js
// Единственный путь переключения на соседнюю серию: на странице сайта (features/player-bridge.js) и в кадре плеера
// (modules/player/frame/episodes.js). Переход всегда идёт к конкретному номеру: «с 5 на 6».
// Зритель жаловался, что серия перематывается на две вперёд. Поэтому:
//  - пока новая серия не загрузилась, следующие команды не принимаются (замок до подтверждения или до тайм-аута);
//  - команда, отправленная с серии, которая уже сменилась, ничего не делает;
//  - если серия сама ушла дальше цели без участия зрителя (свой автопереход сайта или плеера), она возвращается на цель.
// Отсечённые команды и возвраты записываются в сведения о работе (modules/shared/diag.js) вместе с источником.

(function (root) {
    'use strict';

    // Сколько ждём новую серию, прежде чем снова принимать команды
    const LOCK_MS = 8000;
    // Сколько после перехода следим, не ушла ли серия дальше цели сама
    const GUARD_MS = 15000;
    // Серия сменилась только что: команда, отправленная со старой серии, опоздала
    const STALE_MS = 10000;

    // Откуда пришла команда: кнопка оболочки, клавиша в плеере или на странице, медиаклавиша, конец серии, стрелка сайта
    const SOURCES = ['button', 'key', 'page-key', 'media', 'end', 'site'];
    const sourceOf = (value) => (SOURCES.includes(value) ? value : 'other');

    const label = (value) => (value === null || value === undefined || value === '' ? null : String(value));

    /**
     * Замок переключения одного места (страницы или кадра).
     * now — часы (для тестов), note(where, detail) — запись в сведения о работе
     */
    function create({ now = () => Date.now(), lockMs = LOCK_MS, guardMs = GUARD_MS, staleMs = STALE_MS, note, place = '' } = {}) {
        let pending = null; // { from, to, dir, source, at, by, remote }
        let guard = null;   // { to, dir, list, until, fixed }
        let lastAt = 0;
        const log = (what, detail) => {
            const write = note || (root.AgDiag && root.AgDiag.note);
            try { if (write) write('episode_nav', `${place ? `${place} ` : ''}${what} ${detail}`.trim()); } catch (e) {}
        };
        const route = (p) => `${p.from || '?'}>${p.to || '?'}`;

        // Новая серия так и не сообщила о себе: замок снимается, но слежка за целью остаётся
        const expire = () => {
            if (pending && now() - pending.at >= lockMs) {
                if (pending.to && !pending.remote) guard = { to: pending.to, dir: pending.dir, list: pending.list, until: pending.at + guardMs, fixed: pending.fixed };
                pending = null;
            }
        };

        /**
         * Команда «соседняя серия». dir 'next' | 'prev'; current — открытая серия; list — номера по порядку (если известны);
         * from — серия, с которой команду отправили; changedAt — когда открытая серия сменилась последний раз;
         * by — кто отправил (кадр); remote — исполнит другая сторона, здесь только замок.
         * Возвращает null (команда отсечена), { edge: true } (дальше серий нет) или { to } (номер цели, null — номер неизвестен)
         */
        function request({ dir, current, list, from, changedAt, source, by, remote, target } = {}) {
            expire();
            const t = now();
            const src = sourceOf(source);
            const step = dir === 'prev' ? -1 : 1;
            const cur = label(current);
            const origin = label(from);
            if (pending) {
                log('drop-locked', `${src} ${route(pending)} ${pending.source}`);
                return null;
            }
            // Команду отправили со старой серии, а она уже сменилась: это повтор или опоздавшая команда
            if (origin && cur && origin !== cur && (changedAt == null || t - changedAt < staleMs)) {
                const items = Array.isArray(list) ? list.map(String) : null;
                const was = items ? items[items.indexOf(origin) + step] : null;
                log(was === cur ? 'drop-repeat' : 'drop-stale', `${src} ${origin}>${cur}`);
                return null;
            }
            let to = null;
            const items = Array.isArray(list) && list.length ? list.map(String) : null;
            if (target != null) {
                // Direct navigation from the clip library uses the same lock as next/previous.
                to = label(target);
                if (!to || to === cur || !items?.includes(to)) return null;
            } else if (items && cur) {
                const i = items.indexOf(cur);
                if (i !== -1) {
                    to = items[i + step] || null;
                    if (!to) return { edge: true };
                }
            }
            pending = { from: cur, to, dir, source: src, at: t, by: by == null ? null : by, remote: !!remote, list: items };
            guard = null;
            lastAt = t;
            return { to };
        }

        /** Команду исполнит не этот, а другой кадр или страница: замок снимается без слежки */
        function cancel() {
            pending = null;
        }

        /** Свою команду, отправленную странице, страница вернула сюда исполнять */
        function takeBack() {
            if (pending && pending.remote) pending = null;
        }

        /**
         * Новая серия сообщила о себе. episode — открытая серия; fresh — сообщение от новой серии, а не от старой.
         * true — замок снят
         */
        function done({ episode, fresh } = {}) {
            expire();
            if (!pending || !fresh) return false;
            const ep = label(episode);
            if (pending.to && ep !== pending.to) return false;
            if (pending.to && !pending.remote) guard = { to: pending.to, dir: pending.dir, list: pending.list, until: pending.at + guardMs, fixed: pending.fixed };
            pending = null;
            return true;
        }

        /**
         * Серия ушла дальше цели без зрителя: возвращает номер цели, на которую надо вернуться, иначе null.
         * Возврат делается один раз на переход: если сайт упорно уводит дальше, спорить с ним бесконечно нельзя
         */
        function check(current, list) {
            expire();
            const t = now();
            const watch = pending && pending.to && !pending.remote ? pending : (guard && t < guard.until ? guard : null);
            const cur = label(current);
            if (!watch || !cur || watch.fixed || cur === watch.to) return null;
            const items = Array.isArray(list) && list.length ? list.map(String) : watch.list;
            const step = watch.dir === 'prev' ? -1 : 1;
            let beyond = false;
            if (items && items.includes(cur) && items.includes(watch.to)) beyond = (items.indexOf(cur) - items.indexOf(watch.to)) * step > 0;
            else if (Number.isFinite(Number(cur)) && Number.isFinite(Number(watch.to))) beyond = (Number(cur) - Number(watch.to)) * step > 0;
            if (!beyond) return null;
            log('back', `${watch === pending ? pending.source : 'after'} ${cur}>${watch.to}`);
            const to = watch.to;
            pending = { from: cur, to, dir: watch.dir === 'prev' ? 'next' : 'prev', source: 'other', at: t, by: null, remote: false, list: items, fixed: true };
            guard = null;
            lastAt = t;
            return to;
        }

        /** Зритель сам выбрал серию (список, свои кнопки сайта или плеера): ни замок, ни слежка больше не нужны */
        function viewer() {
            pending = null;
            guard = null;
        }

        /**
         * Зритель что-то нажал сам: смену серии после этого могла сделать его рука, её не возвращаем.
         * Замок остаётся: повтор команды он по-прежнему отсекает
         */
        function touched() {
            guard = null;
            if (pending) pending.fixed = true;
        }

        return {
            request, cancel, takeBack, done, check, viewer, touched,
            busy: () => { expire(); return !!pending; },
            // Есть за чем следить: замок или недавний переход
            watching: () => { expire(); return !!pending || !!(guard && now() < guard.until); },
            target: () => { expire(); return pending ? pending.to : null; },
            pendingAt: () => { expire(); return pending ? pending.at : 0; },
            pendingBy: () => { expire(); return pending ? pending.by : null; },
            sinceSwitch: () => now() - lastAt
        };
    }

    root.AgEpisodeSwitch = { create, LOCK_MS, GUARD_MS, STALE_MS, SOURCES };
})(typeof globalThis !== 'undefined' ? globalThis : this);
