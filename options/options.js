// options/options.js
// Страница настроек расширения: меню разделов слева (оформление, вид плеера, озвучка, клавиши, случайное аниме, помощь),
// открыт один раздел за раз. Изменения сохраняются сразу

(async function () {
    'use strict';

    const $ = (id) => document.getElementById(id);
    const KINDS = { tv: 'Сериалы', movie: 'Фильмы', ova: 'OVA', ona: 'ONA', special: 'Спешлы' };
    const KEYS = [
        ['fs', 'На весь экран'],
        ['skip', 'Пропустить песню или перемотать на 89 секунд'],
        ['next', 'Следующая серия'],
        ['prev', 'Предыдущая серия'],
        ['forward', 'Вперёд на 5 секунд'],
        ['rewind', 'Назад на 5 секунд'],
        ['mute', 'Выключить и вернуть звук'],
        ['volUp', 'Громче на 5%'],
        ['volDown', 'Тише на 5%'],
        ['speedUp', 'Быстрее'],
        ['speedDown', 'Медленнее'],
        ['shot', 'Скриншот кадра']
    ];
    // Подпись клавиши так, как она нарисована на клавиатуре
    const KEY_LABELS = {
        arrowleft: '←', arrowright: '→', arrowup: '↑', arrowdown: '↓', space: 'Пробел', escape: 'Esc',
        ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift'
    };
    const SHIFTED = { '.': '>', ',': '<', '/': '?', ';': ':', "'": '"', '[': '{', ']': '}', '-': '_', '=': '+', '`': '~' };
    const keyLabel = (combo) => {
        const parts = String(combo).split('+').filter(Boolean);
        if (!parts.length) parts.push('+');
        const key = parts.pop();
        const shifted = parts.includes('shift') && SHIFTED[key];
        const label = KEY_LABELS[key] || shifted || (key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1));
        return parts.map(p => KEY_LABELS[p] || p).concat(label).join(' + ');
    };

    // Перетаскивание (озвучки, кнопки панели) начинается, когда указатель ушёл дальше этого
    const DRAG_START_PX = 4;
    const FEEDBACK_URL = 'https://animeplus-timings.ruscadred.workers.dev/v1/feedback';
    const FIX_VOTE_URL = 'https://animeplus-timings.ruscadred.workers.dev/v1/fixes/vote';

    let settings = await window.getSettings();
    let statusTimer = null;

    const showStatus = (text) => {
        $('status').textContent = text;
        $('status').classList.add('on');
        clearTimeout(statusTimer);
        statusTimer = setTimeout(() => $('status').classList.remove('on'), 1600);
    };

    const save = async (patch) => {
        settings = await window.agPatchSettings(patch);
        showStatus('Сохранено');
    };

    // ---------- Оформление плеера ----------
    // Превью собирается из тех же стилей и разметки, что и оболочка в плеере, поэтому всегда совпадает с ней
    const { SKINS, BAR_ITEMS, CUSTOM_MAX, STYLE, TEMPLATE, icon, cleanCustom, cleanValues, presetOf, paintSkin, placeWindow, barColorUsed, hiddenOf, orderOf } = window.AgShellView;
    // Крупное превью размером с обычный плеер на сайте, миниатюры как плеер на весь экран
    const STAGE_W = 784;
    const THUMB_W = 1120;
    // Нарисованный кадр: ночное небо, луна и холмы
    const SCENE = 'radial-gradient(circle at 72% 28%, #fdf6d8 0 4.2%, rgba(253,246,216,.22) 4.8%, transparent 15%), radial-gradient(120% 60% at 25% 100%, #141a33 55%, transparent 56%), radial-gradient(90% 50% at 85% 100%, #1d2140 55%, transparent 56%), linear-gradient(170deg, #1d2547 0%, #4b3a6e 55%, #b0607a 100%)';
    const previewOf = (skin, width) => {
        const host = document.createElement('div');
        host.style.width = `${width}px`;
        host.style.height = `${Math.round(width * 9 / 16)}px`;
        const shadow = host.attachShadow({ mode: 'open' });
        shadow.innerHTML = `<style>${STYLE}</style>${TEMPLATE}`;
        const q = (sel) => shadow.querySelector(sel);
        q('.root').dataset.skin = skin;
        q('.surface').style.background = SCENE;
        q('.title').textContent = 'Монолог фармацевта';
        q('.sub').textContent = 'Сезон 2 · Серия 7 · AniLibria';
        q('.player-name').textContent = 'Плеер Kodik';
        q('.big').innerHTML = icon('pause');
        q('[data-act="mute"]').innerHTML = icon('vol');
        q('.clock').textContent = '7:42 / 23:40';
        q('.buffer').style.width = '46%';
        q('.done').style.width = '32.5%';
        q('.thumb').style.left = '32.5%';
        q('.zones').innerHTML = '<i class="zone" style="left:6%;width:6.3%"></i><i class="zone" style="left:88%;width:6.3%"></i>';
        return { host, shadow };
    };
    // Оболочка рассчитана на размер кадра плеера: рамка уменьшает её целиком
    const fit = (frame) => {
        const host = frame.firstElementChild;
        if (host) host.style.transform = `scale(${frame.clientWidth / parseFloat(host.style.width)})`;
    };
    const resized = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => entries.forEach(e => fit(e.target))) : null;
    const mount = (frame, skin, width) => {
        const view = previewOf(skin, width);
        frame.replaceChildren(view.host);
        fit(frame);
        if (resized) resized.observe(frame);
        return view.shadow;
    };

    // Крупное превью можно нажимать: открываются те же панели, что в плеере, с примерными списками.
    // Это только показ: выбор серии, озвучки и переключатели в превью ничего не сохраняют
    const demo = { season: 1, episode: 6, voiceTab: 'voice', voice: 0, player: 0, quality: 1, speed: 1, screen: null, sleep: 0, paused: false, muted: false, toggles: null };
    const DEMO_VOICES = [['AniLibria', 24], ['AniDub', 24], ['Studio Band', 18], ['Dream Cast', 24], ['JAM', 12], ['SHIZA Project', 24]];
    const DEMO_SUBS = [['Русские субтитры', 24], ['Надписи', 10]];
    const DEMO_PLAYERS = ['Kodik', 'Плеер сайта', 'Запасной плеер'];
    const DEMO_QUALITY = ['1080p', '720p', '480p', '360p'];
    const DEMO_SPEEDS = [0.75, 1, 1.25, 1.5, 2];
    const toggleNames = [['Автопропуск опенинга', 'autoSkipOp'], ['Автопропуск эндинга', 'autoSkipEd'], ['Автопереход на следующую серию', 'autoNext'], ['Автозапуск серии', 'autoPlay'], ['Пропуск по звуку', 'audioSkip'], ['Двойной клик: перемотка и весь экран', 'showDBL']];
    let stage = null;
    let openPanel = null;
    let noteTimer = null;

    const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const head = (title) => `<h3>${title}<button type="button" data-p="close" aria-label="Закрыть">${icon('close')}</button></h3>`;
    const chips = (items, style = '') => `<div class="chips"${style ? ` style="${style}"` : ''}>${items.map(([label, on, p]) => `<button type="button" class="chip${on ? ' on' : ''}" data-p="${p}">${esc(label)}</button>`).join('')}</div>`;
    const row = (name, on, p, meta = '') => `<button type="button" class="row${on ? ' on' : ''}" data-p="${p}"><span class="mark">${on ? icon('check') : ''}</span><span class="name">${esc(name)}</span><span class="meta">${meta}</span></button>`;
    // Меню настроек в превью то же, что в плеере: главный экран и экраны списков
    const backHead = (title) => `<h3>${title}<button type="button" class="back" data-p="back" aria-label="Назад">${icon('chevronLeft')}</button><button type="button" data-p="close" aria-label="Закрыть">${icon('close')}</button></h3>`;
    const menu = (screen, name, value) => `<button type="button" class="row menu" data-p="screen:${screen}"><span class="name">${name}</span><span class="meta">${value}</span>${icon('chevronRight')}</button>`;
    const sleepLabel = (n) => (n ? `${n} ${n === 1 ? 'серия' : n < 5 ? 'серии' : 'серий'}` : 'Выкл');
    const settingsScreen = () => {
        const list = (body) => `<div class="scroll">${body}</div>`;
        if (demo.screen === 'quality') return backHead('Качество') + list(DEMO_QUALITY.map((q, i) => row(q, demo.quality === i, `quality:${i}`)).join(''));
        if (demo.screen === 'speed') return backHead('Скорость') + list(DEMO_SPEEDS.map((v, i) => row(`${v}x`, demo.speed === i, `speed:${i}`)).join(''));
        if (demo.screen === 'auto') return backHead('Пропуск и переход') + list(toggleNames.map(([label, key]) => `<button type="button" class="row${demo.toggles[key] ? ' on' : ''}" role="switch" aria-checked="${demo.toggles[key]}" data-p="toggle:${key}"><span class="name">${label}</span><span class="sw"></span></button>`).join(''));
        if (demo.screen === 'sleep') return backHead('Таймер сна') + list(`<div class="sleep"><div class="sleep-counter"><button type="button" class="chip" data-p="sleep:-1">−</button><span class="sleep-value">${sleepLabel(demo.sleep)}</span><button type="button" class="chip" data-p="sleep:1">+</button></div><div class="cap sleep-hint">После стольких серий плеер остановится</div></div>`);
        const on = toggleNames.filter(([, key]) => demo.toggles[key]).length;
        return head('Настройки') + list(menu('quality', 'Качество', DEMO_QUALITY[demo.quality])
            + menu('speed', 'Скорость', `${DEMO_SPEEDS[demo.speed]}x`)
            + menu('auto', 'Пропуск и переход', on === toggleNames.length ? 'Всё включено' : on ? `${on} из ${toggleNames.length}` : 'Выключено')
            + menu('sleep', 'Таймер сна', sleepLabel(demo.sleep))
            + '<div class="menu-line"></div><button type="button" class="row" data-p="more"><span class="name">Все настройки</span></button>');
    };
    const PANELS = {
        episodes: () => head('Серии')
            + chips([['Сезон 1', demo.season === 0, 'season:0'], ['Сезон 2', demo.season === 1, 'season:1']])
            + `<div class="scroll"><div class="grid">${Array.from({ length: 24 }, (_, i) => `<button type="button" class="ep${i === demo.episode ? ' now' : ''}${i < demo.episode ? ' seen' : ''}" data-p="ep:${i}">${i + 1}</button>`).join('')}</div></div>`,
        voices: () => {
            const list = demo.voiceTab === 'voice' ? DEMO_VOICES : DEMO_SUBS;
            const offset = demo.voiceTab === 'voice' ? 0 : DEMO_VOICES.length;
            return head('Озвучка')
                + `<label class="field">${icon('search')}<input placeholder="Найти озвучку" aria-label="Найти озвучку"></label>`
                + chips([[`Озвучка ${DEMO_VOICES.length}`, demo.voiceTab === 'voice', 'tab:voice'], [`Субтитры ${DEMO_SUBS.length}`, demo.voiceTab === 'subtitles', 'tab:subtitles']])
                + `<div class="scroll">${list.map(([name, count], i) => row(name, demo.voice === offset + i, `voice:${offset + i}`, `${count} сер.`)).join('')}</div>`;
        },
        players: () => head('Плеер') + `<div class="scroll">${DEMO_PLAYERS.map((name, i) => row(name, demo.player === i, `player:${i}`)).join('')}</div>`,
        clips: () => head('Клипы<i class="beta">бета</i>') + '<div class="scroll"><div class="makers">'
            + `<button type="button" class="maker">${icon('camera')}<b>Кадр</b><small>клавиша C</small></button>`
            + `<button type="button" class="maker">${icon('scissors')}<b>Клип</b><small>до 60 секунд</small></button>`
            + '</div></div>',
        settings: () => settingsScreen()
    };
    const NOTES = { back: '−5 с', fwd: '+5 с', skip: '+89 с', prev: 'Предыдущая серия', next: 'Следующая серия', full: 'В плеере откроется на весь экран', pip: 'В плеере откроется картинка в картинке' };

    const note = (text) => {
        const el = stage.querySelector('.note');
        el.textContent = text;
        el.classList.add('on');
        clearTimeout(noteTimer);
        noteTimer = setTimeout(() => el.classList.remove('on'), 1100);
    };
    const renderPanel = () => {
        const root = stage.querySelector('.root');
        const panel = stage.querySelector('.panel');
        panel.classList.toggle('on', !!openPanel);
        panel.innerHTML = openPanel ? PANELS[openPanel]() : '';
        placeWindow(root, openPanel);
        for (const name of Object.keys(PANELS)) stage.querySelector(`[data-act="${name}"]`).setAttribute('aria-expanded', String(openPanel === name));
    };
    const onStageClick = (e) => {
        const act = e.target.closest('[data-act]');
        const pick = e.target.closest('[data-p]');
        if (act) {
            const name = act.dataset.act;
            if (PANELS[name]) {
                openPanel = openPanel === name ? null : name;
                demo.screen = null;
            }
            else if (name === 'toggle') {
                demo.paused = !demo.paused;
                act.innerHTML = icon(demo.paused ? 'play' : 'pause');
            } else if (name === 'mute') {
                demo.muted = !demo.muted;
                act.innerHTML = icon(demo.muted ? 'mute' : 'vol');
            } else if (NOTES[name]) note(NOTES[name]);
            if (PANELS[name]) renderPanel();
            return;
        }
        if (pick) {
            const [kind, value] = pick.dataset.p.split(':');
            if (kind === 'close') openPanel = null;
            else if (kind === 'season') demo.season = Number(value);
            else if (kind === 'ep') demo.episode = Number(value);
            else if (kind === 'tab') demo.voiceTab = value;
            else if (kind === 'voice') demo.voice = Number(value);
            else if (kind === 'player') demo.player = Number(value);
            else if (kind === 'screen') demo.screen = value;
            else if (kind === 'back') demo.screen = null;
            else if (kind === 'quality') { demo.quality = Number(value); demo.screen = null; }
            else if (kind === 'speed') { demo.speed = Number(value); demo.screen = null; }
            else if (kind === 'sleep') demo.sleep = Math.max(0, Math.min(50, demo.sleep + Number(value)));
            else if (kind === 'toggle') demo.toggles[value] = !demo.toggles[value];
            else if (kind === 'more') return note('Вы уже на этой странице');
            renderPanel();
            return;
        }
        // Щелчок по кадру закрывает панель, как в плеере
        if (e.target.closest('.surface') && openPanel) {
            openPanel = null;
            renderPanel();
        }
    };

    // ---------- Свои темы и конструктор ----------
    // Своя тема собирается из независимых частей (AgShellView.KNOBS). Хранятся в custom_skins, встроенные не меняются
    const customs = () => (Array.isArray(settings.custom_skins) ? settings.custom_skins.map(cleanCustom).filter(c => c && c.id) : []);
    const entries = () => [
        ...SKINS.map(s => ({ id: s.id, name: s.name, tag: s.tag })),
        ...customs().map(c => ({ id: c.id, name: c.name, tag: 'своя тема', custom: c }))
    ];
    const currentEntry = () => entries().find(e => e.id === settings.playerSkin) || entries()[0];
    // Правка, которая ещё не сохранена: { id (null у новой), name, values }
    let draft = null;
    let deleteArmed = false;

    // Превью показывает правку сразу, а без правки — выбранную тему
    const paintStage = (order) => {
        const root = stage.querySelector('.root');
        if (draft) paintSkin(root, { playerWindows: settings.playerWindows, playerSkin: '__draft', custom_skins: [{ id: '__draft', name: draft.name, values: draft.values }] });
        else paintSkin(root, order ? { ...barNow(), playerOrder: order } : barNow());
        placeWindow(root, openPanel);
    };

    // ---------- Как открываются окна плеера ----------
    const windowsNow = () => (settings.playerWindows === 'popup' ? 'popup' : 'side');
    const pickWindows = async (value) => {
        if (value === windowsNow()) return;
        await save({ playerWindows: value });
        // Разницу видно только по открытому окну
        if (!openPanel) {
            openPanel = 'settings';
            demo.screen = null;
        }
        renderSkins();
        renderPanel();
    };
    $('winChoice').addEventListener('click', (e) => {
        const b = e.target.closest('[data-windows]');
        if (b) pickWindows(b.dataset.windows);
    });
    $('winChoice').addEventListener('keydown', (e) => {
        if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key)) return;
        e.preventDefault();
        const next = windowsNow() === 'popup' ? 'side' : 'popup';
        pickWindows(next).then(() => $('winChoice').querySelector(`[data-windows="${next}"]`).focus());
    });

    // ---------- Кнопки плеера ----------
    // Полоса под превью повторяет нижнюю панель: кнопку перетаскивают мышью или стрелками влево-вправо, нажатие прячет её
    // или возвращает. Промежуток делит панель на левую и правую группу. Выбор общий для всех тем (playerOrder, playerHide)
    const CHIP_FACE = { skip: [icon('skip'), '+89'], clock: [null, '7:42'], vol: [icon('vol')], episodes: [icon('list'), 'Серии', true], voices: [icon('mic'), 'Озвучка', true], players: [icon('screen'), 'Плеер', true], clips: [icon('scissors'), 'Клипы', true], settings: [icon('gear')], full: [icon('full')] };
    const chipsOf = () => [...$('barOrder').children];
    const chipOf = (id) => $('barOrder').querySelector(`[data-id="${id}"]`);
    let justDragged = false;
    let chipDragging = false;
    // Нажатия идут быстрее записи: показываем сразу, а пишем по очереди, чтобы одна запись не затёрла другую
    let barPending = {};
    let barQueue = Promise.resolve();
    const barNow = () => ({ ...settings, ...barPending });
    const saveBar = (patch) => {
        barPending = { ...barPending, ...patch };
        const mine = barPending;
        renderSkins();
        barQueue = barQueue.then(() => save(patch)).then(() => {
            if (barPending === mine) barPending = {};
            renderSkins();
        });
    };
    const toggleButton = (id) => {
        const hide = hiddenOf(barNow());
        saveBar({ playerHide: hide.includes(id) ? hide.filter(x => x !== id) : [...hide, id] });
    };

    const renderBar = () => {
        if (chipDragging) return;
        const order = orderOf(barNow());
        const hide = hiddenOf(barNow());
        $('pipShow').checked = !hide.includes('pip');
        $('barReset').hidden = !hide.length && order.join() === BAR_ITEMS.map(x => x.id).join();
        const strip = $('barOrder');
        const sig = JSON.stringify([order, hide]);
        if (strip.dataset.sig === sig) return;
        strip.dataset.sig = sig;
        const focused = strip.contains(document.activeElement) ? document.activeElement.dataset.id : null;
        strip.replaceChildren(...order.map((id) => {
            const item = BAR_ITEMS.find(x => x.id === id);
            const b = document.createElement('button');
            b.type = 'button';
            b.className = `chip${id === 'gap' ? ' gap' : ''}`;
            b.dataset.id = id;
            b.setAttribute('role', 'listitem');
            const shown = !hide.includes(id);
            b.classList.toggle('off', !shown);
            if (item.hide) b.setAttribute('aria-pressed', String(shown));
            const state = item.hide ? (shown ? 'видна, нажмите, чтобы убрать' : 'убрана, нажмите, чтобы вернуть') : 'видна всегда';
            b.title = `${item.name}: ${state}`;
            b.setAttribute('aria-label', `${item.name}, ${state}. Стрелки влево и вправо меняют место`);
            if (id === 'gap') b.innerHTML = '<span>пусто</span>';
            else {
                const [svg, text, label] = CHIP_FACE[id];
                b.innerHTML = `${svg || ''}${text ? `<span${label ? ' class="label"' : ''}>${esc(text)}</span>` : ''}`;
            }
            b.addEventListener('pointerdown', (e) => {
                if (e.button === 0) startChipDrag(b, e);
            });
            return b;
        }));
        if (focused) chipOf(focused).focus();
    };

    function startChipDrag(chip, down) {
        const strip = $('barOrder');
        const startX = down.clientX;
        let dragging = false;
        const move = (e) => {
            if (!dragging) {
                if (Math.abs(e.clientX - startX) < DRAG_START_PX) return;
                dragging = chipDragging = true;
                chip.classList.add('dragging');
                strip.classList.add('sorting');
            }
            e.preventDefault();
            // Кнопка встаёт перед первой соседней, чья середина правее указателя, иначе в конец
            const before = chipsOf().filter(c => c !== chip).find(c => {
                const r = c.getBoundingClientRect();
                return e.clientX < r.left + r.width / 2;
            });
            if (before ? chip.nextElementSibling !== before : strip.lastElementChild !== chip) {
                strip.insertBefore(chip, before || null);
                paintStage(chipsOf().map(c => c.dataset.id));
            }
        };
        const up = () => {
            document.removeEventListener('pointermove', move);
            document.removeEventListener('pointerup', up);
            document.removeEventListener('pointercancel', up);
            if (!dragging) return;
            chipDragging = false;
            chip.classList.remove('dragging');
            strip.classList.remove('sorting');
            // Щелчок, которым закончилось перетаскивание, кнопку не прячет
            justDragged = true;
            setTimeout(() => { justDragged = false; }, 0);
            const order = chipsOf().map(c => c.dataset.id);
            strip.dataset.sig = JSON.stringify([order, hiddenOf(barNow())]);
            if (order.join() !== orderOf(barNow()).join()) saveBar({ playerOrder: order });
        };
        document.addEventListener('pointermove', move);
        document.addEventListener('pointerup', up);
        document.addEventListener('pointercancel', up);
    }

    $('barOrder').addEventListener('click', (e) => {
        const chip = e.target.closest('.chip');
        if (!chip || justDragged) return;
        const item = BAR_ITEMS.find(x => x.id === chip.dataset.id);
        if (item.hide) toggleButton(item.id);
        else if (item.id !== 'gap') showStatus(`«${item.name}»: эту кнопку убрать нельзя`);
    });
    $('barOrder').addEventListener('keydown', (e) => {
        const chip = e.target.closest('.chip');
        const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
        if (!chip || !step) return;
        e.preventDefault();
        const order = orderOf(barNow());
        const i = order.indexOf(chip.dataset.id);
        const j = i + step;
        if (j < 0 || j >= order.length) return;
        [order[i], order[j]] = [order[j], order[i]];
        saveBar({ playerOrder: order });
    });
    $('pipShow').addEventListener('change', () => toggleButton('pip'));
    $('barReset').addEventListener('click', () => saveBar({ playerOrder: BAR_ITEMS.map(x => x.id), playerHide: [] }));

    const renderSkins = () => {
        const now = currentEntry();
        if (!stage) {
            // Переключатели в превью начинают с настоящих значений зрителя
            const s = settings;
            demo.toggles = { autoSkipOp: s.autoSkip !== false && s.autoSkipOp !== false, autoSkipEd: s.autoSkip !== false && s.autoSkipEd !== false, autoNext: s.autoNext !== false, autoPlay: s.autoPlay !== false, audioSkip: s.audioSkip !== false, showDBL: s.showDBL !== false };
            stage = mount($('skinPreview'), SKINS[0].id, STAGE_W);
            stage.addEventListener('click', onStageClick);
            stage.addEventListener('keydown', (e) => {
                e.stopPropagation();
                if (e.key === 'Escape' && openPanel) {
                    openPanel = null;
                    renderPanel();
                }
            });
        }
        renderBar();
        // Тема меняется на том же превью: открытая панель остаётся, темы удобно сравнивать
        paintStage();
        for (const b of $('winChoice').children) {
            const on = b.dataset.windows === windowsNow();
            b.setAttribute('aria-checked', String(on));
            b.tabIndex = on ? 0 : -1;
        }
        $('edPanelWarn').hidden = windowsNow() !== 'popup';
        $('skinName').textContent = draft ? (draft.name.trim() || 'Моя тема') : now.name;
        $('skinTag').textContent = draft ? 'правка, ещё не сохранено' : now.tag;
        $('skinCopy').hidden = !!now.custom || !!draft;
        $('skinEdit').hidden = !now.custom || !!draft;
        $('skinDelete').hidden = !now.custom || !!draft;
        if (!deleteArmed) $('skinDelete').textContent = 'Удалить';
        const full = customs().length >= CUSTOM_MAX;
        $('skinCreate').disabled = full || !!draft;
        $('skinLimit').hidden = !full;

        // Список перестраивается, только когда меняется набор тем или своя тема
        const list = $('skinList');
        const all = entries();
        const sig = JSON.stringify([barNow().playerOrder, barNow().playerHide, all.map(e => [e.id, e.name, e.custom ? e.custom.values : null])]);
        if (list.dataset.sig !== sig) {
            list.dataset.sig = sig;
            list.replaceChildren();
            for (const e of all) {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = `skin${e.custom ? ' mine' : ''}`;
                b.dataset.skin = e.id;
                b.setAttribute('role', 'radio');
                b.title = e.tag;
                const frame = document.createElement('span');
                frame.className = 'preview';
                frame.setAttribute('aria-hidden', 'true');
                const name = document.createElement('b');
                name.className = 'skin-name';
                name.textContent = e.name;
                b.append(frame, name);
                b.addEventListener('click', () => {
                    // Выбор другой темы во время правки отменяет правку
                    if (draft) closeEditor();
                    deleteArmed = false;
                    if (b.getAttribute('aria-checked') === 'true') return;
                    save({ playerSkin: e.id }).then(renderSkins);
                });
                // Рамка уже на странице: ширина нужна, чтобы уменьшить оболочку
                list.appendChild(b);
                const shadow = mount(frame, SKINS[0].id, THUMB_W);
                paintSkin(shadow.querySelector('.root'), { playerSkin: e.id, playerOrder: barNow().playerOrder, playerHide: barNow().playerHide, custom_skins: e.custom ? [e.custom] : [] });
            }
        }
        for (const b of list.children) {
            const on = b.dataset.skin === now.id;
            b.setAttribute('aria-checked', String(on));
            b.tabIndex = on ? 0 : -1;
        }
    };

    // Стрелки переключают тему, как обычная группа переключателей
    $('skinList').addEventListener('keydown', (e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step || draft) return;
        e.preventDefault();
        const all = entries();
        const i = all.findIndex(x => x.id === currentEntry().id);
        const next = all[(i + step + all.length) % all.length].id;
        save({ playerSkin: next }).then(() => {
            renderSkins();
            $('skinList').querySelector(`[data-skin="${next}"]`).focus();
        });
    });

    // Поля редактора: значение конструктора, элемент и перевод в обе стороны
    const percent = { get: (el) => Number(el.value) / 100, set: (el, v) => { el.value = String(Math.round(v * 100)); } };
    const number = { get: (el) => Number(el.value), set: (el, v) => { el.value = String(v); } };
    const text = { get: (el) => el.value, set: (el, v) => { el.value = v; } };
    const flag = { get: (el) => el.checked, set: (el, v) => { el.checked = v; } };
    const FIELDS = [
        ['bar', 'edBar', text], ['barColor', 'edBarColor', text], ['barAlpha', 'edBarAlpha', percent],
        ['title', 'edTitlePos', text], ['center', 'edCenter', text], ['big', 'edBig', text],
        ['panel', 'edPanel', text], ['panelColor', 'edPanelColor', text], ['panelAlpha', 'edPanelAlpha', percent],
        ['size', 'edSize', text], ['labels', 'edLabels', flag], ['radius', 'edRadius', number], ['rail', 'edRail', number], ['font', 'edFont', text],
        ['accent', 'edAccent', text], ['text', 'edText', text], ['scrim', 'edScrim', percent], ['blur', 'edBlur', flag]
    ];
    const notes = () => {
        const v = draft.values;
        $('edBarAlphaNote').textContent = `${Math.round(v.barAlpha * 100)}%`;
        $('edPanelAlphaNote').textContent = `${Math.round(v.panelAlpha * 100)}%: ${v.panelAlpha >= 0.95 ? 'сплошные' : 'кадр просвечивает'}`;
        $('edRadiusNote').textContent = `${v.radius} px`;
        $('edRailNote').textContent = `${v.rail} px`;
        $('edScrimNote').textContent = `${Math.round(v.scrim * 100)}%`;
        $('edCenterWarn').hidden = v.center !== 'big';
        const barUsed = barColorUsed(v);
        $('edBarWarn').hidden = barUsed;
        for (const id of ['edBarColor', 'edBarAlpha']) {
            $(id).disabled = !barUsed;
            $(id).closest('.ed-row').classList.toggle('off', !barUsed);
        }
    };

    const fillEditor = () => {
        ED_NAME.value = draft.name;
        for (const [key, id, kind] of FIELDS) kind.set($(id), draft.values[key]);
        $('edThumb').checked = draft.values.thumb === 'always';
        notes();
    };
    const readEditor = () => {
        draft.name = ED_NAME.value;
        const v = draft.values;
        for (const [key, id, kind] of FIELDS) v[key] = kind.get($(id));
        v.thumb = $('edThumb').checked ? 'always' : 'hover';
    };
    const ED_NAME = $('edName');

    // Части темы на вкладках: видна одна группа ручек, превью рядом
    const edGroups = [...$('skinEditor').querySelectorAll('.ed-group')];
    const showEdTab = (index) => {
        edGroups.forEach((g, i) => { g.hidden = i !== index; });
        [...$('edTabs').children].forEach((b, i) => {
            b.setAttribute('aria-selected', String(i === index));
            b.tabIndex = i === index ? 0 : -1;
        });
    };
    $('edTabs').replaceChildren(...edGroups.map((g, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'ed-tab';
        b.setAttribute('role', 'tab');
        b.textContent = g.dataset.tab;
        b.addEventListener('click', () => showEdTab(i));
        return b;
    }));
    $('edTabs').addEventListener('keydown', (e) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const tabs = [...$('edTabs').children];
        const next = (tabs.indexOf(document.activeElement) + step + tabs.length) % tabs.length;
        showEdTab(next);
        tabs[next].focus();
    });

    // Во время правки превью и ручки стоят рядом (класс editing у карточки), список тем убран
    const showEditor = (on) => {
        $('skinEditor').hidden = !on;
        $('skinEditor').closest('.card').classList.toggle('editing', on);
        if (on) showEdTab(0);
    };
    const openEditor = (next, title) => {
        // Порядок и набор кнопок настраиваются отдельно, под превью: тема берёт нынешние и в правке их не меняет
        draft = { id: next.id, name: next.name, values: { ...cleanValues(next.values), order: orderOf(barNow()), hide: hiddenOf(barNow()) } };
        deleteArmed = false;
        $('edTitle').textContent = title;
        fillEditor();
        showEditor(true);
        renderSkins();
    };
    function closeEditor() {
        draft = null;
        showEditor(false);
        renderSkins();
    }

    $('skinCreate').addEventListener('click', () => openEditor({ id: null, name: 'Моя тема', values: presetOf(SKINS[0].id) }, 'Новая тема'));
    $('skinCopy').addEventListener('click', () => {
        const now = currentEntry();
        openEditor({ id: null, name: `${now.name}, копия`.slice(0, 30), values: presetOf(now.id) }, `Новая тема на основе «${now.name}»`);
    });
    $('skinEdit').addEventListener('click', () => {
        const c = currentEntry().custom;
        if (c) openEditor({ id: c.id, name: c.name, values: c.values }, `Правка «${c.name}»`);
    });
    $('skinDelete').addEventListener('click', () => {
        const now = currentEntry();
        if (!now.custom) return;
        // Удаление насовсем: первое нажатие только спрашивает
        if (!deleteArmed) {
            deleteArmed = true;
            $('skinDelete').textContent = 'Точно удалить?';
            return;
        }
        deleteArmed = false;
        save({ custom_skins: customs().filter(c => c.id !== now.id), playerSkin: SKINS[0].id }).then(renderSkins);
    });
    $('skinEditor').addEventListener('input', () => {
        if (!draft) return;
        readEditor();
        notes();
        renderSkins();
    });
    $('edCancel').addEventListener('click', closeEditor);
    $('skinEditor').addEventListener('submit', (e) => {
        e.preventDefault();
        if (!draft) return;
        readEditor();
        const id = draft.id || `custom-${Date.now().toString(36)}`;
        const clean = cleanCustom({ id, name: draft.name, values: draft.values });
        const list = customs();
        const at = list.findIndex(c => c.id === id);
        if (at >= 0) list[at] = clean;
        else list.push(clean);
        draft = null;
        showEditor(false);
        save({ custom_skins: list, playerSkin: id }).then(renderSkins);
    });
    renderSkins();

    // ---------- Визуал расширения ----------
    // Стиль и тема окна расширения и страниц расширения. Образец в карточке — те же переменные, что у страниц
    // (modules/shared/looks.css по атрибутам data-look и data-theme), поэтому он всегда совпадает с настоящим видом
    // Темы две. Пока зритель не выбрал сам, тема «auto» — родная тема стиля, и отмечена она
    const LOOK_THEMES = [['light', 'Светлая'], ['dark', 'Тёмная']];
    const lookMini = (style, theme) => `<span class="look-mini" data-look="${style}" data-theme="${theme}" aria-hidden="true">
        <span class="lm-head"><img src="../icons/icon32.png" alt=""><b class="lm-brand">Anime<em>+</em></b><span class="lm-btn">Выбрать сайт</span></span>
        <span class="lm-title">Смотрю</span>
        <span class="lm-pills"><i class="is-on">Все</i><i>TV</i><i>Фильмы</i></span>
        <span class="lm-grid"><i><s></s></i><i><s></s></i><i><s></s></i></span>
    </span>`;
    const renderLook = () => {
        const look = window.AgLook.clean(settings.look);
        const shown = window.AgLook.resolve(look).theme;
        $('lookThemes').innerHTML = LOOK_THEMES.map(([id, label]) =>
            `<button type="button" class="look-theme" role="radio" data-theme-pick="${id}" aria-checked="${shown === id}">${label}</button>`).join('');
        $('lookList').innerHTML = window.AgLook.STYLES.map((s) => {
            const on = s.id === look.style;
            const theme = window.AgLook.resolve({ style: s.id, theme: look.theme }).theme;
            return `<button type="button" class="look-card" role="radio" data-style="${s.id}" aria-checked="${on}">
                ${lookMini(s.id, theme)}
                <b class="look-name">${s.name}</b><small class="look-about">${s.about}</small>
            </button>`;
        }).join('');
    };
    $('lookThemes').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-theme-pick]');
        if (!btn) return;
        const look = window.AgLook.clean(settings.look);
        save({ look: { ...look, theme: btn.dataset.themePick } }).then(renderLook);
    });
    $('lookList').addEventListener('click', (e) => {
        const card = e.target.closest('.look-card');
        if (!card) return;
        const look = window.AgLook.clean(settings.look);
        save({ look: { ...look, style: card.dataset.style } }).then(renderLook);
    });
    renderLook();
    // Оформление могли поменять в другой вкладке настроек: отметки здесь обновляются сами
    window.agOnSettingsChange((fresh) => {
        settings = fresh;
        renderWatch();
        renderBar();
        renderLook();
    });

    // ---------- Озвучка ----------
    const moveVoice = (from, to) => {
        const list = [...settings.voice_priority_list];
        list.splice(to, 0, list.splice(from, 1)[0]);
        return save({ voice_priority_list: list }).then(renderVoices);
    };

    // Перетаскивание: строка встаёт на новое место прямо во время движения, порядок сохраняется при отпускании.
    // Тянуть можно за всю строку, кроме кнопки удаления; короткое нажатие без движения ничего не двигает
    const voiceRows = () => [...$('voiceList').children];
    const renumber = () => voiceRows().forEach((li, i) => { li.querySelector('.rank').textContent = i + 1; });

    function startVoiceDrag(li, down) {
        const list = $('voiceList');
        const startY = down.clientY;
        let dragging = false;
        const move = (e) => {
            if (!dragging) {
                if (Math.abs(e.clientY - startY) < DRAG_START_PX) return;
                dragging = true;
                li.classList.add('dragging');
                list.classList.add('sorting');
            }
            e.preventDefault();
            // Строка встаёт перед первой соседней, чья середина ниже указателя, иначе в конец
            const before = voiceRows().filter(r => r !== li).find(r => {
                const rect = r.getBoundingClientRect();
                return e.clientY < rect.top + rect.height / 2;
            });
            if (before ? li.nextElementSibling !== before : list.lastElementChild !== li) {
                list.insertBefore(li, before || null);
                renumber();
            }
        };
        const up = () => {
            document.removeEventListener('pointermove', move);
            document.removeEventListener('pointerup', up);
            document.removeEventListener('pointercancel', up);
            if (!dragging) return;
            li.classList.remove('dragging');
            list.classList.remove('sorting');
            const order = voiceRows().map(r => r.dataset.name);
            if (order.join('\n') !== settings.voice_priority_list.join('\n')) save({ voice_priority_list: order }).then(renderVoices);
        };
        document.addEventListener('pointermove', move);
        document.addEventListener('pointerup', up);
        document.addEventListener('pointercancel', up);
    }

    function renderVoices() {
        const list = settings.voice_priority_list;
        $('voiceList').replaceChildren(...list.map((name, i) => {
            const li = document.createElement('li');
            li.className = 'voice';
            li.dataset.name = name;
            li.addEventListener('pointerdown', (e) => {
                if (e.button !== 0 || e.target.closest('.icon-btn')) return;
                e.preventDefault();
                startVoiceDrag(li, e);
            });
            // Ручка: за неё видно, что строку можно тянуть, а с клавиатуры стрелки двигают озвучку на одно место
            const grip = document.createElement('span');
            grip.className = 'grip';
            grip.tabIndex = 0;
            grip.setAttribute('role', 'button');
            grip.setAttribute('aria-label', `Перетащить: ${name}. Стрелки вверх и вниз меняют место`);
            grip.title = 'Перетащите, чтобы поменять место';
            grip.innerHTML = '<svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor"><circle cx="2.5" cy="2.5" r="1.4"/><circle cx="7.5" cy="2.5" r="1.4"/><circle cx="2.5" cy="7" r="1.4"/><circle cx="7.5" cy="7" r="1.4"/><circle cx="2.5" cy="11.5" r="1.4"/><circle cx="7.5" cy="11.5" r="1.4"/></svg>';
            grip.addEventListener('keydown', (e) => {
                const to = e.key === 'ArrowUp' ? i - 1 : e.key === 'ArrowDown' ? i + 1 : -1;
                if (to < 0 || to >= list.length) return;
                e.preventDefault();
                moveVoice(i, to).then(() => voiceRows()[to].querySelector('.grip').focus());
            });
            const rank = document.createElement('span');
            rank.className = 'rank';
            rank.textContent = i + 1;
            const title = document.createElement('span');
            title.className = 'name';
            title.textContent = name;
            const button = (label, svg, disabled, onClick) => {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'icon-btn';
                b.setAttribute('aria-label', `${label}: ${name}`);
                b.title = label;
                b.disabled = disabled;
                b.innerHTML = svg;
                b.addEventListener('click', onClick);
                return b;
            };
            li.append(
                grip,
                rank,
                title,
                button('Удалить', window.AgUI.icon('close', 13), false, () => {
                    save({ voice_priority_list: list.filter((_, n) => n !== i) }).then(renderVoices);
                })
            );
            return li;
        }));
    }

    $('autoVoice').checked = settings.auto_select_voice !== false;
    $('autoVoice').addEventListener('change', (e) => save({ auto_select_voice: e.target.checked }));
    $('voiceForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const name = $('voiceInput').value.trim();
        if (!name || settings.voice_priority_list.includes(name)) return;
        $('voiceInput').value = '';
        save({ voice_priority_list: [...settings.voice_priority_list, name] }).then(renderVoices);
    });
    renderVoices();

    // ---------- Случайное аниме ----------
    const score = String(settings.random_min_score ?? '6').replace(/\.0$/, '');
    $('randomScore').value = [...$('randomScore').options].some(o => o.value === score) ? score : '6';
    $('randomScore').addEventListener('change', (e) => {
        save({ random_min_score: e.target.value === 'any' ? 'any' : parseFloat(e.target.value) });
    });

    const activeKinds = Array.isArray(settings.random_kinds) ? settings.random_kinds : Object.keys(KINDS);
    $('randomKinds').replaceChildren(...Object.entries(KINDS).map(([kind, label]) => {
        const chip = document.createElement('label');
        chip.className = 'chip';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.value = kind;
        input.checked = activeKinds.includes(kind);
        input.addEventListener('change', () => {
            const checked = [...$('randomKinds').querySelectorAll('input:checked')].map(i => i.value);
            // Хотя бы один тип нужен: иначе подбирать было бы не из чего
            if (!checked.length) {
                input.checked = true;
                return;
            }
            save({ random_kinds: checked });
        });
        chip.append(input, label);
        return chip;
    }));

    // ---------- Клавиши ----------
    let stopListening = null;
    const renderKeys = () => {
        $('keyList').replaceChildren(...KEYS.map(([action, title]) => {
            const row = document.createElement('div');
            row.className = 'key-row';
            const name = document.createElement('span');
            name.textContent = title;
            // Кадр — из раздела клипов, а он пока весь бета
            if (action === 'shot') {
                const beta = document.createElement('small');
                beta.className = 'clip-beta';
                beta.textContent = 'Бета';
                name.append(beta);
            }
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'key-btn';
            btn.dataset.action = action;
            btn.textContent = keyLabel(settings.keys[action]);
            btn.setAttribute('aria-label', `${title}: ${keyLabel(settings.keys[action])}`);
            btn.addEventListener('click', () => {
                if (stopListening) stopListening();
                btn.classList.add('listening');
                btn.textContent = '...';
                const onKey = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    // Shift, Ctrl и Alt сами по себе ещё не клавиша: ждём ту, что нажмут вместе с ними
                    const combos = window.agKeyCombos(e);
                    if (!combos.length) return;
                    stopListening();
                    if (e.key === 'Escape') return;
                    // По месту на клавиатуре, если оно известно: так клавиша работает в любой раскладке
                    const key = combos[combos.length - 1];
                    const keys = { ...settings.keys, [action]: key };
                    // Одна клавиша не делает двух дел: у соседа, который её занимал, оказывается прежняя клавиша этого действия
                    const taken = Object.keys(settings.keys).find(a => a !== action && settings.keys[a] === key);
                    if (taken) keys[taken] = settings.keys[action];
                    save({ keys }).then(renderKeys);
                };
                stopListening = () => {
                    document.removeEventListener('keydown', onKey, true);
                    stopListening = null;
                    renderKeys();
                };
                document.addEventListener('keydown', onKey, true);
            });
            row.append(name, btn);
            return row;
        }));
    };
    renderKeys();

    // ---------- Поддержка ----------
    const version = chrome.runtime.getManifest().version;
    const FEEDBACK_ERRORS = {
        limit: 'Слишком много сообщений. Попробуйте через час.',
        busy: 'Сегодня пришло слишком много сообщений. Попробуйте завтра.',
        'bad message': 'Сообщение слишком короткое или слишком длинное.'
    };

    const DIAG_MAX = 3500;
    const browserLine = () => {
        const match = navigator.userAgent.match(/(YaBrowser|Edg|OPR|Chrome)\/(\d+)/);
        return `${match ? `${match[1]} ${match[2]}` : 'Браузер не определён'}, ${navigator.platform}`;
    };
    const diagText = async () => {
        let log = '';
        try {
            const res = await chrome.runtime.sendMessage({ action: 'diag_summary' });
            log = (res && res.text) || '';
        } catch (err) {}
        return `${browserLine()}\n${log || 'Сбоев не записано'}`.slice(0, DIAG_MAX);
    };
    const showDiag = async () => { $('feedbackDiagText').textContent = await diagText(); };
    document.querySelector('.feedback-diag-text').addEventListener('toggle', showDiag);
    showDiag();

    // Где случилась ошибка: options/support-quiz.js. Что именно случилось, зритель пишет сам
    const Quiz = window.AgSupportQuiz;
    const form = $('feedbackForm');
    const picked = (group) => {
        const input = form.querySelector(`input[name="${group}"]:checked`);
        return input ? input.value : '';
    };
    const pick = (group, value) => {
        const input = [...form.querySelectorAll(`input[name="${group}"]`)].find(i => i.value === value);
        if (input) input.checked = true;
    };
    $('quizTopics').replaceChildren(...Quiz.TOPICS.map((topic) => {
        const chip = document.createElement('label');
        chip.className = 'chip';
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = 'quiz-topic';
        input.value = topic.id;
        const text = document.createElement('span');
        text.textContent = topic.label;
        if (topic.note) {
            const note = document.createElement('small');
            note.textContent = topic.note;
            text.append(note);
        }
        chip.append(input, text);
        return chip;
    }));
    $('quizPlayers').replaceChildren(...[...Quiz.PLAYERS, Quiz.UNKNOWN_PLAYER].map((value) => {
        const chip = document.createElement('label');
        chip.className = 'chip';
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = 'quiz-player';
        input.value = value;
        chip.append(input, value);
        return chip;
    }));
    const option = (value, label = value) => {
        const el = document.createElement('option');
        el.value = value;
        el.textContent = label;
        return el;
    };
    $('quizSite').replaceChildren(option('', 'Выберите сайт'), ...(window.AgSites ? window.AgSites.list : []).map(site => option(site.name)), option(Quiz.OTHER_SITE));

    const answers = () => ({
        topic: picked('quiz-topic'),
        site: $('quizSite').value,
        title: $('quizTitle').value,
        episode: $('quizEpisode').value,
        player: picked('quiz-player'),
        text: $('feedbackMessage').value,
        private: $('feedbackPrivate').checked
    });
    const FIELD_OF = { site: 'quizSite', title: 'quizTitle', text: 'feedbackMessage' };
    const markMissing = (gaps) => {
        for (const el of form.querySelectorAll('.q-missing')) el.classList.remove('q-missing');
        for (const gap of gaps) {
            const field = form.querySelector(`[data-field="${gap}"]`) || form.querySelector(`.q[data-q="${gap}"]`);
            if (field) field.classList.add('q-missing');
        }
    };
    const refresh = () => {
        const a = answers();
        const topic = Quiz.byId(a.topic);
        const place = (topic && topic.place) || {};
        form.querySelector('.q[data-q="place"]').hidden = !Object.keys(place).length;
        for (const name of ['site', 'title', 'episode', 'player']) {
            const field = form.querySelector(`[data-field="${name}"]`);
            field.hidden = !(name in place);
            // Необязательное поле подписано, чтобы его не заполняли наугад
            field.querySelector('span').firstChild.textContent = { site: 'Сайт', title: 'Аниме', episode: 'Серия', player: 'Плеер' }[name] + (place[name] === false ? ' (если есть)' : '') + (name === 'player' ? ' ' : '');
        }
        form.querySelector('.q[data-q="text"]').hidden = !topic;
        $('quizActions').hidden = !topic;
        $('quizTextTitle').textContent = topic && topic.kind === 'idea' ? 'Ваша идея' : 'Опишите, что случилось';
        $('feedbackMessage').placeholder = topic ? topic.hint : '';
        // Подсветка гаснет, как только ответ появился
        if (form.querySelector('.q-missing')) markMissing(Quiz.missing(a));
    };
    form.addEventListener('input', refresh);
    form.addEventListener('change', refresh);
    refresh();

    // Окно расширения передаёт в адресе, что было открыто: сайт, тайтл и серию. Зритель их только проверяет
    const fillPlace = async () => {
        const params = new URLSearchParams(location.search);
        const site = window.AgSites && params.get('site') ? window.AgSites.byId(params.get('site')) : null;
        let stored = {};
        try { stored = await chrome.storage.local.get(['ag_watch_history', 'ag_player_choice']); } catch (err) {}
        const history = Array.isArray(stored && stored.ag_watch_history) ? stored.ag_watch_history : [];
        $('quizTitles').replaceChildren(...history.map(h => h && (h.russian || h.name)).filter(Boolean).map(title => option(title, '')));
        if (!site) return;
        $('quizSite').value = site.name;
        $('quizTitle').value = (params.get('title') || '').slice(0, 120);
        $('quizEpisode').value = (params.get('ep') || '').slice(0, 20);
        // Плеер, который зритель выбрал на этом сайте; без выбора расширение включает Kodik, на AnimeVost свой плеер
        const choice = stored && stored.ag_player_choice && stored.ag_player_choice[site.id];
        const player = Quiz.PLAYERS.find(p => choice && p.toLowerCase() === String(choice).toLowerCase().replace(/^плеер\s*/, ''))
            || (site.platform === 'vost' ? 'AnimeVost' : 'Kodik');
        pick('quiz-player', player);
        $('quizPlaceNote').hidden = false;
        // Со страницы тайтла пишут чаще всего про плеер: зритель может выбрать другое
        if (!picked('quiz-topic')) pick('quiz-topic', params.get('title') ? 'player' : 'site');
        refresh();
        if (location.hash === '#support') $('feedbackMessage').focus({ preventScroll: true });
    };
    fillPlace();

    // После отправки форма готова к новому письму: ответы «где» остаются, их обычно не меняют
    const resetQuiz = () => {
        for (const id of ['feedbackMessage', 'feedbackContact']) $(id).value = '';
        $('feedbackPrivate').checked = false;
        markMissing([]);
    };

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const result = $('feedbackResult');
        result.classList.remove('error');
        const gaps = Quiz.missing(answers());
        if (gaps.length) {
            markMissing(gaps);
            result.classList.add('error');
            result.textContent = gaps.length === 1 && gaps[0] === 'text'
                ? `Опишите, что случилось, хотя бы ${Quiz.MIN_TEXT} знаков.`
                : 'Заполните отмеченные поля: без них ошибку не найти.';
            const field = FIELD_OF[gaps[0]] ? $(FIELD_OF[gaps[0]]) : form.querySelector(`[data-field="${gaps[0]}"] input, .q[data-q="${gaps[0]}"] input`);
            field.scrollIntoView({ block: 'center' });
            field.focus({ preventScroll: true });
            return;
        }
        result.textContent = 'Отправляем...';
        $('feedbackSend').disabled = true;
        let error = 'Не удалось отправить. Попробуйте ещё раз чуть позже.';
        let sent = false;
        const diag = $('feedbackDiag').checked ? await diagText() : '';
        const { kind, message } = Quiz.compose(answers());
        try {
            const response = await fetch(FEEDBACK_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    kind,
                    message,
                    contact: $('feedbackContact').value,
                    website: $('feedbackWebsite').value,
                    version,
                    diag
                }),
                signal: AbortSignal.timeout(15000)
            });
            const data = await response.json().catch(() => ({}));
            sent = response.ok && data.ok === true;
            error = FEEDBACK_ERRORS[data.error] || error;
        } catch (err) {}
        $('feedbackSend').disabled = false;
        // При ошибке ответы остаются в форме, чтобы не отвечать заново
        if (sent) {
            resetQuiz();
            result.textContent = 'Спасибо, сообщение отправлено.';
        } else {
            result.classList.add('error');
            result.textContent = error;
        }
    });

    const watchPrefs = [
        ['autoRecover','Сменить зависший плеер','После 20 секунд буферизации включим другой плеер с того же места. На AnimeVost плеер один, там менять не на что.','загрузка зависание источник'],
        ['evenSound','Выравнивать громкость','Смягчает резкие звуки на совместимых плеерах. Положение ползунка не меняется.','звук нормализация компрессор'],
        ['autoPlay','Автозапуск серии','Начинать воспроизведение при открытии.','старт'],
        ['autoNext','Следующая серия','Автоматически переходить дальше после окончания серии.','автопереход марафон'],
        ['autoSkipOp','Пропускать опенинги','Когда известно время начала и конца заставки.','автопропуск вступление скип'],
        ['autoSkipEd','Пропускать эндинги','Когда известны границы финальных титров.','автопропуск скип'],
        ['audioSkip','Распознавать музыку','Искать опенинги и эндинги по звуку прямо на устройстве.','отпечаток']
    ];
    function renderWatch() {
        for (const [key] of watchPrefs) {
            const input = $(key);
            if (!input) continue;
            input.checked = ['autoSkipOp','autoSkipEd'].includes(key) ?
                settings.autoSkip !== false && settings[key] !== false : !!settings[key];
        }
    }
    for (const [key,name,detail] of watchPrefs) {
        const row = document.createElement('label');
        row.className = 'row';
        row.innerHTML = '<span><b></b><small></small></span><span class="switch"><input type="checkbox"><i></i></span>';
        row.querySelector('b').textContent = name;
        row.querySelector('small').textContent = detail;
        const input = row.querySelector('input');
        input.id = key;
        input.onchange = async () => {
            const patch = { [key]:input.checked };
            if (key === 'autoSkipOp' || key === 'autoSkipEd') {
                patch.autoSkipOp = $('autoSkipOp').checked;
                patch.autoSkipEd = $('autoSkipEd').checked;
                patch.autoSkip = patch.autoSkipOp || patch.autoSkipEd;
            }
            const controls = $('watchRows').querySelectorAll('input');
            controls.forEach(el=>{el.disabled = true;});
            try { await save(patch); }
            catch { showStatus('Не удалось сохранить'); }
            finally { renderWatch(); controls.forEach(el=>{el.disabled = false;}); }
        };
        $('watchRows').append(row);
    }
    renderWatch();

    // ---------- Разделы ----------
    // Открыт один раздел за раз, выбранный записан в адресе. Старые ссылки (#support, #guide) ведут в «Помощь»
    const PANES = ['look', 'watch', 'player', 'voice', 'keys', 'random', 'backup', 'help'];
    const ALIASES = { support: 'help', guide: 'help', skin: 'player' };
    const paneOf = (hash) => {
        const name = hash.replace(/^#/, '');
        return PANES.includes(name) ? name : ALIASES[name] || PANES[0];
    };
    const showPane = (name) => {
        for (const pane of document.querySelectorAll('.pane')) pane.hidden = pane.dataset.pane !== name;
        for (const link of document.querySelectorAll('.nav-item')) {
            if (link.dataset.pane === name) link.setAttribute('aria-current', 'page');
            else link.removeAttribute('aria-current');
        }
        window.scrollTo(0, 0);
        // Ссылка «Написать» сразу ставит курсор на первый вопрос (а если всё подставлено, в описание: fillPlace)
        if (location.hash === '#support') (picked('quiz-topic') ? $('feedbackMessage') : $('quizTopics').querySelector('input')).focus({ preventScroll: true });
    };
    window.addEventListener('hashchange', () => showPane(paneOf(location.hash)));
    // Повторное нажатие «Написать» при том же адресе hashchange не даёт
    $('helpBanner').addEventListener('click', () => {
        if (location.hash === '#support') showPane('help');
    });
    showPane(paneOf(location.hash));
    // Настройки на странице читаются при открытии: после загрузки копии открываем её заново
    window.AgBackup.mount(document, () => setTimeout(() => location.reload(), 1200));

    const query = $('prefQuery'), results = $('prefResults');
    const searchIndex = [
        ...watchPrefs.map(([key,name,detail,aliases])=>['watch',name,key,aliases+' '+detail]),
        ['watch','Мои клипы','clipGuide','скачать фрагмент mp4 клип видео'],
        ['look','Оформление','look-title','тема цвета стиль светлая тёмная'],
        ['player','Вид плеера','skin-title','скин управление кнопки превью'],
        ['player','Кнопки плеера','btnPickTitle','убрать скрыть спрятать порядок переставить перетащить кнопку клипы ножницы 89 озвучка серии звук картинка в картинке'],
        ['voice','Озвучка','voice-title','приоритет студия автовыбор'],
        ['keys','Клавиши','keys-title','комбинации горячие перемотка'],
        ['random','Случайное аниме','random-title','фильтры жанры рейтинг'],
        ['backup','Копия данных','backup-title','перенос библиотека история файл сохранить загрузить новый компьютер экспорт импорт'],
        ['help','Помощь','helpBanner','обратная связь проблема поддержка']
    ];
    const cleanQuery = s => s.toLowerCase().replaceAll('ё','е').trim();
    query.oninput = () => {
        results.replaceChildren();
        const q = cleanQuery(query.value);
        results.hidden = !q;
        if (!q) return;
        for (const [pane,name,id,aliases] of searchIndex) {
            const text = cleanQuery(name+' '+aliases);
            if (!q.split(/\s+/).every(word=>text.includes(word))) continue;
            const link = document.createElement('a');
            link.href = '#'+pane;
            link.textContent = name;
            link.onclick = e => {
                e.preventDefault();
                results.hidden = true;
                query.value = '';
                history.pushState(null,'','#'+pane);
                showPane(pane);
                const target = id === 'helpBanner' ? document.querySelector('.pane[data-pane="help"] h2') : $(id);
                if (!target) return;
                if (target.tagName !== 'INPUT') target.tabIndex = -1;
                target.focus({preventScroll:true});
                (target.closest('.row') || target).scrollIntoView({block:'center'});
            };
            results.append(link);
        }
        if (!results.childElementCount) results.textContent = 'Совпадений нет';
    };
    query.onfocus = query.oninput;
    document.addEventListener('keydown', e => {
        if (results.hidden) return;
        if (e.key === 'Escape') { results.hidden = true; query.value = ''; query.focus(); }
        if (e.target === query && e.key === 'Enter') { e.preventDefault(); results.querySelector('a')?.click(); }
    });
    document.addEventListener('click',e=>{ if (!e.target.closest('.pref-search')) results.hidden = true; });

    // ---------- Что исправлено (options/fix-tree.js) ----------
    // Голос привязан к установке: случайный номер в хранилище расширения, сервер хранит только его хэш.
    // Свои голоса помним здесь же, чтобы показать нажатую кнопку
    const voterId = async () => {
        const { ag_fix_voter: id } = await chrome.storage.local.get('ag_fix_voter');
        if (id) return id;
        const fresh = crypto.randomUUID();
        await chrome.storage.local.set({ ag_fix_voter: fresh });
        return fresh;
    };
    const myFixVotes = async () => (await chrome.storage.local.get('ag_fix_votes')).ag_fix_votes || {};
    const voteFix = async (update, vote, comment) => {
        const response = await fetch(FIX_VOTE_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ update, vote, comment, voter: await voterId(), version: chrome.runtime.getManifest().version })
        });
        if (!response.ok) throw Object.assign(new Error('vote'), { status: response.status });
        const votes = await myFixVotes();
        if (vote) votes[update] = vote;
        else delete votes[update];
        await chrome.storage.local.set({ ag_fix_votes: votes });
        return response.json();
    };
    // Список грузится, только когда зритель открыл «Помощь»
    let fixTree = null;
    const mountFixes = () => {
        if (fixTree || document.querySelector('.pane[data-pane="help"]').hidden) return;
        fixTree = window.AgFixTree.mount($('fixTree'), { vote: voteFix, myVotes: myFixVotes });
    };
    window.addEventListener('hashchange', mountFixes);
    mountFixes();

    // ---------- Экскурсия ----------
    $('helpFox').innerHTML = window.AgGuideFox.svg('wink');
    window.AgGuide.mark('settings');
    $('guideRestart').addEventListener('click', async () => {
        await window.AgGuide.reset();
        await window.AgGuide.mark('settings');
        showStatus('Откройте окно расширения, лиса уже ждёт');
    });
})();
