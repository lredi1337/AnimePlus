// modules/shared/library-sync.js
// Правила слияния библиотеки Anime+ со списком Shikimori и блок «Синхронизация» на страницах расширения.
// Сами запросы и запись делает фон (modules/bg-library.js).

(function (root) {
    'use strict';

    const KEY = 'ag_library_sync_v1';
    const UNDO_MS = 24 * 60 * 60 * 1000;
    // Сразу после удаления «Вернуть» стоит на виду, потом остаётся в меню библиотеки
    const UNDO_SHOWN_MS = 10 * 60 * 1000;
    // Кто дальше по просмотру, тот и прав при первой встрече двух списков
    const RANK = { planned: 0, on_hold: 1, dropped: 1, watching: 1, rewatching: 2, completed: 2 };

    /**
     * Что делать с тайтлом. mine — статус здесь, theirs — в Shikimori, base — каким он был у обоих в прошлый раз.
     * same — ничего, pull — взять из Shikimori, push — отправить туда, drop — убрать здесь
     */
    function decide(mine, theirs, base, mineIsNewer) {
        if (mine === theirs) return 'same';
        if (!theirs) return mine === base ? 'drop' : 'push';
        // Убрали здесь, пока отправка была выключена: обратно не тянем, пока там ничего не сменилось.
        // Явное удаление при включённой отправке фон ведёт отдельно (state.gone)
        if (!mine) return theirs === base ? 'same' : 'pull';
        if (!base) return RANK[mine] > RANK[theirs] ? 'push' : 'pull';
        if (mine === base) return 'pull';
        if (theirs === base) return 'push';
        return mineIsNewer ? 'push' : 'pull';
    }

    /** Можно ли отправлять: только что начатое, ещё не уточнённое и уже отвергнутое Shikimori не отправляем */
    const sendable = (record, entry) => !!record && !record.started && record.check === undefined
        && record.status !== entry?.s && record.status !== entry?.f;

    /** Сколько тайтлов ждёт отправки в Shikimori */
    function pending(records, state) {
        if (!state?.at) return 0;
        return Object.values(records || {}).filter(r => sendable(r, state.base?.[r.id])).length;
    }

    /** Сколько удалений ещё не дошло до Shikimori */
    const removing = (state) => Object.keys(state?.gone || {}).length;

    /** Уходят ли изменения в Shikimori: от этого зависит, о чём предупреждать при удалении */
    async function sendsOut() {
        const data = await root.chrome.storage.local.get([KEY, 'shiki_user']);
        return !!data.shiki_user?.id && data[KEY]?.owner === data.shiki_user.id && data[KEY].push === true;
    }

    function plural(n, one, few, many) {
        const tens = n % 100, units = n % 10;
        if (tens > 10 && tens < 20) return many;
        return units === 1 ? one : units > 1 && units < 5 ? few : many;
    }

    /** Блок синхронизации. options.login — что сделать по кнопке входа, onlyQuestion — показывать только вопрос о переносе */
    function mount(box, { login, onlyQuestion = false, menu, progress } = {}) {
        const { document, AgLibrary, chrome } = root;
        const el = (tag, text, cls) => {
            const node = document.createElement(tag);
            if (text) node.textContent = text;
            if (cls) node.className = cls;
            return node;
        };
        const button = (text, cls, run) => {
            const b = el('button', text, cls);
            b.type = 'button';
            b.onclick = async () => {
                for (const place of [box, menu]) for (const other of place?.querySelectorAll('button,input') || []) other.disabled = true;
                await run();
                draw();
            };
            return b;
        };
        const ask = (message) => chrome.runtime.sendMessage(message).catch(() => null);
        const allow = (on) => ask({ action: 'library_sync_push', on });
        let version = 0;

        async function draw() {
            const current = ++version;
            let data, records;
            try {
                data = await chrome.storage.local.get([KEY, 'shiki_user', 'shiki_auth_error']);
                records = await AgLibrary.read();
            } catch (e) { return; }
            if (current !== version) return;
            const user = data.shiki_user;
            const state = data[KEY]?.owner === user?.id ? data[KEY] : null;
            const waiting = pending(records, state);
            // Вход устарел: отправить всё равно нечем, сначала об этом и говорим
            const question = !!user?.id && !data.shiki_auth_error && state?.push == null && waiting > 0;
            box.className = `library-sync${question ? ' is-question' : ''}`;
            box.replaceChildren();
            menu?.replaceChildren();
            if (menu) menu.className = 'library-sync is-menu';
            if (progress) progress.textContent = '';
            box.hidden = onlyQuestion ? !question : !user?.id && !login;
            if (box.hidden) return;

            // Убранное можно вернуть сутки, вместе с оценкой и сериями в Shikimori
            const trash = data[KEY]?.trash;
            const undo = () => {
                if (!trash?.items?.length || Date.now() - trash.at > UNDO_MS) return;
                const restore = () => button(`Вернуть убранное · ${trash.items.length}`, '', () => ask({ action: 'library_restore' }));
                menu?.append(restore());
                if (!menu || Date.now() - trash.at < UNDO_SHOWN_MS) box.append(restore());
            };

            if (!user?.id) {
                box.append(el('p', 'Библиотека пополняется сама, когда вы смотрите аниме. Войдите в Shikimori, и списки объединятся.'), button('Войти в Shikimori', '', login));
                undo();
                return;
            }
            if (question) {
                box.append(el('b', `Перенести библиотеку в Shikimori${user.nickname ? ` (${user.nickname})` : ''}?`),
                    el('p', `Там не хватает ваших отметок: ${waiting} ${plural(waiting, 'тайтл', 'тайтла', 'тайтлов')}. Дальше ваши изменения будут попадать туда сами.`));
                const actions = el('div', '', 'library-sync-actions');
                actions.append(button('Перенести', 'is-main', () => allow(true)), button('Не нужно', '', () => allow(false)));
                box.append(actions);
                undo();
                return;
            }
            const time = state?.at ? new Date(state.at).toLocaleString('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
            const left = state?.push ? waiting + removing(state) : 0;
            const problem = data.shiki_auth_error ? 'Вход в Shikimori устарел. Войдите заново в окне расширения.'
                : state?.error ? 'Shikimori не ответил. Попробуем ещё раз позже.' : '';
            const text = problem || (!time ? 'Загружаем список из Shikimori…'
                : left ? `Отправляем в Shikimori. Осталось: ${left}` : `Списки Shikimori загружены · ${time}`);
            const toggle = el('label');
            const input = el('input');
            input.type = 'checkbox';
            input.checked = state?.push === true;
            input.onchange = async () => { input.disabled = true; await allow(input.checked); draw(); };
            toggle.append(input, 'Отправлять изменения в Shikimori');
            const side = menu || box;
            side.append(el('p', text), toggle, button('Обновить сейчас', '', () => ask({ action: 'library_sync' })));
            undo();
            if (!menu) return;
            // На странице — только то, что требует внимания, остальное в меню
            if (problem) box.prepend(el('p', problem));
            else if (progress && (left || !time)) progress.textContent = time ? `отправляем в Shikimori · ${left}` : 'загружаем из Shikimori…';
            box.hidden = !box.childElementCount;
        }

        chrome.storage.onChanged?.addListener((changes, area) => {
            if (area === 'local' && [KEY, AgLibrary.key, 'shiki_user', 'shiki_auth_error'].some(k => k in changes)) draw();
        });
        ask({ action: 'library_sync', auto: true });
        return draw();
    }

    root.AgLibrarySync = { KEY, decide, sendable, pending, removing, sendsOut, plural, mount };
})(typeof globalThis !== 'undefined' ? globalThis : this);
