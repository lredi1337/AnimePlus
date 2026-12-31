// Экскурсия с лисой: состояние заданий, позы кота и подсказки в плеере
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { read, loadInContext, flush } = require('./helpers');

function loadGuide(initial) {
    const store = { ag_guide: initial };
    let writes = 0;
    const chrome = {
        storage: { local: {
            get: async (keys) => Object.fromEntries(keys.map(k => [k, store[k]])),
            set: async (obj) => { writes++; Object.assign(store, obj); }
        } }
    };
    const ctx = loadInContext(['modules/shared/guide.js'], { chrome });
    return { AgGuide: ctx.AgGuide, store, writes: () => writes };
}

test('задание отмечается один раз и не сбрасывает остальные', async () => {
    const { AgGuide, store, writes } = loadGuide({ tourDone: true, tasks: { play: true } });
    await AgGuide.mark('skip');
    await AgGuide.mark('skip');
    await AgGuide.mark('неизвестное');
    assert.equal(writes(), 1);
    assert.deepEqual({ ...store.ag_guide.tasks }, { play: true, skip: true });
    assert.equal(store.ag_guide.tourDone, true);
});

test('два действия подряд не теряют задание', async () => {
    const { AgGuide, store } = loadGuide({ tasks: {} });
    await Promise.all([AgGuide.mark('skip'), AgGuide.mark('panel'), AgGuide.patch({ tipsDone: true })]);
    assert.deepEqual({ ...store.ag_guide.tasks }, { skip: true, panel: true });
    assert.equal(store.ag_guide.tipsDone, true);
});

test('оценка: Shikimori не нужен, а без обучения просьба приходит через три дня', async () => {
    const { AgGuide } = loadGuide({});
    const DAY = 864e5;
    const now = 100 * DAY;
    const state = (s) => AgGuide.normalize({ tourDone: true, firstSeen: now, ...s });
    const trained = { play: true, skip: true, panel: true, settings: true };

    assert.equal(AgGuide.ratingDue(state({ tasks: trained }), now), true, 'все задания, кроме Shikimori');
    assert.equal(AgGuide.ratingDue(state({ tasks: { play: true } }), now), false, 'только начал');
    assert.equal(AgGuide.ratingDue(state({ tasks: { play: true }, firstSeen: now - 3 * DAY }), now), true, 'смотрит три дня');
    assert.equal(AgGuide.ratingDue(state({ tasks: {}, firstSeen: now - 30 * DAY }), now), false, 'ни разу не смотрел');
    assert.equal(AgGuide.ratingDue(AgGuide.normalize({ tasks: trained }), now), false, 'пока идёт экскурсия');
    assert.equal(AgGuide.ratingDue(state({ tasks: trained, rated: true }), now), false, 'уже оценил');
});

test('«Не сейчас»: ещё раз через две недели, после второго отказа больше не спрашиваем', async () => {
    const { AgGuide } = loadGuide({});
    const DAY = 864e5;
    const now = 100 * DAY;
    let state = AgGuide.normalize({ tourDone: true, firstSeen: 1, tasks: { play: true, skip: true, panel: true, settings: true } });

    state = AgGuide.normalize({ ...state, ...AgGuide.ratingLater(state, now) });
    assert.equal(AgGuide.ratingDue(state, now + 13 * DAY), false);
    assert.equal(AgGuide.ratingDue(state, now + 15 * DAY), true);

    state = AgGuide.normalize({ ...state, ...AgGuide.ratingLater(state, now + 15 * DAY) });
    assert.equal(state.rated, true);
    assert.equal(AgGuide.ratingDue(state, now + 100 * DAY), false);
});

test('день первого запуска запоминается один раз', async () => {
    const { AgGuide, store } = loadGuide({});
    await AgGuide.mark('play');
    const first = store.ag_guide.firstSeen;
    assert.ok(first > 0);
    await AgGuide.patch({ tourDone: true });
    assert.equal(store.ag_guide.firstSeen, first);
});

test('прогресс и испорченные данные', async () => {
    const { AgGuide } = loadGuide('мусор');
    const state = await AgGuide.read();
    assert.equal(state.tourDone, false);
    assert.equal(AgGuide.progress(state).done, 0);
    const all = Object.fromEntries(AgGuide.TASKS.map(t => [t.id, true]));
    assert.equal(AgGuide.progress(AgGuide.normalize({ tasks: all })).finished, true);
});

