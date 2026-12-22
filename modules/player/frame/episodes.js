// modules/player/frame/episodes.js
// Серии в кадре плеера (content-player.js): какая серия открыта, переключение на соседнюю и сообщения странице сайта.
// Переключение на соседнюю серию идёт только через общий замок modules/shared/episode-switch.js.
// У Kodik свои списки на странице плеера, у остальных плееров списки читает и выбирает адаптер.

(function (root) {
    'use strict';

    // Только список серий. В Kodik три одинаковых выпадающих списка (сезоны, серии, озвучки), и общий
    // .dropdown-content .item находит их все: активным оказывался пункт сезона, а «следующим» — всегда первая серия
    const SERIES_ITEMS = '.serial-series-box .dropdown-content .item, .serial-series .dropdown-content .item, .series-select .dropdown-content .item';
    const SERIES_SELECT = '.serial-series-box select, .serial-series select, select[name="series"], .series-select';
    const REPORT_DELAY_MS = 200;

    const numberIn = (text) => (String(text || '').match(/\d+/) || [])[0] || '';
    const isActiveItem = (item) => item.classList.contains('selected') || item.classList.contains('active') || item.classList.contains('current');
    const press = (el) => {
        const opts = { bubbles: true, cancelable: true, view: window };
        el.dispatchEvent(new MouseEvent('mousedown', opts));
        el.dispatchEvent(new MouseEvent('mouseup', opts));
        el.click();
    };

    // Нажатия зрителя на собственные кнопки серий Kodik: после них серию не возвращаем
    const OWN_EPISODE_CONTROLS = `${SERIES_ITEMS}, ${SERIES_SELECT}, .serial-next-button, .serial-next, .serial-prev, [class*="next-series"], [class*="prev-series"], [class*="next-episode"], [class*="prev-episode"]`;
    const CHECK_EVERY_MS = 1000;

    /**
     * player — адаптер плеера, link — связь со страницей, isShown() — кадр виден зрителю,
     * getShell() — оболочка плеера (знает выбранную серию раньше списков),
     * onSwitch(auto) — перед каждым переключением: auto — серию сменил конец предыдущей, иначе зритель
     */
    function create({ player, isKodik, link, isShown, getShell, onSwitch }) {
        const isJutsu = (document.referrer || '').includes('jut-su.net') || location.href.includes('d=jut-su.net');
        const frameId = link.frameId;
        // Все переключения на соседнюю серию идут через общий замок (modules/shared/episode-switch.js)
        const gate = root.AgEpisodeSwitch.create({ place: 'frame' });

        const hasLocalControls = () => !!(document.querySelector(SERIES_SELECT) || document.querySelectorAll(SERIES_ITEMS).length > 0);

        const isDleNavSite = () => isJutsu || (link.parentSite && link.parentSite.platform === 'dle')
            || !!(root.AgSites && root.AgSites.isDleHost(link.sourceHost));

        // Серии переключает сам плеер: на сайтах DLE всегда, на остальных — если у плеера есть свой список, а сайт серии не ведёт
        const shouldUseLocalNav = () => {
            if (isDleNavSite()) return true;
            const isPageNavSite = /animego\.(me|org)|yummy-?ani\.me/.test(link.sourceHost);
            return !isPageNavSite && hasLocalControls();
        };

        /** { current, prev, next } — номера серий по разметке плеера */
        const current = () => {
            if (!isKodik) {
                const shell = getShell();
                const own = (shell && shell.current('episodes')) || player.read('episodes').find(o => o.selected);
                return { current: (own && own.label) || new URLSearchParams(location.search).get('episode') || '1', prev: '', next: '' };
            }

            const sel = document.querySelector(SERIES_SELECT);
            if (sel && sel.tagName === 'SELECT' && sel.options && sel.options.length > 0) {
                const idx = sel.selectedIndex >= 0 ? sel.selectedIndex : Array.from(sel.options).findIndex(o => o.selected);
                const text = (opt) => (opt ? opt.text || opt.value : '');
                if (idx >= 0) {
                    return {
                        current: numberIn(text(sel.options[idx])) || '1',
                        prev: idx > 0 ? numberIn(text(sel.options[idx - 1])) : '',
                        next: idx < sel.options.length - 1 ? numberIn(text(sel.options[idx + 1])) : ''
                    };
                }
            }

            const items = Array.from(document.querySelectorAll(SERIES_ITEMS));
            if (items.length > 0) {
                let idx = items.findIndex(isActiveItem);
                if (idx === -1) {
                    const shown = numberIn((document.querySelector('.serial-series-box .text, .series-select .text, .serial-series .text') || {}).textContent);
                    if (shown) idx = items.findIndex(item => numberIn(item.textContent) === shown);
                }
                if (idx !== -1) {
                    return {
                        current: numberIn(items[idx].textContent) || '1',
                        prev: items[idx - 1] ? numberIn(items[idx - 1].textContent) : '',
                        next: items[idx + 1] ? numberIn(items[idx + 1].textContent) : ''
                    };
                }
            }

            // Номер серии в любом элементе плеера: «39 серия»
            for (const el of document.querySelectorAll('button, div, span, a, p, select option:checked')) {
                if (el.children.length > 3) continue;
                const txt = (el.innerText || el.textContent || '').trim();
                const m = txt.match(/^(\d+)\s*сери[яи]/i) || txt.match(/\b(\d+)\s*сери[яи]/i);
                const num = m ? parseInt(m[1], 10) : 0;
                if (num > 0) return { current: String(num), prev: num > 1 ? String(num - 1) : '', next: String(num + 1) };
            }

            // Боковые стрелки плеера с номерами соседних серий
            const nextNum = parseInt(numberIn((document.querySelector('[class*="next"], .ag-next-ep') || {}).textContent), 10);
            if (nextNum > 1) return { current: String(nextNum - 1), prev: nextNum > 2 ? String(nextNum - 2) : '', next: String(nextNum) };
            const prevNum = parseInt(numberIn((document.querySelector('[class*="prev"], .ag-prev-ep') || {}).textContent), 10);
            if (prevNum >= 1) return { current: String(prevNum + 1), prev: String(prevNum), next: String(prevNum + 2) };

            return { current: '1', prev: '', next: '' };
        };

        /**
         * Серии по спискам самого плеера: { list, current } или null. Догадки по тексту сюда не годятся:
         * по ним нельзя ни назвать цель перехода, ни узнать повтор команды
         */
        const known = () => {
            if (!isKodik) {
                const list = player.read('episodes');
                if (!list.length) return null;
                const on = list.find(o => o.selected);
                return { list: list.map(o => String(o.label)), current: on ? String(on.label) : null };
            }
            const items = Array.from(document.querySelectorAll(SERIES_ITEMS));
            if (items.length > 0) {
                let idx = items.findIndex(isActiveItem);
                if (idx === -1) {
                    const shown = numberIn((document.querySelector('.serial-series-box .text, .series-select .text, .serial-series .text') || {}).textContent);
                    if (shown) idx = items.findIndex(item => numberIn(item.textContent) === shown);
                }
                return { list: items.map(item => numberIn(item.textContent)), current: idx !== -1 ? numberIn(items[idx].textContent) : null };
            }
            const sel = document.querySelector(SERIES_SELECT);
            if (sel && sel.tagName === 'SELECT' && sel.options && sel.options.length > 0) {
                const options = Array.from(sel.options);
                const idx = sel.selectedIndex >= 0 ? sel.selectedIndex : options.findIndex(o => o.selected);
                return { list: options.map(o => numberIn(o.text || o.value)), current: idx >= 0 ? numberIn(options[idx].text || options[idx].value) : null };
            }
            return null;
        };

        // Скрытая вкладка плеера открыта на своей серии: её номер подменил бы серию того плеера, который смотрят
        const report = () => {
            if (!isShown()) return;
            link.toTop({ type: 'AG_EPISODE_CHANGED', episode: current().current, frame: frameId });
        };
        const reportSoon = (ms = REPORT_DELAY_MS) => setTimeout(report, ms);

        // Плеер сообщил новые списки: серию могли сменить его собственные кнопки или автопереход
        document.addEventListener('ag-player-lists', report);

        /** Открывает серию to (номер из списка). Без номера — соседнюю по кнопке плеера «Дальше» / «Назад» */
        const open = (to, dir) => {
            const step = dir === 'next' ? 1 : -1;
            if (!isKodik) {
                const list = player.read('episodes');
                const target = to ? list.find(o => String(o.label) === String(to)) : null;
                if (!target) return false;
                player.choose('episodes', target.index);
                return true;
            }

            // Собственный выпадающий список Kodik
            const items = Array.from(document.querySelectorAll(SERIES_ITEMS));
            if (items.length > 0) {
                const target = to ? items.find(item => numberIn(item.textContent) === String(to)) : null;
                if (!target) return false;
                press(target);
                return true;
            }

            // Обычный <select> со списком серий
            const sel = document.querySelector(SERIES_SELECT);
            if (sel && sel.tagName === 'SELECT' && sel.options && sel.options.length > 0) {
                const options = Array.from(sel.options);
                // Ничего не выбрано: «дальше» открывает первую серию, как раньше
                const next = to ? options.findIndex(opt => numberIn(opt.text || opt.value) === String(to)) : (sel.selectedIndex === -1 && step === 1 ? 0 : -1);
                if (next < 0) return false;
                sel.selectedIndex = next;
                sel.options[next].selected = true;
                sel.dispatchEvent(new Event('input', { bubbles: true }));
                sel.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
            }

            // Список серий есть, значит мы на краю сезона: дальше переключать нечего.
            // Нативная кнопка Kodik здесь не годится: с последней серии она уводит в следующий сезон
            if (sel) return false;

            // Только для плееров без списка серий — кнопки «Дальше >» / «< Назад»
            const words = dir === 'next' ? ['дальше', 'дальше >', 'следующая серия'] : ['назад', '< назад', 'предыдущая серия'];
            const ownId = dir === 'next' ? 'ag-n' : 'ag-p';
            const button = document.querySelector(dir === 'next' ? '.serial-next, [class*="next-series"], [class*="next-episode"]' : '.serial-prev, [class*="prev-series"], [class*="prev-episode"]')
                || Array.from(document.querySelectorAll('button, a, div, span')).find(el => el.children.length <= 2 && el.id !== ownId
                    && words.includes((el.innerText || el.textContent || '').trim().toLowerCase()));
            if (!button) return false;
            press(button);
            return true;
        };

        // Серия, которую показывало видео, когда пошло воспроизведение: конец серии переключает именно с неё
        let playingEpisode = null;
        document.addEventListener('playing', (e) => {
            if (!(e.target instanceof HTMLVideoElement)) return;
            const k = known();
            if (k && k.current && k.list.length > 1) playingEpisode = k.current;
        }, true);

        /** Переключает здесь, в кадре. from — серия, с которой отправлена команда */
        const switchHere = (dir, source, from) => {
            const k = known();
            const plan = gate.request({ dir, source, from, current: k && k.current, list: k && k.list });
            if (!plan || plan.edge) return false;
            onSwitch(!source || source === 'end' || source === 'resume');
            if (!open(plan.to, dir)) {
                gate.cancel();
                return false;
            }
            reportSoon();
            return true;
        };

        /**
         * Соседняя серия по команде зрителя или по концу серии. source — откуда команда (modules/shared/episode-switch.js).
         * Серии ведёт страница сайта — команда уходит ей вместе с номером серии, с которой отправлена
         */
        const request = (dir, source) => {
            dir = dir === 'prev' ? 'prev' : 'next';
            const k = known();
            // Плеер, открытый на одну серию, своего номера не знает: тогда номер назовёт страница
            const from = source === 'end' && playingEpisode ? playingEpisode : (k && k.list.length > 1 ? k.current : null);
            if (shouldUseLocalNav()) return switchHere(dir, source, source === 'end' ? from : null);
            // Замок и здесь: старый кадр не отправит странице вторую команду, пока новая серия не загрузилась
            if (!gate.request({ dir, source, current: k && k.current, remote: true })) return false;
            link.toTop({ type: 'AG_NAV', dir, source, ...(from ? { from } : {}), frame: frameId });
            return true;
        };

        /** Страница вернула команду исполнить здесь (AG_SWITCH_KODIK_EPISODE) */
        const fromPage = (dir, from, source) => {
            gate.takeBack();
            return switchHere(dir === 'prev' ? 'prev' : 'next', source, from == null ? null : String(from));
        };

        // Новая серия загрузилась: видео получило новый источник, и номер в списке тот, к которому шли
        document.addEventListener('loadedmetadata', (e) => {
            if (!(e.target instanceof HTMLVideoElement)) return;
            const k = known();
            gate.done({ episode: k && k.current, fresh: true });
        }, true);

        // Серия ушла дальше цели сама (свой автопереход плеера): возвращаем на цель
        setInterval(() => {
            if (!gate.watching()) return;
            const k = known();
            if (!k || !k.current) return;
            const back = gate.check(k.current, k.list);
            if (back && open(back)) reportSoon();
        }, CHECK_EVERY_MS);

        // Зритель сам нажал серию в списках или кнопках Kodik: это его выбор, возвращать его нельзя
        const onViewer = (e) => {
            if (e.isTrusted && e.target && e.target.closest && e.target.closest(OWN_EPISODE_CONTROLS)) gate.viewer();
        };
        document.addEventListener('click', onViewer, true);
        document.addEventListener('change', onViewer, true);

        // Серии переключаются внутри плеера: страница сайта узнаёт номер только от нас
        const watch = (onChanged) => {
            // Чужие плееры меняют серию без перезагрузки кадра и без событий: следим за самим списком
            if (!isKodik) {
                let last = null;
                setInterval(() => {
                    const now = current().current;
                    if (now !== last) {
                        report();
                        onChanged();
                    }
                    last = now;
                }, 1000);
                return;
            }
            if (!shouldUseLocalNav()) return;
            const firstReport = setInterval(() => {
                const sel = document.querySelector(SERIES_SELECT);
                if ((sel && sel.options && sel.options.length > 0) || document.querySelectorAll(SERIES_ITEMS).length > 0) {
                    report();
                    clearInterval(firstReport);
                }
            }, 500);
            setTimeout(() => clearInterval(firstReport), 10000);

            document.addEventListener('change', (e) => {
                if (!e.target.matches(SERIES_SELECT)) return;
                reportSoon(100);
            });
            document.addEventListener('click', (e) => {
                const target = e.target.closest(`${SERIES_ITEMS}, .serial-next-button, .serial-next, [class*="next-series"], [class*="next-episode"]`);
                const isNextText = !target && (e.target.innerText || e.target.textContent || '').trim().toLowerCase().startsWith('дальше');
                if (!target && !isNextText) return;
                reportSoon();
            });
        };

        return {
            current, report, request, fromPage, watch, isDleNavSite, shouldUseLocalNav, frameId,
            // Страница сообщила, что новая серия загрузилась (AG_NAV_DONE)
            pageDone: () => gate.done({ fresh: true }),
            // Зритель выбрал серию сам: в списке оболочки или в плеере
            viewerPicked: () => gate.viewer(),
            // Конец серии сразу после ручного переключения — это конец старой серии
            sinceSwitch: () => gate.sinceSwitch()
        };
    }

    root.AgFrameEpisodes = { create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
