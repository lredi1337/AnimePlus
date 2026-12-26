// features/player-bridge.js
// Сторона страницы для протокола content-player.js (postMessage AG_*), общая для всех сайтов-провайдеров:
//   AG_GET_DATA / AG_PLAYER_READY → AG_DATA (название/серия), AG_FS_STATE, AS_DATA_UPDATE (опенинг/эндинг)
//   AG_EPISODE_CHANGED            → обновить номер серии и таймкоды
//   AG_PSEUDO_FS {action}         → псевдо-фуллскрин контейнера плеера
//   AG_NAV {dir, from, source, frame} → соседняя серия через общий замок (modules/shared/episode-switch.js):
//                                    список сайта (provider.pageEpisodes/openEpisode), стрелка сайта (provider.navigate)
//                                    или назад тому же кадру (AG_SWITCH_KODIK_EPISODE); новая серия загрузилась → AG_NAV_DONE
//   AG_START_MARATHON             → режим марафона для тайтла
// Таймкоды: метки Kodik и самого сайта (provider.getSkipData). Остальное плеер находит по звуку.

(function () {
    'use strict';

    const STYLE_ID = 'ag-provider-pfs-style';
    const injectStyle = () => {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
            body.ag-no-scroll { overflow: hidden !important; }
            /* ru.yummyani.me: html { scrollbar-gutter: stable } резервирует 8px под полосу прокрутки даже при
               overflow:hidden — fixed-элемент туда не заходит, справа оставалась полоса. Сбрасываем на время режима */
            html.ag-pfs-root { overflow: hidden !important; scrollbar-gutter: auto !important; }

            /* Изоляция контекста наложения (Stacking Context) для предков плеера:
               на old.yummyani.me .content-block внутри flex #main-page имеет z-index: 1 и отсекает дочерний z-index,
               из-за чего header.fixed (z-index 6) и #chatter (z-index 3) перекрывали плеер.
               Сбрасываем transform/filter/contain/will-change, поднимаем z-index и открываем overflow */
            .ag-pfs-ancestor,
            html.ag-pfs-root body *:has(> .ag-pfs-active) {
                z-index: 2147483640 !important;
                transform: none !important;
                perspective: none !important;
                contain: none !important;
                filter: none !important;
                will-change: auto !important;
                overflow: visible !important;
                clip-path: none !important;
                mask: none !important;
                backdrop-filter: none !important;
            }

            .ag-pfs-active { position: fixed !important; inset: 0 !important; z-index: 2147483646 !important;
                width: 100vw !important; height: 100vh !important; max-width: none !important; max-height: none !important;
                margin: 0 !important; padding: 0 !important; background: #000 !important; border-radius: 0 !important; transform: none !important;
                display: block !important; }
            .ag-pfs-active > div { position: absolute !important; inset: 0 !important; width: 100% !important; height: 100% !important;
                margin: 0 !important; padding: 0 !important; max-width: none !important; max-height: none !important; transform: none !important; }
            .ag-pfs-active iframe { position: absolute !important; inset: 0 !important; width: 100% !important; height: 100% !important;
                border: 0 !important; border-radius: 0 !important; z-index: 2147483647 !important; }

            /* Скрываем нативные плавающие/фиксированные элементы страниц при открытом псевдофулскрине */
            html.ag-pfs-root :is(
                header,
                .header,
                #chatter,
                #to-top,
                .to-top,
                #scroll-top,
                .sidebar-block.fixed,
                .notice-container,
                .modal-container,
                .chat-container,
                .chat-fullscreen-bg,
                .emojis-dialog,
                .dark-overlay,
                .preview-anime,
                .message-block.fixed,
                [class*="scroll-to-top"],
                [class*="to-top"],
                [id*="to-top"],
                [id*="scroll-top"]
            ):not(.ag-pfs-active):not(.ag-pfs-ancestor) {
                display: none !important;
                visibility: hidden !important;
                opacity: 0 !important;
                pointer-events: none !important;
                z-index: -1 !important;
            }
        `;
        (document.head || document.documentElement).appendChild(style);
    };

    const MARATHON_KEY = 'ag_active_marathon_id';
    const RELOAD_EVERY_MS = 5 * 60 * 1000;
    // Смена плеера: столько новый плеер может загружаться, столько времени без отчёта значит, что видео стоит
    const HANDOFF_TTL_MS = 60000;
    const STILL_PLAYING_MS = 3500;
    const HANDOFF_UNCLAIMED_MS = 8000;
    const MIN_EPISODE_SEC = 60;
    const FRAME_CHECK_MS = 400;
    const REVEAL_EVERY_MS = 700;
    // Переход к моменту клипа: сколько ждём всего (сайт бывает медленным, а перед серией идёт реклама),
    // сколько держим заставку после ответа плеера и через сколько повторяем пропавшее нажатие на серию
    const JUMP_MS = 90000;
    const JUMP_COVER_MS = 10000;
    const JUMP_RETRY_MS = 9000;
    const JUMP_SEEK_MS = 30000;
    const JUMP_KEY = 'ag_clip_jump';
    const NO_MARKS = { op: { start: 0, end: 0 }, ed: { start: 0, end: 0 } };

    window.AgFeatures = window.AgFeatures || {};

    window.AgFeatures.playerBridge = function ({ provider, scope, settings, site }) {
        injectStyle();
        let fsContainer = null;
        let savedScrollY = 0;
        let nativeFs = false;
        let skipCache = { key: null, data: null };
        // Какой плеер сейчас смотрят: у другого плеера берём метки Kodik этой же серии и озвучки
        let playerNow = null;

        const post = (win, msg) => { try { win && win.postMessage(msg, '*'); } catch (e) {} };
        const broadcast = (msg, extra) => {
            const wins = new Set(provider.getPlayerWindows());
            if (extra) wins.add(extra);
            wins.forEach(w => post(w, msg));
        };

        const postDeep = (win, msg) => {
            post(win, msg);
            try {
                for (let i = 0; i < win.length; i++) postDeep(win[i], msg);
            } catch (e) {}
        };

        // Смена плеера или озвучки: новый кадр продолжает с той же серии и того же места и запускается сам, даже если перед этим стояла пауза.
        // Старый плеер при смене плеера сразу замолкает, чтобы не играть параллельно. При смене озвучки его кадр сайт заменит сам
        let lastPlayed = null;
        let lastRecovery = -Infinity;
        let recovered = { place: '', tried: new Set() };
        let handoff = null;
        // Кадр, который последним показывал видео: ему уходят клавиши, нажатые на странице
        let keyTarget = null;
        const rememberHandoff = () => {
            if (!lastPlayed) return;
            const now = Date.now();
            const playing = now - lastPlayed.at < STILL_PLAYING_MS;
            handoff = { episode: lastPlayed.episode, time: lastPlayed.time + (playing ? (now - lastPlayed.at) / 1000 : 0), volume: lastPlayed.volume, play: true, at: now };
        };
        // Сайт мог и не сменить плеер: тогда старый так и стоял бы на паузе, а новый не появился бы. Продолжает тот, что сейчас виден
        const resumeIfUnclaimed = (claim) => {
            scope.timeout(() => {
                if (handoff !== claim || !handoff) return;
                const msg = { type: 'AG_HANDOFF', episode: handoff.episode, time: handoff.time, volume: handoff.volume, play: handoff.play };
                handoff = null;
                const wins = new Set(provider.getPlayerWindows());
                document.querySelectorAll('iframe').forEach((frame) => {
                    if (frame.offsetWidth > 0 && wins.has(frame.contentWindow)) postDeep(frame.contentWindow, msg);
                });
            }, HANDOFF_UNCLAIMED_MS);
        };
        const startHandoff = () => {
            // Плеер уже меняют: опоздавшая жалоба старого кадра не должна сменить его ещё раз
            lastRecovery = Date.now();
            rememberHandoff();
            broadcast({ type: 'AG_PAUSE' });
            resumeIfUnclaimed(handoff);
        };
        scope.listen(document, 'ag-player-switch', startHandoff);
        scope.listen(document, 'ag-voice-switch', rememberHandoff);

        // Кадр скрытой вкладки сам не узнает, что его снова показали: ширина уже открывавшегося кадра после скрытия не обнуляется
        const shownFrames = new WeakMap();
        scope.interval(() => {
            const wins = new Set(provider.getPlayerWindows());
            document.querySelectorAll('iframe').forEach((frame) => {
                if (!frame.contentWindow || !wins.has(frame.contentWindow)) return;
                const shown = frame.offsetWidth > 0;
                if (shownFrames.get(frame) === shown) return;
                shownFrames.set(frame, shown);
                postDeep(frame.contentWindow, { type: 'AG_FRAME_SHOWN', shown });
            });
        }, FRAME_CHECK_MS);

        const applyAncestors = (el) => {
            let cur = el && el.parentElement;
            while (cur && cur !== document.body && cur !== document.documentElement) {
                cur.classList.add('ag-pfs-ancestor');
                cur = cur.parentElement;
            }
        };

        // The library waits for this cover before activating the new tab.
        let jump = null;
        const endJump = (failed = false) => {
            if (!jump) return;
            const { cover, timer, request } = jump;
            clearInterval(timer);
            jump = null;
            cover.remove();
            if (!failed) return;
            const note = document.createElement('button');
            const time = Math.floor(request.time / 60) + ':' + String(Math.floor(request.time % 60)).padStart(2, '0');
            note.textContent = 'Откройте серию ' + request.episode + ' вручную · ' + time + '   ×';
            note.style.cssText = 'position:fixed;top:16px;left:50%;transform:translateX(-50%);padding:14px;background:#171621;color:white;border:1px solid #ac8691;border-radius:12px;z-index:2147483647';
            note.onclick = () => note.remove();
            document.body.append(note);
            scope.timeout(() => note.remove(), 9000);
        };
        // AnimeGO и ru.yummyani.me создают кадр плеера, только когда до него долистали, а под заставкой листать некому.
        // Пока кадра нет, на новом сайте не за что зацепиться и по разметке: тогда проходим страницу шагами
        const revealPlayer = () => {
            if (Date.now() < jump.revealAt) return;
            jump.revealAt = Date.now() + REVEAL_EVERY_MS;
            const place = provider.getPlayerContainer();
            if (place) return place.scrollIntoView({ block: 'center', behavior: 'instant' });
            const end = document.documentElement.scrollHeight - innerHeight;
            window.scrollTo({ top: scrollY >= end - 1 ? 0 : scrollY + innerHeight * 0.6, behavior: 'instant' });
        };
        const openJumpPlayer = async () => {
            const { cover } = jump;
            jump.opened = true;
            // Заставка уходит последней, чтобы между ней и плеером не мелькал сайт
            try { await setPseudoFs('enable'); } finally { cover.remove(); }
        };
        // Озвучка из списка самого сайта (AnimeGO и другие): кадр плеера её переключить не может.
        // Сайт мог ещё не принимать нажатия, поэтому проверяем, переключилась ли, и пробуем ещё пару раз
        const pickSiteVoice = (own) => {
            if (own.asking) return;
            own.asking = true;
            Promise.resolve(provider.getShellSite()).then(async (lists) => {
                const voice = lists?.voices?.find(o => o.title === own.request.voice);
                if (!voice || voice.selected || own.voiceTries >= 3) { own.voiceDone = true; return; }
                own.voiceTries = (own.voiceTries || 0) + 1;
                own.waitUntil = Date.now() + 2500;
                await provider.shellPick('voices', voice.index);
            }).catch(() => { own.voiceDone = true; }).finally(() => { own.asking = false; });
        };
        const advanceJump = () => {
            if (!jump) return;
            const { request } = jump;
            // Пока вкладку не открыли, время не идёт: момент запустится, когда зритель на неё перейдёт
            if (document.hidden) {
                jump.deadline = Date.now() + JUMP_MS;
                return;
            }
            if (Date.now() > jump.deadline) return endJump(true);
            // Плеер ответил, но серия ещё не идёт (реклама, медленная сеть): дальше зритель ждёт в развёрнутом плеере
            if (jump.aliveAt && !jump.opened && Date.now() - jump.aliveAt > JUMP_COVER_MS) openJumpPlayer();
            if (jump.finishing || Date.now() < jump.waitUntil) return;
            const page = provider.pageEpisodes?.();
            if (page?.list?.length && String(page.current) !== request.episode) {
                // Сайт мог пропустить нажатие, пока загружался
                if (jump.chosen && Date.now() - jump.chosenAt > JUMP_RETRY_MS) jump.chosen = false;
                if (!jump.chosen && page.list.some(n => String(n) === request.episode)) {
                    const list = page.list.map(String);
                    const dir = list.indexOf(request.episode) < list.indexOf(String(page.current)) ? 'prev' : 'next';
                    const plan = nav.request({ dir, source: 'clip', current: page.current, list, target: request.episode });
                    if (!plan?.to) return;
                    // A direct jump must not enable the site's next-episode marathon.
                    jump.chosen = provider.openByNumber ? provider.openByNumber(plan.to) : provider.openEpisode(plan.to);
                    if (!jump.chosen) nav.cancel();
                    jump.chosenAt = Date.now();
                    jump.waitUntil = Date.now() + 1200;
                }
                return;
            }
            // Озвучка из списка самого сайта (AnimeGO и другие): кадр плеера её переключить не может. Пробуем один раз
            if (request.voice && !jump.voiceTried && provider.getShellSite) {
                const own = jump;
                own.voiceTried = true;
                own.waitUntil = Date.now() + 1000;
                Promise.resolve(provider.getShellSite()).then(async (lists) => {
                    const voice = lists?.voices?.find(o => o.title === request.voice);
                    if (jump !== own || !voice || voice.selected) return;
                    // Сайт перезагружает плеер с новой озвучкой: перемотку шлём уже ему
                    own.waitUntil = Date.now() + 2500;
                    await provider.shellPick('voices', voice.index);
                }).catch(() => {});
                return;
            }
            const wins = new Set(provider.getPlayerWindows());
            const shown = [...document.querySelectorAll('iframe')].filter(f => f.offsetWidth && wins.has(f.contentWindow));
            if (!shown.length) return revealPlayer();
            if (request.voice && !jump.voiceDone && provider.getShellSite) return pickSiteVoice(jump);
            for (const frame of shown) {
                jump.windows.add(frame.contentWindow);
                postDeep(frame.contentWindow, { ...request, type: 'AG_CLIP_SEEK', wanted: jump.wanted, selected: !!page?.current, deadline: Math.min(jump.deadline, Date.now() + JUMP_SEEK_MS) });
            }
        };
        // Сайты DLE меняют хвост адреса тайтла (…-u1.html → …-n2.html) и сами переводят со старого на новый.
        // Вкладку открыла видеотека по адресу клипа, поэтому подходит любая страница тайтла, на которую она пришла
        const samePage = (path) => path === location.pathname || provider.isTitlePage();
        const beginJump = (request, sender, reply) => {
            if (request?.type !== 'AG_CLIP_JUMP' || sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL('moments/index.html') ||
                request.site !== site.id || !samePage(request.path) || !Number.isFinite(request.time) || request.time < 0) return false;
            openJump(request);
            reply({ ready: jump.request.id === request.id });
            return false;
        };
        const openJump = (request) => {
            if (!jump) {
                const cover = document.createElement('div');
                cover.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0e0e15;color:#fff;display:grid;place-content:center;text-align:center;font:600 17px system-ui;gap:18px';
                cover.textContent = 'Anime+   ·   Открываем серию ' + request.episode + '…';
                const cancel = document.createElement('button');
                cancel.textContent = 'Показать сайт';
                cancel.style.cssText = 'background:#292934;color:white;cursor:pointer;border:0;border-radius:10px;padding:12px';
                cancel.onclick = () => endJump();
                cover.append(cancel);
                document.body.append(cover);
                jump = { request, cover, windows: new Set(), revealAt: 0, deadline: Date.now() + JUMP_MS, timer: setInterval(advanceJump, 250) };
                const own = jump;
                Promise.resolve(provider.getTitleInfo()).then((info) => { own.wanted = provider.getWantedSeason(info); }).catch(() => {});
            }
        };
        // Плеер потерял ссылку и попросил перезагрузить страницу: переход продолжается после загрузки
        const keepJump = () => {
            if (!jump) return;
            try { sessionStorage.setItem(JUMP_KEY, JSON.stringify({ request: jump.request, until: Date.now() + JUMP_MS })); } catch (e) {}
        };
        try {
            const kept = JSON.parse(sessionStorage.getItem(JUMP_KEY) || 'null');
            sessionStorage.removeItem(JUMP_KEY);
            if (kept?.until > Date.now() && kept.request.site === site.id && samePage(kept.request.path)) openJump(kept.request);
        } catch (e) {}
        // Страницу открыли по ссылке на момент: метку из адреса убираем, чтобы перезагрузка не уводила к нему снова
        const shared = window.AgMomentLink?.parse(location.href);
        if (shared) {
            history.replaceState(history.state, '', location.pathname + location.search);
            openJump({ type: 'AG_CLIP_JUMP', id: crypto.randomUUID(), site: site.id, path: location.pathname, ...shared });
        }
        if (chrome.runtime?.onMessage) {
            chrome.runtime.onMessage.addListener(beginJump);
            scope.add(() => { chrome.runtime.onMessage.removeListener?.(beginJump); endJump(); });
        }
        scope.listen(document, 'keydown', e => { if (e.key === 'Escape') endJump(); });

        const clearAncestors = () => {
            document.querySelectorAll('.ag-pfs-ancestor').forEach(el => el.classList.remove('ag-pfs-ancestor'));
        };

        const applyFs = (container) => {
            fsContainer = container;
            applyAncestors(container);
            container.classList.add('ag-pfs-active');
            document.body.classList.add('ag-no-scroll');
            document.documentElement.classList.add('ag-pfs-root');
        };

        const setPseudoFs = async (action, source) => {
            const container = provider.getPlayerContainer();
            const isActive = !!fsContainer;
            const enable = action === 'enable' || (action === 'toggle' && !isActive);
            if (enable && !isActive && container) {
                savedScrollY = window.scrollY;
                // Настоящий полный экран живёт на блоке, который переживает смену плеера
                const stable = (provider.getFullscreenContainer && provider.getFullscreenContainer()) || container;
                nativeFs = await window.AgNativeFs.request(stable);
                applyFs(nativeFs ? stable : container);
                // Браузер не разрешил настоящий полный экран (автозапуск без нажатия): разворачиваем окно
                if (!nativeFs) window.agSendMessage({ action: 'fullscreen_on' });
            } else if (!enable && isActive) {
                const wasNative = nativeFs;
                nativeFs = false;
                fsContainer.classList.remove('ag-pfs-active');
                clearAncestors();
                fsContainer = null;
                document.body.classList.remove('ag-no-scroll');
                document.documentElement.classList.remove('ag-pfs-root');
                if (wasNative) window.AgNativeFs.exit();
                else window.agSendMessage({ action: 'fullscreen_off' });
                requestAnimationFrame(() => window.scrollTo(0, savedScrollY));
            }
            broadcast({ type: 'AG_FS_STATE', active: !!fsContainer }, source);
        };

        // Выход средствами браузера: Esc, F11. Если сайт сам заменил блок плеера, полный экран снимается не по воле зрителя
        window.AgNativeFs.onExit(() => {
            if (!nativeFs || !fsContainer) return;
            if (!fsContainer.isConnected && provider.getPlayerContainer()) {
                nativeFs = false;
                applyFs(provider.getPlayerContainer());
                window.agSendMessage({ action: 'fullscreen_on' });
                return;
            }
            setPseudoFs('disable');
        });

        // Метки этой серии и озвучки у Kodik точнее общих: они показываются сразу, ещё до начала песни
        const kodikMarksFor = async (episode) => {
            if (!playerNow || playerNow.player === 'kodik') return null;
            const trust = (marks) => (marks ? {
                op: marks.op ? { ...marks.op, trusted: true, kodik: true } : null,
                ed: marks.ed ? { ...marks.ed, trusted: true, kodik: true } : null
            } : null);
            if (provider.getKodikMarks) return trust(await provider.getKodikMarks(episode, playerNow.voice));
            const url = provider.getKodikUrl ? provider.getKodikUrl() : null;
            if (!url) return null;
            return trust(await window.agSendMessage({ action: 'get_kodik_marks', url, episode, voice: playerNow.voice, season: playerNow.season, duration: playerNow.duration }));
        };

        // Ответы сети приходят в любом порядке: метки считаются только для самого свежего запроса
        let skipRequest = 0;
        const sendSkipData = async (target) => {
            const request = ++skipRequest;
            const episode = provider.getEpisode();
            const info = await provider.getTitleInfo();
            if (!info) return;
            const key = `${info.pageKey}#${episode}#${provider.getSkipKey ? provider.getSkipKey() : ''}#${playerNow ? `${playerNow.player}|${playerNow.voice}|${playerNow.season}` : ''}`;
            if (skipCache.key !== key) {
                let shikimoriId = info.shikimoriId;
                if (!shikimoriId) {
                    const resolved = await window.agSendMessage({ action: 'resolve_shikimori_id', titles: info.titles, year: info.year, kind: info.kind });
                    shikimoriId = resolved && resolved.id;
                }
                const own = await provider.getSkipData(episode);
                const kodik = await kodikMarksFor(episode);
                const known = (part) => (kodik && kodik[part] ? kodik[part] : (own && own[part].end > 0 ? own[part] : null));
                // Чего нет у Kodik и сайта, плеер найдёт по звуку
                const data = { op: known('op') || NO_MARKS.op, ed: known('ed') || NO_MARKS.ed };
                if (request !== skipRequest) return;
                skipCache = { key, data, malId: shikimoriId };
            }
            if (scope.disposed || request !== skipRequest) return;
            // ID Shikimori совпадает с MAL: по нему плеер находит отпечатки песен
            broadcast({ type: 'AS_DATA_UPDATE', data: skipCache.data, malId: skipCache.malId, episode }, target);
        };

        // Досмотрена последняя серия тайтла: плеер предлагает оценить его и открыть продолжение
        let finale = null;
        const showFinale = async (target, episode) => {
            const tracker = window.__agProgressTrackerActive;
            if (!tracker || !tracker.titleId) return;
            try {
                const id = await tracker.titleId();
                if (!id) return;
                const res = await window.agSendMessage({ action: 'get_title_finale', id, episode: provider.getEpisode(episode != null ? String(episode) : null) });
                if (scope.disposed || !res || !res.finished) return;
                finale = { id, sequel: res.sequel || null };
                post(target, { type: 'AG_FINALE', canRate: !!res.canRate, sequel: finale.sequel ? { title: finale.sequel.title, kind: finale.sequel.kind, year: finale.sequel.year } : null });
            } catch (e) {}
        };
        // Продолжение открывается на этом же сайте. Если его здесь нет, остаётся страница Shikimori: кнопка Anime+ на ней найдёт его на других сайтах
        const openSequel = async () => {
            if (!finale || !finale.sequel) return;
            const { id } = finale.sequel;
            let url = null;
            try {
                const res = site ? await window.agSendMessage({ action: 'resolve_site_url', siteId: site.id, shikimoriId: id }) : null;
                const found = res && res.url ? new URL(res.url) : null;
                const foundSite = found && found.protocol === 'https:' ? window.AgSites.byHost(found.hostname) : null;
                if (foundSite && foundSite.id === site.id) url = found.href;
            } catch (e) {}
            if (scope.disposed) return;
            // Нажатие было в кадре плеера, и новую вкладку отсюда браузер заблокировал бы: открываем в этой
            location.href = url || `https://shikimori.io/animes/${id}`;
        };

        // Команды принимаются только от плееров и сайтов из списка: любой кадр страницы не годится, реклама тоже кадр
        const fromPlayer = (e) => !!(window.isValidOrigin && window.isValidOrigin(e.origin));

        // ---------- Соседняя серия ----------
        // Одна команда зрителя сдвигает серию ровно на одну, даже если пришла дважды или из двух кадров (modules/shared/episode-switch.js)
        const nav = window.AgEpisodeSwitch.create({ place: 'page' });
        // Открытая серия по списку сайта и когда она сменилась
        let pageEpisode = { value: null, at: 0 };
        const readPage = () => {
            const page = provider.pageEpisodes();
            const value = page && page.current ? String(page.current) : null;
            if (value !== pageEpisode.value) pageEpisode = { value, at: Date.now() };
            return page && page.list && page.list.length ? page : null;
        };
        // Экземпляры кадров плеера: когда впервые написали и с какой серией страницы. Сообщение нового кадра значит,
        // что новая серия загрузилась, а сообщения старого кадра замок не открывают
        const frames = new Map();
        const frameOf = (id) => {
            if (!id) return null;
            if (!frames.has(id)) frames.set(id, { at: Date.now(), episode: pageEpisode.value });
            return frames.get(id);
        };
        const navDone = (id) => {
            const f = frameOf(id);
            const page = readPage();
            const since = nav.pendingAt();
            if (f && page) f.episode = pageEpisode.value;
            if (!nav.done({ episode: page ? page.current : null, fresh: !!f && since > 0 && f.at > since })) return;
            broadcast({ type: 'AG_NAV_DONE' });
        };
        const navigate = (data, source) => {
            const dir = data.dir === 'prev' ? 'prev' : 'next';
            const f = frameOf(data.frame);
            const page = readPage();
            if (page) {
                // С какой серии отправлена команда: её назвал кадр, иначе та, что была открыта, когда кадр появился
                const from = data.from != null ? String(data.from) : (f && f.episode);
                const plan = nav.request({ dir, source: data.source, from, current: page.current, list: page.list, changedAt: pageEpisode.at, by: data.frame });
                if (!plan || plan.edge) return;
                if (plan.to && provider.openEpisode(plan.to, dir)) {
                    if (f) f.episode = plan.to;
                    return;
                }
                // Открытая серия в списке не отмечена: остаётся стрелка сайта, замок до загрузки новой серии
                if (!plan.to && provider.navigate(dir)) return;
                nav.cancel();
            } else {
                // Номеров на странице нет: остаётся замок до загрузки новой серии
                const plan = nav.request({ dir, source: data.source, by: data.frame });
                if (!plan) return;
                if (provider.navigate(dir)) return;
                nav.cancel();
            }
            // Серии переключает сам плеер: команда уходит только тому кадру, который её прислал
            post(source, { type: 'AG_SWITCH_KODIK_EPISODE', dir, from: data.from, source: data.source });
        };
        // Сайт или плеер сам увёл серию дальше цели: возвращаем на цель. Без перехода список не читаем
        scope.interval(() => {
            if (!nav.watching()) return;
            const page = readPage();
            const back = page && page.current ? nav.check(page.current, page.list) : null;
            if (back) provider.openEpisode(back);
        }, FRAME_CHECK_MS);
        // Своё нажатие зрителя на странице (стрелки и список сайта): серию, которую он выбрал сам, не возвращаем
        const onViewer = (e) => { if (e.isTrusted) nav.touched(); };
        scope.listen(document, 'click', onViewer, true);
        scope.listen(document, 'keydown', onViewer, true);

        scope.listen(window, 'message', async (e) => {
            const data = e.data;
            if (!data || typeof data.type !== 'string' || !data.type.startsWith('AG_') || !fromPlayer(e)) return;
            // Кадр пишет часто (ход просмотра раз в 2 секунды): так страница знает, когда серия сменилась
            readPage();

            switch (data.type) {
                case 'AG_GET_DATA':
                case 'AG_PLAYER_READY': {
                    if (data.episode) provider.getEpisode(data.episode);
                    navDone(data.frame);
                    const info = await provider.getTitleInfo();
                    const episode = provider.getEpisode();
                    post(e.source, {
                        type: 'AG_DATA',
                        currentTitle: `${episode} серия - ${info ? info.title : document.title}`
                    });
                    post(e.source, { type: 'AG_FS_STATE', active: !!fsContainer });
                    // Марафон: зритель уже запускал этот тайтл, следующая серия стартует сама
                    if (info && sessionStorage.getItem(MARATHON_KEY) === String(info.pageKey)) {
                        post(e.source, { type: 'AG_MARATHON_CONFIRM' });
                    }
                    sendSkipData(e.source);
                    break;
                }
                case 'AG_CLIP_ALIVE':
                case 'AG_CLIP_READY': {
                    if (!jump || jump.finishing || jump.request.id !== data.id || document.hidden) break;
                    let parent = e.source;
                    try {
                        while (parent && parent.parent !== window && parent.parent !== parent) parent = parent.parent;
                    } catch { break; }
                    if (!jump.windows.has(parent) || !provider.getPlayerWindows().includes(parent)) break;
                    if (data.type === 'AG_CLIP_ALIVE') {
                        jump.aliveAt = jump.aliveAt || Date.now();
                        if (data.ad && !jump.opened) openJumpPlayer();
                        break;
                    }
                    jump.finishing = true;
                    // Зритель мог уже сам выйти из развёрнутого плеера: второй раз не разворачиваем
                    try { if (!jump.opened) await setPseudoFs('enable', e.source); }
                    finally { endJump(!jump?.opened && !fsContainer); }
                    break;
                }
                case 'AG_GET_START': {
                    if (jump) {
                        const { episode } = jump.request;
                        post(e.source, { type: 'AG_START', season: jump.request.season || jump.wanted || provider.getWantedSeason(await provider.getTitleInfo()), last: { episode } });
                        break;
                    }
                    const about = await provider.getTitleInfo();
                    // Серию могли смотреть и на другом сайте: учёт просмотра знает место остановки на всех
                    const tracker = window.__agProgressTrackerActive;
                    const last = tracker && tracker.lastWatched ? await tracker.lastWatched() : (window.agLastWatched ? window.agLastWatched() : null);
                    post(e.source, { type: 'AG_START', season: provider.getWantedSeason(about), last });
                    break;
                }
                // Плеер потерял одноразовую ссылку на видео: новую выдаёт только страница сайта
                case 'AG_RELOAD_PAGE': {
                    const key = `ag_reload_${location.pathname}`;
                    let last = 0;
                    try { last = Number(sessionStorage.getItem(key)) || 0; } catch (err) {}
                    if (Date.now() - last < RELOAD_EVERY_MS) break;
                    try { sessionStorage.setItem(key, String(Date.now())); } catch (err) {}
                    keepJump();
                    location.reload();
                    break;
                }
                case 'AG_SHELL_GET':
                    if (provider.getShellSite) post(e.source, { type: 'AG_SHELL_SITE', site: await provider.getShellSite() });
                    break;
                case 'AG_VIDEO_PROGRESS':
                    keyTarget = e.source;
                    if (data.isEnded) lastPlayed = null;
                    else if (data.duration >= MIN_EPISODE_SEC) {
                        lastPlayed = { episode: data.episode ?? null, page: provider.getEpisode(data.episode), time: data.currentTime, volume: data.volume, at: Date.now() };
                    }
                    break;
                case 'AG_PLAYER_NOW':
                    playerNow = { player: data.player, voice: data.voice, season: data.season, duration: data.duration };
                    sendSkipData(e.source);
                    break;
                case 'AG_GET_HANDOFF':
                    if (handoff && data.visible && Date.now() - handoff.at < HANDOFF_TTL_MS) {
                        post(e.source, { type: 'AG_HANDOFF', episode: handoff.episode, time: handoff.time, volume: handoff.volume, play: handoff.play });
                        handoff = null;
                    }
                    break;
                case 'AG_STALL': {
                    if (!settings.autoRecover || document.hidden || keyTarget !== e.source ||
                        !lastPlayed || !Number.isFinite(data.time) ||
                        Date.now()-lastPlayed.at > 5*60000 ||
                        Date.now()-lastRecovery < 120000 || !navigator.onLine) break;
                    // Зависла та же серия, что шла: ни плеер, ни страница с тех пор её не меняли.
                    // Сами номера сравнивать нельзя: Kodik, открытый сайтом сразу на третьей серии, называет её первой
                    const page = provider.getEpisode();
                    if (page !== lastPlayed.page || (data.episode != null && lastPlayed.episode != null &&
                        String(data.episode) !== String(lastPlayed.episode))) break;
                    lastRecovery = Date.now();
                    // Каждый плеер пробуем на серии один раз: если зависли все, дело в сети
                    const place = location.pathname + '#' + page;
                    if (recovered.place !== place) recovered = { place, tried: new Set() };
                    const next = await provider.recoveryTarget(recovered.tried);
                    if (!next || !lastPlayed || keyTarget !== e.source) break;
                    recovered.tried.add(next.current).add(next.name);
                    startHandoff();
                    // Место точное: видео стоит, прибавлять время с последнего сообщения не нужно
                    handoff.time = data.time;
                    if (provider.pageEpisodes()) handoff.episode = String(page);
                    next.open();
                    break;
                }
                case 'AG_SHELL_PICK':
                    // Серию зритель выбрал сам по номеру: замок и слежка за целью не нужны
                    if (data.kind === 'episodes') nav.viewer();
                    if (data.kind === 'players') startHandoff();
                    if (data.kind === 'voices') rememberHandoff();
                    if (provider.shellPick) {
                        await provider.shellPick(data.kind, Number(data.index));
                        scope.timeout(async () => post(e.source, { type: 'AG_SHELL_SITE', site: await provider.getShellSite() }), 600);
                    }
                    break;
                case 'AG_EPISODE_CHANGED':
                    provider.getEpisode(data.episode);
                    navDone(data.frame);
                    sendSkipData(e.source);
                    break;
                case 'AG_PSEUDO_FS':
                    setPseudoFs(data.action, e.source);
                    break;
                case 'AG_NAV':
                    navigate(data, e.source);
                    break;
                case 'AG_EPISODE_END':
                    if (data.duration >= MIN_EPISODE_SEC) showFinale(e.source, data.episode);
                    break;
                case 'AG_FINALE_RATE': {
                    if (!finale) break;
                    const res = await window.agSendMessage({ action: 'shiki_set_score', id: finale.id, score: Number(data.score) });
                    post(e.source, { type: 'AG_FINALE_RATED', ok: !!(res && res.success), score: Number(data.score) });
                    break;
                }
                case 'AG_FINALE_NEXT':
                    openSequel();
                    break;
                case 'AG_START_MARATHON': {
                    const started = await provider.getTitleInfo();
                    if (started) sessionStorage.setItem(MARATHON_KEY, String(started.pageKey));
                    break;
                }
            }
        });

        scope.listen(document, 'keydown', (e) => {
            if (e.key === 'Escape' && fsContainer) setPseudoFs('disable');
        });

        // Клавиши плеера работают, даже если зритель нажал на страницу мимо плеера: нажатие уходит в кадр,
        // который последним показывал видео. Стрелки вне полного экрана остаются странице: ими её прокручивают
        let keys = settings.keys || {};
        const onStorage = (changes, area) => {
            if (area === 'local' && changes.ag_settings) window.getSettings().then((fresh) => { keys = fresh.keys; });
        };
        chrome.storage.onChanged.addListener(onStorage);
        scope.add(() => chrome.storage.onChanged.removeListener && chrome.storage.onChanged.removeListener(onStorage));
        const PAGE_KEYS = /^(arrow|page|home|end|space)/;
        scope.listen(window, 'keydown', (e) => {
            if (!keyTarget || e.defaultPrevented) return;
            // Поле внутри Shadow DOM (значок лисы) снаружи выглядит его хозяином: смотрим настоящую цель
            const t = e.composedPath()[0];
            if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
            const full = fsContainer || document.fullscreenElement;
            const action = window.agKeyAction(e, keys) || (full && e.code === 'Space' ? 'pause' : null);
            if (!action) return;
            // Скриншот скачивает файл: мимо плеера случайная буква на странице этого делать не должна
            if ((PAGE_KEYS.test(keys[action]) || action === 'shot') && !fsContainer && !document.fullscreenElement) return;
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat || action.startsWith('vol')) post(keyTarget, { type: 'AG_KEY', action });
        }, true);

        // Сайт пересоздаёт iframe при смене серии (ru.yummyani.me) — переносим режим на новый контейнер
        scope.observe(() => {
            if (!fsContainer) return;
            const current = provider.getPlayerContainer();
            if (current && current !== fsContainer && !nativeFs) {
                fsContainer.classList.remove('ag-pfs-active');
                clearAncestors();
                current.classList.add('ag-pfs-active');
                applyAncestors(current);
                fsContainer = current;
            }
        }, { root: document.body, wait: 200 });

        // Уход со страницы (SPA) — снять фуллскрин, иначе страница останется заблокированной
        scope.add(() => {
            if (fsContainer) setPseudoFs('disable');
            clearAncestors();
        });
    };
})();