test('у лисы разные позы, а неизвестная не ломает рисунок', () => {
    const fox = require('../modules/shared/guide-fox.js');
    const drawings = fox.POSES.map(p => fox.svg(p));
    assert.ok(fox.POSES.length >= 8);
    assert.equal(new Set(drawings).size, drawings.length);
    for (const svg of drawings) assert.match(svg, /^<svg[\s\S]*<\/svg>$/);
    assert.equal(fox.svg('нет такой'), fox.svg('hello'));
    assert.match(fox.svg(), /prefers-reduced-motion/);
});

const PLAYER = `<!doctype html><html><head><title>Тайтл</title></head><body class="serial active-player player-is-ready"><div class="serial-series-box"><select><option value="1" selected>1 серия</option><option value="2">2 серия</option></select></div><div class="serial-translations-box"><select><option value="1" selected>A</option><option value="2">B</option></select></div><div class="fp-player"><video class="fp-engine"></video></div></body></html>`;

async function mountShell(seen = false, { clip = false, clipSeen, settings = {} } = {}) {
    const dom = new JSDOM(PLAYER, { url: 'https://kodikplayer.com/serial/1/a/720p', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    w.chrome = { storage: { local: { get: async () => ({}), set: async () => {} } } };
    w.eval(read('modules/player/adapters.js'));
    w.eval(read('modules/player/shell-view.js'));
    w.eval(read('modules/player/shell.js'));
    if (clip) w.AgClip = { open() {} };
    const marks = [];
    let done = 0;
    const shell = w.AgPlayerShell.create({
        getSettings: () => ({ voice_priority_list: [], ...settings }),
        patchSettings: async () => {},
        getTimings: () => ({ op: { start: 0, end: 0 }, ed: { start: 0, end: 0 } }),
        nav() {}, toggleFs() {}, onVoicePicked() {},
        guide: {
            mark: (id) => marks.push(id),
            fox: (pose) => `<svg data-pose="${pose}"></svg>`,
            tipsSeen: async () => seen,
            ...(clipSeen === undefined ? {} : { clipTipSeen: async () => clipSeen, switchTipSeen: async () => true }),
            tipsDone: () => { done++; }
        }
    });
    await flush();
    const sh = w.document.getElementById('ag-shell').shadowRoot;
    return { sh, shell, marks, done: () => done };
}

test('подсказки в плеере: по шагам, с подсветкой, запоминаются', async () => {
    const { sh, shell, marks, done } = await mountShell();
    const box = sh.querySelector('.guide');
    assert.equal(box.hidden, false);
    assert.ok(marks.includes('play'));
    assert.ok(sh.querySelector('.rail').classList.contains('guide-spot'));
    assert.equal(box.querySelector('svg').dataset.pose, 'down');

    box.querySelector('.go').click();
    assert.ok(!sh.querySelector('.rail').classList.contains('guide-spot'));
    assert.ok(sh.querySelector('.jump').classList.contains('guide-spot'));

    box.querySelector('.skip').click();
    assert.equal(box.hidden, true);
    assert.equal(sh.querySelectorAll('.guide-spot').length, 0);
    assert.equal(done(), 1);
    shell.destroy();
});

test('подсказки показываются один раз, задания из плеера отмечаются', async () => {
    const { sh, shell, marks } = await mountShell(true);
    assert.equal(sh.querySelector('.guide').hidden, true);
    sh.querySelector('[data-act="episodes"]').click();
    sh.querySelector('[data-act="skip"]').click();
    assert.ok(marks.includes('panel'));
    shell.destroy();
});

test('бесшовная смена: новичок видит её в подсказках, панель открывается, задание не засчитано заранее', async () => {
    const { sh, shell, marks } = await mountShell();
    const box = sh.querySelector('.guide');
    // Шкала, +89, кнопка серий, список серий
    for (let i = 0; i < 4; i++) box.querySelector('.go').click();
    // Сначала подсвечена сама кнопка, панель ещё закрыта: видно, куда нажимать
    assert.ok(sh.querySelector('[data-act="voices"]').classList.contains('guide-spot'));
    assert.ok(!sh.querySelector('.panel').classList.contains('on'));
    box.querySelector('.go').click();
    assert.match(box.querySelector('p').textContent, /без перерыва/);
    assert.ok(sh.querySelector('.panel').classList.contains('on'));
    assert.ok(!marks.includes('panel'));
    box.querySelector('.go').click();
    assert.ok(!sh.querySelector('.panel').classList.contains('on'));
    shell.destroy();
});

test('об убранных кнопках лиса не рассказывает и их панели не открывает', async () => {
    const { sh, shell } = await mountShell(false, { clip: true, settings: { playerHide: ['skip', 'voices', 'clips'] } });
    const box = sh.querySelector('.guide');
    const texts = [];
    while (!box.hidden && texts.length < 15) {
        texts.push(box.querySelector('p').textContent);
        box.querySelector('.go').click();
    }
    assert.ok(texts.length >= 4);
    assert.ok(!texts.some(t => /89 секунд|озвучек|без перерыва|ножницами/.test(t)), texts.join(' | '));
    shell.destroy();
});

test('о смене плеера лиса рассказывает только в плеере: в заданиях её нет', async () => {
    const { AgGuide } = loadGuide({});
    assert.deepEqual([...AgGuide.TASKS.map(t => t.id)], ['play', 'skip', 'panel', 'dock', 'clip', 'shiki', 'settings']);
    assert.equal(AgGuide.normalize({ switchTipDone: true }).switchTipDone, true);
});

test('значок лисы: своё задание и разовая подсказка, на просьбу об оценке не влияют', async () => {
    const { AgGuide } = loadGuide({});
    assert.equal(AgGuide.normalize({ dockTipDone: true }).dockTipDone, true);
    assert.equal(AgGuide.normalize({}).dockTipDone, false);
    // Прошёл всё обучение до появления значка: просьба об оценке не откладывается из-за нового задания
    const state = AgGuide.normalize({ tourDone: true, firstSeen: 1, tasks: { play: true, skip: true, panel: true, settings: true } });
    assert.equal(AgGuide.ratingDue(state, 2), true);
    assert.equal(AgGuide.progress(state).total, 7);
});

test('плеер выбирается своей кнопкой, а лиса рассказывает о нём перед настройками', async () => {
    const { sh, shell, marks } = await mountShell();
    const button = sh.querySelector('[data-act="players"]');
    assert.equal(button.style.display, 'none');
    shell.setSite({ title: 'Тайтл', episodes: [], voices: [], players: [{ index: 0, title: 'Kodik', selected: true }, { index: 1, title: 'Alloha', selected: false }] });
    assert.notEqual(button.style.display, 'none');

    const box = sh.querySelector('.guide');
    const texts = [];
    while (!box.hidden && texts.length < 10) {
        texts.push(box.querySelector('p').textContent);
        if (/Плеер тормозит/.test(texts[texts.length - 1])) {
            assert.ok(sh.querySelector('.panel').classList.contains('on'));
            assert.equal(sh.querySelector('.player-row.guide-spot .name').textContent, 'Alloha');
        }
        box.querySelector('.go').click();
    }
    const player = texts.findIndex(t => /Плеер тормозит/.test(t));
    const settings = texts.findIndex(t => /настройки просмотра/.test(t));
    assert.ok(player >= 0 && player < settings, 'сначала плеер, потом настройки');
    assert.ok(!marks.includes('panel'));

    sh.querySelector('[data-act="settings"]').click();
    assert.equal(sh.querySelectorAll('.player-row').length, 0, 'в настройках плеера больше нет');
    sh.querySelector('[data-act="players"]').click();
    assert.equal(sh.querySelectorAll('.player-row').length, 2);
    shell.destroy();
});

test('лиса сначала показывает кнопку, потом раскрывает её панель: серии, озвучка, плеер и настройки', async () => {
    const { sh, shell } = await mountShell();
    shell.setSite({ title: 'Тайтл', episodes: [], voices: [], players: [{ index: 0, title: 'Kodik', selected: true }, { index: 1, title: 'Alloha', selected: false }] });
    const box = sh.querySelector('.guide');
    const steps = [];
    while (!box.hidden && steps.length < 15) {
        const spot = sh.querySelector('.guide-spot');
        const panelOn = sh.querySelector('.panel').classList.contains('on');
        const act = spot && spot.dataset.act;
        const head = panelOn ? sh.querySelector('.panel').textContent : '';
        steps.push(act ? `кнопка ${act}${panelOn ? ' + панель' : ''}` : panelOn ? `панель ${/Настройки/.test(head) ? 'settings' : /Плеер/.test(head) ? 'players' : /Серии/.test(head) ? 'episodes' : 'voices'}` : spot.className.replace(' guide-spot', ''));
        box.querySelector('.go').click();
    }
    assert.deepEqual(steps, [
        'rail', 'кнопка skip', 'кнопка episodes', 'панель episodes',
        'кнопка voices', 'панель voices',
        'кнопка players', 'панель players',
        'кнопка settings', 'панель settings'
    ]);
    shell.destroy();
});

test('панель настроек перерисовалась во время подсказки: подсветка остаётся', async () => {
    const { sh, shell } = await mountShell();
    const box = sh.querySelector('.guide');
    for (let i = 0; i < 15 && !/качество, скорость/.test(box.querySelector('p').textContent); i++) box.querySelector('.go').click();
    assert.ok(sh.querySelector('.panel .scroll').classList.contains('guide-spot'));
    // Перерисовка панели, как после прихода списка качества: скорость меняется нажатием
    sh.querySelector('.panel .scroll .chip, .panel .scroll button').click();
    assert.ok(sh.querySelector('.panel .scroll').classList.contains('guide-spot'));
    shell.destroy();
});

test('экскурсия по окну расширения показывает только то, что в окне есть', () => {
    const tour = read('popup/guide-tour.js');
    const html = read('popup/popup.html');
    const doc = new JSDOM(html).window.document;
    const targets = [...tour.matchAll(/target: '([^']+)'/g)].map(m => m[1]);
    assert.ok(targets.length > 3);
    for (const sel of targets) assert.ok(doc.querySelector(sel), `${sel} есть в popup.html`);
    // Каждая нижняя кнопка, названная в тексте, есть в окне. Кнопки — значки, название у них в aria-label
    const tabs = [...doc.querySelectorAll('.bottom-tab')].map(b => b.dataset.tip);
    for (const b of doc.querySelectorAll('.bottom-tab')) assert.ok(b.getAttribute('aria-label') && b.dataset.tip, `у значка ${b.id} есть название и подсказка`);
    const named = [...tour.matchAll(/«([^»]+)»/g)].map(m => m[1]).filter(n => ['Музыка', 'Плеер', 'Топ'].includes(n));
    for (const name of named) assert.ok(tabs.includes(name), `кнопка «${name}» есть в окне`);
});

// Окно расширения без загрузки списков: только разметка, меню разделов и экскурсия
async function openTour(state) {
    const w = new JSDOM(read('popup/popup.html').replace(/<script[^>]*><\/script>/g, ''), { url: 'https://ext.test/popup/popup.html', runScripts: 'outside-only', pretendToBeVisual: true }).window;
    const store = { ag_guide: state };
    w.chrome = { tabs: { create() {} }, storage: { onChanged: { addListener() {} }, local: {
        get: async (keys) => Object.fromEntries(keys.map(k => [k, store[k]])),
        set: async (obj) => { Object.assign(store, obj); }
    } } };
    for (const p of ['offsetWidth', 'offsetHeight']) Object.defineProperty(w.HTMLElement.prototype, p, { get() { return this.closest('[hidden]') ? 0 : 50; }, configurable: true });
    const scrolled = [];
    w.Element.prototype.scrollIntoView = function () { scrolled.push(this.id); };
    const tabs = [...w.document.querySelectorAll('.vnav button')];
    for (const tab of tabs) tab.onclick = () => tabs.forEach((t) => {
        t.setAttribute('aria-pressed', String(t === tab));
        w.document.getElementById('page' + t.dataset.page).hidden = t !== tab;
    });
    for (const f of ['modules/shared/ui-kit.js', 'modules/shared/guide.js', 'modules/shared/guide-fox.js', 'popup/guide-tour.js']) w.eval(read(f));
    await new Promise(r => setTimeout(r, 650));
    const $ = (id) => w.document.getElementById(id);
    const walk = async () => {
        const steps = [];
        while (!$('tour').hidden && steps.length < 20) {
            steps.push([$('tourTitle').textContent, tabs.find(t => t.getAttribute('aria-pressed') === 'true').dataset.page, $('tourNext').textContent, $('tourText').textContent]);
            $('tourNext').click();
            await flush();
        }
        return steps;
    };
    return { w, $, store, scrolled, walk };
}

test('экскурсия сама открывает разделы, а в конце показывает задания', async () => {
    const { w, $, store, scrolled, walk } = await openTour(undefined);
    const steps = await walk();
    const pageOf = (title) => steps.find(s => s[0] === title)[1];
    assert.equal(pageOf('Обзор'), '1');
    assert.equal(pageOf('Библиотека'), '2');
    assert.equal(pageOf('Сайты'), '0');
    assert.equal(steps.at(-1)[2], 'Показать задания');
    assert.ok(!steps.some(s => /обновился/.test(s[0])));
    assert.equal($('questCard').hidden, false);
    assert.equal($('questToggle').getAttribute('aria-expanded'), 'true');
    assert.equal(scrolled.at(-1), 'questCard', 'задания не остаются выше видимой части окна');
    assert.equal(store.ag_guide.tour, 18);
    assert.equal(pageOf('Дневник просмотра'), '0');
    // Что расписание перестало терять тайтлы, новичку рассказывать незачем
    assert.ok(!steps.some(s => s[0] === 'Расписание'));
    w.close();
});

test('прошедшим прежнюю экскурсию лиса показывает только новое и один раз', async () => {
    const old = await openTour({ tourDone: true, questHidden: true, tasks: { play: true } });
    const steps = await old.walk();
    assert.equal(steps[0][0], 'Anime+ обновился');
    assert.ok(!steps.some(s => ['Сайты', 'Готово!'].includes(s[0])));
    assert.equal(steps.at(-1)[2], 'Понятно');
    assert.equal(old.$('questCard').hidden, true, 'скрытые задания не возвращаются');
    assert.equal(old.store.ag_guide.tasks.play, true);
    old.w.close();
    const again = await openTour(old.store.ag_guide);
    assert.equal(again.$('tour').hidden, true);
    again.w.close();
});

test('прошедшим экскурсию 17.0.0 лиса показывает только появившееся после неё', async () => {
    const old = await openTour({ tourDone: true, tour: 17 });
    const steps = await old.walk();
    assert.deepEqual(steps.map(s => s[0]), ['Anime+ обновился', 'Дневник просмотра', 'Расписание', 'Мои клипы', 'Всё под ваш вкус', 'Вот и всё новое']);
    const text = (title) => steps.find(s => s[0] === title)[3];
    assert.match(text('Расписание'), /до начала нового сезона/);
    assert.match(text('Мои клипы'), /кадр.*ссылк/i);
    assert.match(text('Всё под ваш вкус'), /окошком.*копи/i);
    assert.match(text('Вот и всё новое'), /таймер сна/);
    assert.equal(old.store.ag_guide.tour, 18);
    old.w.close();
});

test('подсказку о кнопке «Клипы» видят и те, кому лиса показывала прежнюю «Создать клип»', () => {
    const { AgGuide } = loadGuide({});
    const state = AgGuide.normalize({ tipsDone: true, clipTipDone: true });
    assert.equal(state.clipsTipDone, false);
    assert.equal(AgGuide.normalize({ clipsTipDone: true }).clipsTipDone, true);
    const player = read('content-player.js');
    assert.match(player, /clipTipSeen: async \(\) => \(await globalThis\.AgGuide\.read\(\)\)\.clipsTipDone/);
    assert.match(player, /tipsDone: \(\) => globalThis\.AgGuide\.patch\(\{[^}]*clipsTipDone: true/);
});

test('о клипах лиса рассказывает новичку в конце, а прежним зрителям отдельно', async () => {
    const fresh = await mountShell(false, { clip: true });
    const texts = [];
    const box = fresh.sh.querySelector('.guide');
    while (!box.hidden && texts.length < 15) {
        texts.push(box.querySelector('p').textContent);
        if (/«Клип»/.test(texts.at(-1))) assert.ok(fresh.sh.querySelector('.makers').classList.contains('guide-spot'));
        box.querySelector('.go').click();
    }
    assert.match(texts.at(-1), /«Клип».*«Кадр»/);
    fresh.shell.destroy();

    const old = await mountShell(true, { clip: true, clipSeen: false });
    await new Promise(r => setTimeout(r, 4100));
    assert.equal(old.sh.querySelector('.guide').hidden, false);
    // Одна подсказка про кнопку: без шестерёнки и без счётчика «1 из 1»
    assert.match(old.sh.querySelector('.guide p').textContent, /«Клип».*«Кадр»/);
    assert.equal(old.sh.querySelector('.guide .row span').textContent, '');
    old.shell.destroy();
    const seen = await mountShell(true, { clip: true, clipSeen: true });
    await new Promise(r => setTimeout(r, 4100));
    assert.equal(seen.sh.querySelector('.guide').hidden, true);
    seen.shell.destroy();
});
