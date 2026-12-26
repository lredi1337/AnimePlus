// Оболочка плеера Kodik: группы серий, порядок озвучек, режим показа и подключение к разметке плеера
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { read } = require('./helpers');
require('../modules/player/shell-view.js');
const { formatTime, episodeGroups, sortVoices, playerMode } = require('../modules/player/shell.js');

const eps = (n) => Array.from({ length: n }, (_, i) => ({ label: String(i + 1) }));

test('время: минуты и часы', () => {
    assert.equal(formatTime(0), '0:00');
    assert.equal(formatTime(264.9), '4:24');
    assert.equal(formatTime(3725), '1:02:05');
});

test('до ста серий групп нет, дальше по сотням', () => {
    assert.deepEqual(episodeGroups(eps(100)), []);
    const g = episodeGroups(eps(366));
    assert.deepEqual(g.map(x => x.label), ['1–100', '101–200', '201–300', '301–366']);
    assert.deepEqual([g[3].from, g[3].to], [300, 366]);
});

test('сначала озвучки из приоритетов в их порядке, затем остальные как у Kodik', () => {
    const list = [{ title: 'AniDUB' }, { title: 'JAM' }, { title: 'Dream Cast' }, { title: 'AniLibria.TV' }];
    assert.deepEqual(sortVoices(list, ['Anilibria', 'Dream Cast']).map(v => v.title), ['AniLibria.TV', 'Dream Cast', 'AniDUB', 'JAM']);
    assert.deepEqual(sortVoices(list, []).map(v => v.title), ['AniDUB', 'JAM', 'Dream Cast', 'AniLibria.TV']);
});

test('режимы: реклама важнее всего, при загрузке и автозапуске индикатор вместо старого плеера', () => {
    assert.equal(playerMode({ active: false, ready: false, adPlaying: false, hasVideo: false }), 'start');
    assert.equal(playerMode({ active: false, ready: false, adPlaying: false, hasVideo: false, autoStarting: true }), 'loading');
    assert.equal(playerMode({ active: true, ready: false, adPlaying: false, hasVideo: false }), 'loading');
    assert.equal(playerMode({ active: true, ready: true, adPlaying: false, hasVideo: true }), 'play');
    assert.equal(playerMode({ active: true, ready: true, adPlaying: true, hasVideo: true }), 'ad');
    assert.equal(playerMode({ active: false, ready: false, adPlaying: true, hasVideo: false }), 'ad');
});

// Разметка снята с живого kodikplayer.com
const PLAYER = `<!doctype html><html><head><title>Чёрный клевер [ТВ-2]</title></head><body class="serial active-player player-is-ready">
<div class="serial-panel"><div class="serial-seasons-box"><select>
<option value="1" data-title="1 сезон">1 сезон</option><option value="2" data-title="2 сезон" selected>2 сезон</option></select></div>
<div class="serial-series-box"><select><option value="1" data-title="1 серия">1 серия</option><option value="2" data-title="2 серия" selected>2 серия</option><option value="3" data-title="3 серия">3 серия</option></select></div>
<div class="serial-translations-box"><select>
<option value="609" data-title="AniDUB" data-translation-type="voice" data-episode-count="5">AniDUB (5 эп.)</option>
<option value="643" data-title="JAM" data-translation-type="voice" data-episode-count="4" selected>JAM (4 эп.)</option>
<option value="1291" data-title="Crunchyroll.Subtitles" data-translation-type="subtitles" data-episode-count="5">Crunchyroll.Subtitles (5 эп.)</option></select></div></div>
<div class="fp-player"><video class="fp-engine"></video><div class="fp-ui"></div></div></body></html>`;

function mount(extra = {}) {
    const dom = new JSDOM(PLAYER, { url: 'https://kodikplayer.com/serial/1/a/720p', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    w.chrome = { storage: { local: { get: async () => ({}), set: async () => {} } } };
    if(extra.popup)w.chrome.runtime={getURL:p=>'chrome-extension://test/'+p,onMessage:{
        addListener:fn=>{w.popupListener=fn;},removeListener:()=>{w.popupListener=null;}
    }};
    if(extra.clipRanges)w.chrome.storage.onChanged={
        addListener:fn=>{w.clipUpdate=fn;},removeListener:()=>{w.clipUpdate=null;}
    };
    w.eval(read('modules/player/adapters.js'));
    w.eval(read('modules/player/shell-view.js'));
    w.eval(read('modules/player/shell.js'));
    if (extra.testClock) w.setInterval = (fn,ms)=>{ if (ms === 400) w.syncPlayback = fn; return 1; };
    const calls = [];
    const shell = w.AgPlayerShell.create({
        stalled: time=>calls.push(['stalled',time]),
        getSettings: () => ({ voice_priority_list: ['AniDUB'], ...extra }),
        clipContext: extra.clipContext,clipRanges:extra.clipRanges,snapshot: extra.snapshot,openMoments: extra.openMoments,
        patchSettings: async () => {},
        getTimings: () => ({ op: { start: 60, end: 150 }, ed: { start: 0, end: 0 } }),
        nav: (dir) => calls.push(['nav', dir]),
        toggleFs: () => calls.push(['fs']),
        onVoicePicked: (voice) => calls.push(['voice', voice])
    });
    const sh = w.document.getElementById('ag-shell').shadowRoot;
    return { w, shell, sh, calls };
}

// Геометрия, которой нет в jsdom: кадр 900×500, нижняя панель с отметки 440, кнопка с центром в 700
function laidOut(w, sh) {
    const rect = (left, top, width, height) => () => ({ left, top, width, height, right: left + width, bottom: top + height });
    const root = sh.querySelector('.root');
    Object.defineProperty(root, 'offsetWidth', { value: 900, configurable: true });
    root.getBoundingClientRect = rect(0, 0, 900, 500);
    sh.querySelector('.bottom').getBoundingClientRect = rect(24, 440, 852, 48);
    sh.querySelector('[data-act="voices"]').getBoundingClientRect = rect(689, 456, 22, 30);
    sh.querySelector('[data-act="settings"]').getBoundingClientRect = rect(839, 456, 22, 30);
    return root;
}

test('Окна плеера: окошко открывается над своей кнопкой и не сдвигает управление', t => {
    const extra = { playerWindows: 'popup', testClock: true };
    const { w, sh, shell } = mount(extra);
    t.after(() => { shell.destroy(); w.close(); });
    const root = laidOut(w, sh);
    const panel = sh.querySelector('.panel');
    const press = sel => sh.querySelector(sel).click();

    press('[data-act="voices"]');
    assert.equal(root.dataset.windows, 'popup');
    assert.ok(panel.classList.contains('on'));
    assert.ok(!root.classList.contains('with-panel'), 'кадр и кнопки остаются во всю ширину');
    assert.deepEqual([panel.style.width, panel.style.right, panel.style.bottom, panel.style.maxHeight], ['300px', '50px', '68px', '424px']);

    // У кнопки с краю окошко не выходит за кадр
    press('[data-act="settings"]');
    assert.equal(panel.style.right, '8px');

    press('[data-act="settings"]');
    assert.ok(!panel.classList.contains('on'));
    assert.equal(panel.style.right, '');

    // В низком плеере каждый пиксель на счету: окошко опускается до ряда кнопок и накрывает шкалу времени
    const rect = (top, height) => () => ({ left: 0, top, width: 526, height, right: 526, bottom: top + height });
    Object.defineProperty(root, 'offsetWidth', { value: 526, configurable: true });
    root.getBoundingClientRect = rect(0, 296);
    sh.querySelector('.bottom').getBoundingClientRect = rect(196, 86);
    sh.querySelector('.bar').getBoundingClientRect = rect(238, 44);
    press('[data-act="settings"]');
    assert.deepEqual([panel.style.bottom, panel.style.maxHeight], ['66px', '222px']);
    press('[data-act="settings"]');

    // Пока рядом подсказка лисы, широкое окно в таком плеере ужимается и уходит к краю: обоим нужно место
    const guide = sh.querySelector('.guide');
    guide.hidden = false;
    press('[data-act="settings"]');
    assert.deepEqual([panel.style.width, panel.style.right, guide.style.maxWidth], ['266px', '8px', '228px']);
    assert.ok(guide.classList.contains('slim'));
});

test('Окна плеера: по умолчанию панель сбоку, выбор меняется и при открытом окне', t => {
    const extra = { testClock: true };
    const { w, sh, shell } = mount(extra);
    t.after(() => { shell.destroy(); w.close(); });
    const root = laidOut(w, sh);
    const panel = sh.querySelector('.panel');
    sh.querySelector('[data-act="voices"]').click();
    assert.equal(root.dataset.windows, 'side');
    assert.ok(root.classList.contains('with-panel'));
    assert.equal(panel.style.width, '');

    extra.playerWindows = 'popup';
    // mount копирует настройки в новый объект, но читает extra заново при каждой сверке
    w.syncPlayback();
    assert.ok(!root.classList.contains('with-panel'));
    assert.equal(panel.style.width, '300px');

    extra.playerWindows = 'side';
    w.syncPlayback();
    assert.ok(root.classList.contains('with-panel'));
    assert.equal(panel.style.width, '');
});

test('Буферизация: пропускает паузу, перемотка в незагруженное место тоже считается зависанием',t=>{
    const {w,shell,calls} = mount({autoRecover:true,testClock:true});
    t.after(()=>{shell.destroy();w.close();});
    const v = w.document.querySelector('video');
    let now = 0;
    w.performance.now = ()=>now;
    Object.defineProperties(v,{
        paused:{value:true,writable:true},readyState:{value:2,writable:true},
        duration:{value:1400},seeking:{value:false,writable:true}
    });
    v.currentTime = 101;
    function advance(seconds) {
        for (let i=0;i<seconds;i++) { now += 1000; w.syncPlayback(); }
    }
    advance(30);
    v.paused=false;
    // Зритель водит по шкале: место меняется, отсчёт начинается заново
    v.seeking=true;
    for (let i=0;i<30;i++) { v.currentTime += 1; advance(1); }
    v.currentTime = 102;
    advance(20);
    assert.equal(calls.length,0);
    // Перемотка в незагруженное место не закончилась: поток встал
    advance(35);
    assert.deepEqual(calls,[['stalled',102]]);
});

// CVH и Alloha через несколько секунд зависания сами сбрасывают видео и встают на паузу, Kodik сбрасывает при ошибке сервера
function playing(t) {
    const m = mount({autoRecover:true,testClock:true});
    t.after(()=>{m.shell.destroy();m.w.close();});
    const v = m.w.document.querySelector('video');
    let now = 0;
    m.w.performance.now = ()=>now;
    for (const [k,value] of Object.entries({paused:false,readyState:4,duration:1400,currentSrc:'blob:1'})) Object.defineProperty(v,k,{value,writable:true});
    const advance = (seconds,rate=0)=>{ for (let i=0;i<seconds;i++) { now += 1000; if (rate) v.currentTime += rate; m.w.syncPlayback(); } };
    v.currentTime = 500;
    advance(5,1);
    return {...m,v,advance};
}

test('Зависание: плеер сам сбросил видео — замена всё равно нужна, место прежнее',t=>{
    const {v,calls,advance} = playing(t);
    Object.assign(v,{readyState:1});
    advance(5);
    Object.assign(v,{readyState:0,duration:NaN,paused:true,currentSrc:''});
    v.currentTime = 0;
    advance(60);
    assert.deepEqual(calls,[['stalled',505]]);
});

test('Зависание: пауза зрителя, другая серия и конец серии заменой не считаются',t=>{
    // Пауза, когда видео загружено
    let p = playing(t);
    p.v.paused = true;
    p.advance(60);
    assert.deepEqual(p.calls,[]);
    // Пауза зрителя, пока видео грузится
    p = playing(t);
    p.v.readyState = 1;
    p.advance(3);
    p.w.document.dispatchEvent(new p.w.Event('pointerdown'));
    p.v.paused = true;
    p.advance(60);
    assert.deepEqual(p.calls,[]);
    // Зритель открыл другую серию, она долго грузится
    p = playing(t);
    const select = p.w.document.querySelector('.serial-series-box select');
    select.selectedIndex = 2;
    Object.assign(p.v,{readyState:0,duration:NaN,paused:true,currentSrc:''});
    p.advance(60);
    assert.deepEqual(p.calls,[]);
    // Серия кончилась
    p = playing(t);
    p.v.currentTime = 1395;
    p.advance(2,1);
    Object.assign(p.v,{readyState:1,paused:true});
    p.advance(60);
    assert.deepEqual(p.calls,[]);
});

test('Зависание: забытая открытой панель замене не мешает',t=>{
    const {v,sh,calls,advance} = playing(t);
    sh.querySelector('[data-act="episodes"]').click();
    v.readyState = 1;
    advance(60);
    assert.equal(calls.length,1);
});

test('оболочка подключается, скрывает родной интерфейс и показывает название, сезон, серию и озвучку', () => {
    const { w, sh, shell } = mount();
    assert.ok(w.document.body.classList.contains('ag-shell-on'));
    assert.equal(sh.querySelector('.title').textContent, 'Чёрный клевер [ТВ-2]');
    assert.equal(sh.querySelector('.sub').textContent, 'Сезон 2 · Серия 2 · JAM');
    assert.equal(sh.querySelector('.player-name').textContent, 'Плеер Kodik');
    shell.destroy();
});

test('панель серий: переключатель сезонов и выбор серии через родной список Kodik', () => {
    const { w, sh, shell } = mount();
    sh.querySelector('[data-act="episodes"]').click();
    assert.deepEqual([...sh.querySelectorAll('.panel .chip')].map(c => c.textContent), ['Сезон 1', 'Сезон 2']);
    const buttons = [...sh.querySelectorAll('.panel .ep')];
    assert.deepEqual(buttons.map(b => b.textContent), ['1', '2', '3']);
    assert.ok(buttons[1].classList.contains('now'));
    let changed = 0;
    const select = w.document.querySelector('.serial-series-box select');
    select.addEventListener('change', () => changed++);
    buttons[2].click();
    assert.equal(select.value, '3');
    assert.equal(changed, 1);
    shell.destroy();
});

// Parlorate меняет серию в своём списке молча, без сообщения оболочке: открытая панель должна догнать заголовок
test('открытая панель серий отмечает новую серию, когда плеер сменил её сам', async () => {
    const { w, sh, shell } = mount();
    sh.querySelector('[data-act="episodes"]').click();
    const select = w.document.querySelector('.serial-series-box select');
    select.value = '1';
    for (let i = 0; i < 40 && !sh.querySelector('.sub').textContent.includes('Серия 1'); i++) await new Promise(r => setTimeout(r, 50));
    assert.match(sh.querySelector('.sub').textContent, /Серия 1/);
    assert.deepEqual([...sh.querySelectorAll('.panel .ep.now')].map(b => b.textContent), ['1']);
    shell.destroy();
});

test('панель озвучки: приоритет первым, субтитры отдельно, выбор запоминается как выбор пользователя', () => {
    const { w, sh, shell, calls } = mount();
    sh.querySelector('[data-act="voices"]').click();
    assert.deepEqual([...sh.querySelectorAll('.panel .chip')].map(c => c.textContent), ['Озвучка 2', 'Субтитры 1']);
    const rows = [...sh.querySelectorAll('.panel .row')];
    assert.deepEqual(rows.map(r => r.querySelector('.name').textContent), ['AniDUB', 'JAM']);
    assert.ok(rows[1].classList.contains('on'));
    rows[0].click();
    assert.deepEqual(calls, [['voice', 'AniDUB']]);
    assert.equal(w.document.querySelector('.serial-translations-box select').value, '609');
    shell.destroy();
});

test('во время рекламы оболочка уходит с экрана, родной интерфейс остаётся скрытым', () => {
    const { w, sh, shell } = mount();
    const ad = w.document.createElement('div');
    ad.className = 'creative-player';
    ad.getBoundingClientRect = () => ({ width: 800, height: 450 });
    w.document.body.appendChild(ad);
    const display = () => w.document.getElementById('ag-shell').style.display;
    // Таймеры настоящие: на занятой машине ждём нужное состояние, а не фиксированное время
    const until = async (want) => {
        for (let i = 0; i < 80 && display() !== want; i++) await new Promise(r => setTimeout(r, 50));
        assert.equal(display(), want);
    };
    return new Promise((resolve) => setTimeout(resolve, 500)).then(async () => {
        // Короткая вспышка пустого блока это ещё не реклама: оболочка остаётся
        assert.equal(display(), '');
        await until('none');
        assert.ok(w.document.body.classList.contains('ag-shell-on'));
        ad.remove();
        await until('');
        assert.ok(sh.querySelector('.title'));
        shell.destroy();
    });
});

test('окно «Вам есть 18 лет?»: оболочка уходит и возвращается после ответа зрителя', async () => {
    const { w, shell } = mount();
    const display = () => w.document.getElementById('ag-shell').style.display;
    const gate = w.document.createElement('div');
    gate.className = 'preview-confirmation';
    gate.innerHTML = '<div class="pc-confirm">Да</div>';
    gate.firstChild.getBoundingClientRect = () => ({ width: 80, height: 40 });
    w.document.body.appendChild(gate);
    const until = async (want) => {
        for (let i = 0; i < 80 && display() !== want; i++) await new Promise(r => setTimeout(r, 25));
        assert.equal(display(), want);
    };
    await until('none');
    let clicks = 0;
    gate.firstChild.addEventListener('click', () => { clicks++; });
    await new Promise(r => setTimeout(r, 300));
    assert.equal(clicks, 0, 'за зрителя расширение не отвечает');
    gate.remove();
    await until('');
    shell.destroy();
});

test('окно 18+ на следующей серии: уже данный в этой вкладке ответ закрывает его само', async () => {
    const { w, shell } = mount();
    w.sessionStorage.setItem('minAgeConfirmed', 'true');
    const gate = w.document.createElement('div');
    gate.className = 'preview-confirmation';
    gate.innerHTML = '<div class="pc-confirm">Да</div>';
    gate.firstChild.getBoundingClientRect = () => ({ width: 80, height: 40 });
    gate.firstChild.addEventListener('click', () => gate.remove());
    w.document.body.appendChild(gate);
    for (let i = 0; i < 80 && gate.isConnected; i++) await new Promise(r => setTimeout(r, 25));
    assert.equal(gate.isConnected, false);
    assert.equal(w.document.getElementById('ag-shell').style.display, '');
    shell.destroy();
});

test('плеер на одну серию: панели берут списки со страницы сайта и нажимают его кнопки', () => {
    const { w, sh, shell } = mount();
    w.document.querySelector('.serial-panel').remove();
    const picked = [];
    shell.setSite({
        title: 'Фрирен',
        episodes: [{ index: 0, label: '1', title: '1', selected: true }, { index: 1, label: '2', title: '2', seen: true }],
        voices: [{ index: 0, title: 'Dream Cast', selected: true, type: 'voice' }, { index: 1, title: 'AniDUB', type: 'voice' }],
        players: [{ index: 3, title: 'Kodik', selected: true }, { index: 4, title: 'CVH' }]
    });
    assert.equal(sh.querySelector('.title').textContent, 'Фрирен');
    assert.equal(sh.querySelector('.sub').textContent, 'Серия 1 · Dream Cast');
    sh.querySelector('[data-act="episodes"]').click();
    assert.deepEqual([...sh.querySelectorAll('.panel .ep')].map(e => e.textContent), ['1', '2']);
    assert.ok(sh.querySelectorAll('.panel .ep')[1].classList.contains('seen'));
    shell.destroy();
    void picked;
});

test('Клипы остаются поверх прогресса, подсказка учитывает опенинг и смену серии',async t=>{
    let episode='2',pending;
    const {w,sh,shell}=mount({testClock:true,clipContext:()=>({episode}),
        clipRanges:async c=>c.episode==='2'?[{start:90,end:120},{start:300,end:330}]:
            c.episode==='3'?new Promise(resolve=>{pending=resolve;}):[]});
    t.after(()=>{shell.destroy();w.close();});
    const v=w.document.querySelector('video');
    Object.defineProperties(v,{duration:{value:1000},readyState:{value:2}});
    v.currentTime=500;
    const tick=async()=>{w.syncPlayback();await new Promise(r=>setImmediate(r));};
    await tick();
    await tick();
    assert.equal(sh.querySelectorAll('.clip-zone').length,2);
    assert.equal(sh.querySelector('.clip-zone').style.left,'9%');
    assert.ok(sh.querySelector('.done + .clip-zones'));
    const rail=sh.querySelector('.track');
    rail.getBoundingClientRect=()=>({left:0,width:1000});
    const hover=x=>{
        rail.dispatchEvent(new w.MouseEvent('pointermove',{clientX:x}));
        return sh.querySelector('.tip .name').textContent;
    };
    assert.equal(hover(301),'Клип');
    assert.match(sh.querySelector('.tip .time').textContent,/5:01/);
    assert.equal(hover(110),'Клип · Опенинг');
    assert.equal(hover(130),'Опенинг');
    assert.equal(hover(360),'');
    episode='3';await tick();
    assert.equal(sh.querySelectorAll('.clip-zone').length,0);
    episode='4';await tick();
    pending([{start:90,end:120}]);await tick();
    assert.equal(hover(110),'Опенинг');
    assert.equal(v.currentTime,500);
});

test('Скриншот отмечен на полосе точкой и подписан при наведении',async t=>{
    const {w,sh,shell}=mount({testClock:true,clipContext:()=>({episode:'1'}),
        clipRanges:async()=>[{start:200,end:200,kind:'shot'}]});
    t.after(()=>{shell.destroy();w.close();});
    const v=w.document.querySelector('video');
    Object.defineProperties(v,{duration:{value:1000},readyState:{value:2}});
    const tick=async()=>{w.syncPlayback();await new Promise(r=>setImmediate(r));};
    await tick();await tick();
    const mark=sh.querySelector('.clip-zone.shot');
    assert.equal(mark.style.left,'20%');
    assert.equal(mark.style.width,'');
    const rail=sh.querySelector('.track');
    rail.getBoundingClientRect=()=>({left:0,width:1000});
    rail.dispatchEvent(new w.MouseEvent('pointermove',{clientX:201}));
    assert.equal(sh.querySelector('.tip .name').textContent,'Скриншот');
    // Точка стоит серединой на своём времени: подсказка есть и чуть левее неё
    const hover=x=>{rail.dispatchEvent(new w.MouseEvent('pointermove',{clientX:x}));return sh.querySelector('.tip .name').textContent;};
    assert.equal(hover(197),'Скриншот');
    assert.equal(hover(188),'');
    assert.equal(hover(212),'');
});

test('Настройки — меню: значения видны сразу, список открывается отдельным экраном и возвращает назад',t=>{
    const {w,sh,shell}=mount({testClock:true,sleep:{left:()=>0,set:()=>{}}});
    t.after(()=>{shell.destroy();w.close();});
    w.syncPlayback();
    const gear=sh.querySelector('[data-act="settings"]');
    const title=()=>sh.querySelector('.panel h3').firstChild.textContent;
    const row=screen=>sh.querySelector(`.panel [data-screen="${screen}"]`);
    const value=screen=>row(screen).querySelector('.meta').textContent;
    const esc=()=>w.document.body.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,composed:true}));
    gear.click();
    assert.equal(value('speed'),'1x');
    assert.equal(value('auto'),'Всё включено');
    assert.equal(sh.querySelector('.panel [role="switch"]'),null,'переключатели лежат на своём экране');

    row('speed').click();
    assert.equal(title(),'Скорость');
    [...sh.querySelectorAll('.panel .row')].find(b=>b.textContent==='2x').click();
    assert.equal(w.document.querySelector('video').playbackRate,2);
    assert.equal(title(),'Настройки','после выбора меню возвращается само');
    assert.equal(value('speed'),'2x');

    row('auto').click();
    assert.equal(sh.querySelectorAll('.panel [role="switch"]').length,6);
    sh.querySelector('.panel .back').click();
    assert.equal(title(),'Настройки');

    row('auto').click();
    esc();
    assert.equal(title(),'Настройки','Esc возвращает на шаг назад');
    esc();
    assert.ok(!sh.querySelector('.panel').classList.contains('on'));

    gear.click();
    row('speed').click();
    gear.click();
    gear.click();
    assert.equal(title(),'Настройки','панель открывается с главного экрана');
});

test('Клипы открываются своей кнопкой: кадр и клип рядом, в настройках их нет',async t=>{
    const taken=[];
    let library=0;
    const {w,sh,shell}=mount({testClock:true,keys:{shot:'c'},snapshot:{take:v=>taken.push(v.tagName)},openMoments:()=>library++});
    t.after(()=>{shell.destroy();w.close();});
    w.AgClip={open(){}};
    w.syncPlayback();
    const button=sh.querySelector('[data-act="clips"]');
    // Бета — весь раздел: метка на кнопке и в заголовке окна, на самих «Кадр» и «Клип» её не повторяем
    assert.equal(button.querySelector('.label').textContent,'Клипы');
    assert.equal(button.querySelector('.beta').textContent,'бета');
    sh.querySelector('[data-act="settings"]').click();
    assert.equal(sh.querySelector('.makers'),null);
    button.click();
    assert.equal(button.getAttribute('aria-expanded'),'true');
    const box=sh.querySelector('.makers');
    assert.deepEqual([...box.querySelectorAll('button b')].map(b=>b.textContent),['Кадр','Клип']);
    assert.equal(sh.querySelector('.panel h3 .beta').textContent,'бета');
    assert.equal(box.querySelector('.beta'),null);
    assert.match(box.querySelector('.shot-make small').textContent,/клавиша C/);
    box.querySelector('.shot-make').click();
    assert.deepEqual(taken,['VIDEO']);
    sh.querySelector('.clips-library').click();
    assert.equal(library,1);
    button.click();
    assert.equal(sh.querySelector('.makers'),null);
});

test('Создание клипа обновляет шкалу без повторной загрузки серии',async t=>{
    let list=[],calls=0;
    const {w,sh,shell}=mount({testClock:true,clipContext:()=>({episode:'1'}),
        clipRanges:async()=>{calls++;return list;}});
    t.after(()=>{shell.destroy();w.close();});
    w.AgClip={open(){}};
    const v=w.document.querySelector('video');
    Object.defineProperties(v,{duration:{value:1400},readyState:{value:2}});
    const tick=async()=>{w.syncPlayback();await new Promise(r=>setImmediate(r));};
    await tick();
    sh.querySelector('[data-act="clips"]').click();
    assert.ok(sh.querySelector('.clip-make'));
    assert.ok(!sh.textContent.includes('Сохранить метку'));
    await tick();
    assert.equal(calls,1);
    list=[{start:200,end:215}];
    w.clipUpdate({ag_clips_revision:{}},'local');
    await tick();
    assert.equal(sh.querySelectorAll('.clip-zone').length,1);
    assert.equal(calls,2);
    shell.destroy();
    assert.equal(w.clipUpdate,null);
});

test('ручной пропуск: перемотка на 89 секунд', () => {
    const { w, sh, shell } = mount();
    const v = w.document.querySelector('video.fp-engine');
    let t = 100;
    Object.defineProperty(v, 'currentTime', { get: () => t, set: (x) => { t = x; }, configurable: true });
    Object.defineProperty(v, 'duration', { get: () => 1400, configurable: true });
    sh.querySelector('[data-act="skip"]').click();
    assert.equal(t, 189);
    t = 1390;
    sh.querySelector('[data-act="skip"]').click();
    assert.equal(t, 1400);
    shell.destroy();
    // Старая настройка скрытия кнопки больше не действует: кнопка есть всегда
    const stale = mount({ showSkipBtn: false, showPiP: false });
    assert.notEqual(stale.sh.querySelector('.jump').style.display, 'none');
    assert.notEqual(stale.sh.querySelector('.pip').style.display, 'none');
    stale.shell.destroy();
});

test('пробел: одно нажатие — одна пауза, Kodik не запускает видео при отпускании', () => {
    const { w, shell } = mount();
    const v = w.document.querySelector('video.fp-engine');
    let paused = false;
    let pauses = 0;
    let plays = 0;
    Object.defineProperty(v, 'paused', { get: () => paused, configurable: true });
    v.pause = () => { paused = true; pauses++; };
    v.play = () => { paused = false; plays++; return Promise.resolve(); };
    // Так устроен родной плеер: переключает паузу при отпускании клавиши
    let nativeToggles = 0;
    w.document.addEventListener('keyup', (e) => { if (e.code === 'Space') nativeToggles++; });

    const key = (type, repeat = false) => w.document.body.dispatchEvent(new w.KeyboardEvent(type, { code: 'Space', key: ' ', bubbles: true, cancelable: true, repeat }));
    key('keydown');
    key('keydown', true);
    key('keydown', true);
    key('keyup');
    assert.deepEqual({ pauses, plays, nativeToggles }, { pauses: 1, plays: 0, nativeToggles: 0 });

    key('keydown');
    key('keyup');
    assert.deepEqual({ pauses, plays, nativeToggles }, { pauses: 1, plays: 1, nativeToggles: 0 });

    // Пробел мимо оболочки (например, в поле ввода) отпускается как обычно
    key('keyup');
    assert.equal(nativeToggles, 1);
    shell.destroy();
});

test('снятие оболочки возвращает родной интерфейс', () => {
    const { w, shell } = mount();
    shell.destroy();
    assert.ok(!w.document.body.classList.contains('ag-shell-on'));
    assert.equal(w.document.getElementById('ag-shell'), null);
    assert.equal(w.document.getElementById('ag-shell-native'), null);
});

test('длинный сериал: сотни переключаются в одной строке с поиском, все сотни открываются сеткой', () => {
    const options = Array.from({ length: 250 }, (_, i) => `<option value="${i + 1}"${i === 119 ? ' selected' : ''}>${i + 1} серия</option>`).join('');
    const dom = new JSDOM(PLAYER.replace(/<div class="serial-series-box"><select>[\s\S]*?<\/select>/,`<div class="serial-series-box"><select>${options}</select>`), { url: 'https://kodikplayer.com/serial/1/a/720p', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    w.chrome = { storage: { local: { get: async () => ({}), set: async () => {} } } };
    for (const f of ['modules/player/adapters.js', 'modules/player/shell-view.js', 'modules/player/shell.js']) w.eval(read(f));
    const shell = w.AgPlayerShell.create({ getSettings: () => ({}), patchSettings: async () => {}, getTimings: () => ({ op: { start: 0, end: 0 }, ed: { start: 0, end: 0 } }), nav() {}, toggleFs() {}, onVoicePicked() {} });
    const sh = w.document.getElementById('ag-shell').shadowRoot;
    const q = (sel) => sh.querySelector(sel);
    const eps = () => [...sh.querySelectorAll('.panel .ep')].map(e => e.textContent);
    q('[data-act="episodes"]').click();
    // Поиск и переключатель сотен в одной строке, рядов кнопок-диапазонов больше нет
    assert.ok(q('.panel .find-row .field input'));
    assert.equal(q('.panel .chips.ranges'), null);
    assert.equal(q('.panel .range-now').textContent.trim(), '101–200');
    assert.equal(q('.panel .range-grid'), null);
    assert.equal(eps()[0], '101');
    q('.panel .range-next').click();
    assert.equal(q('.panel .range-now').textContent.trim(), '201–250');
    assert.equal(eps().length, 50);
    assert.ok(q('.panel .range-next').disabled);
    q('.panel .range-prev').click();
    q('.panel .range-prev').click();
    assert.equal(eps()[0], '1');
    assert.ok(q('.panel .range-prev').disabled);
    // Нажатие на сотню открывает сетку всех сотен, выбор закрывает её
    q('.panel .range-now').click();
    const cells = [...sh.querySelectorAll('.panel .range-grid button')];
    assert.deepEqual(cells.map(c => c.textContent), ['1–100', '101–200', '201–250']);
    assert.ok(cells[0].classList.contains('on'));
    cells[2].click();
    assert.equal(q('.panel .range-grid'), null);
    assert.equal(eps()[0], '201');
    // Номер из другой сотни в поиске переключает сотню
    const input = q('.panel .find-row input');
    input.value = '42';
    input.dispatchEvent(new w.Event('input'));
    assert.equal(q('.panel .range-now').textContent.trim(), '1–100');
    shell.destroy();
});

const waitSync = () => new Promise(r => setTimeout(r, 450));

test('темы оформления: пять, у каждой, кроме нынешнего вида, свой блок стилей', () => {
    const view = require('../modules/player/shell-view.js');
    assert.deepEqual(view.SKINS.map(s => s.id), ['compact', 'minimal', 'glass', 'cinema', 'islands']);
    for (const s of view.SKINS) assert.ok(s.name && s.tag, s.id);
    for (const s of view.SKINS.slice(1)) assert.ok(view.STYLE.includes(`.root[data-skin="${s.id}"]`), s.id);
});

test('без настройки оболочка выглядит как сейчас', () => {
    const { sh, shell } = mount();
    assert.equal(sh.querySelector('.root').dataset.skin, 'compact');
    shell.destroy();
});

test('тема ставится на оболочку и меняется на ходу, неизвестная тема даёт нынешний вид', async () => {
    const extra = { playerSkin: 'glass' };
    const { sh, shell } = mount(extra);
    assert.equal(sh.querySelector('.root').dataset.skin, 'glass');
    extra.playerSkin = 'cinema';
    await waitSync();
    assert.equal(sh.querySelector('.root').dataset.skin, 'cinema');
    extra.playerSkin = 'neon';
    await waitSync();
    assert.equal(sh.querySelector('.root').dataset.skin, 'compact');
    shell.destroy();
});

test('время в любой теме, и в «Тихом», показано как «прошло / всего»', () => {
    const { w, sh, shell } = mount({ playerSkin: 'minimal' });
    const v = w.document.querySelector('video.fp-engine');
    Object.defineProperty(v, 'currentTime', { get: () => 100, configurable: true });
    Object.defineProperty(v, 'duration', { get: () => 1400, configurable: true });
    v.dispatchEvent(new w.Event('timeupdate'));
    assert.equal(sh.querySelector('.clock').textContent, '1:40 / 23:20');
    shell.destroy();
    const classic = mount();
    const cv = classic.w.document.querySelector('video.fp-engine');
    Object.defineProperty(cv, 'currentTime', { get: () => 100, configurable: true });
    Object.defineProperty(cv, 'duration', { get: () => 1400, configurable: true });
    cv.dispatchEvent(new classic.w.Event('timeupdate'));
    assert.equal(classic.sh.querySelector('.clock').textContent, '1:40 / 23:20');
    classic.shell.destroy();
});

test('кнопки «Пропустить» и «Вернуться» живут только в оболочке и пропадают вместе с ней', () => {
    const { w, sh, shell } = mount({ playerSkin: 'cinema' });
    const ui = shell.skipButtons();
    assert.equal(ui.skip.id, 'ag-smart-skip');
    assert.equal(ui.undo.id, 'ag-skip-undo');
    assert.equal(ui.undo.textContent, '↩ Вернуться');
    assert.equal(ui.skip.parentElement, sh.querySelector('.root'), 'внутри оболочки, тема действует на них');
    assert.equal(w.document.getElementById('ag-smart-skip'), null, 'на странице плеера их нет');
    shell.destroy();
    assert.equal(shell.skipButtons(), null);
    assert.equal(w.document.getElementById('ag-smart-skip'), null, 'после снятия оболочки на страницу не возвращаются');
});

test('у каждой темы свой вид кнопок пропуска', () => {
    const view = require('../modules/player/shell-view.js');
    assert.ok(view.STYLE.includes('#ag-smart-skip { background: var(--skip-bg)'));
    for (const s of view.SKINS.slice(1)) {
        const block = view.STYLE.split('.root[data-skin="' + s.id + '"] {')[1].split('}')[0];
        assert.ok(block.includes('--skip-bg'), s.id);
    }
});

test('все кнопки берут вид из темы: подсказки лисы, картинка в картинке, крестик панели, громкость, фокус', () => {
    const view = require('../modules/player/shell-view.js');
    const base = view.STYLE.split('/* ---------- Тихий')[0];
    for (const [rule, value] of [['.guide button.go {', 'var(--go-bg)'], ['.guide-spot {', 'var(--spot)'], ['.guide {', 'var(--guide-bg)'], ['.pip {', 'var(--pip-bg)'], ['.panel h3 button:hover {', 'var(--close-hover)'], ['.slider i {', 'var(--vol-fill)'], ['button:focus-visible, input:focus-visible {', 'var(--focus)']]) {
        const body = base.split(rule)[1];
        assert.ok(body && body.split('}')[0].includes(value), `${rule} ${value}`);
    }
    for (const s of view.SKINS.slice(1)) {
        const block = view.STYLE.split(`.root[data-skin="${s.id}"] {`)[1].split('}')[0];
        for (const v of ['--go-bg', '--spot', '--guide-bg', '--vol-fill', '--focus']) assert.ok(block.includes(v), `${s.id} ${v}`);
    }
});

test('своя тема в плеере: части по атрибутам, цвета переменными, правка подхватывается на ходу', async () => {
    const extra = { playerSkin: 'custom-1', custom_skins: [{ id: 'custom-1', name: 'Синяя', values: { bar: 'plates', title: 'bottom', accent: '#3b82f6' } }] };
    const { sh, shell } = mount(extra);
    const root = sh.querySelector('.root');
    assert.equal(root.dataset.skin, 'custom');
    assert.equal(root.dataset.bar, 'plates');
    assert.equal(root.dataset.title, 'bottom');
    assert.equal(root.style.getPropertyValue('--rail-done'), '#3b82f6');
    extra.custom_skins = [{ id: 'custom-1', name: 'Синяя', values: { bar: 'capsule', accent: '#22c55e' } }];
    await waitSync();
    assert.equal(root.style.getPropertyValue('--rail-done'), '#22c55e');
    assert.equal(root.dataset.bar, 'capsule');
    extra.playerSkin = 'glass';
    await waitSync();
    assert.equal(root.dataset.skin, 'glass');
    assert.equal(root.style.getPropertyValue('--rail-done'), '');
    assert.equal(root.dataset.bar, undefined);
    shell.destroy();
});

test('Только попап и выбранный плеер могут запустить один редактор',t=>{
    const {w,shell}=mount({popup:true,testClock:true});
    t.after(()=>w.close());
    let opened=0;
    w.AgClip={open:v=>{opened++;return {video:v,src:v.currentSrc,cancel(){}};}};
    const v=w.document.querySelector('video');
    Object.defineProperties(v,{duration:{value:1400},readyState:{value:4},paused:{value:false}});
    v.currentTime=114;
    v.getClientRects=()=>[{}];
    w.syncPlayback();
    const send=(cmd,key,url='chrome-extension://test/popup/popup.html')=>{
        let result;
        w.popupListener({type:'AG_POPUP_PLAYER',cmd,key},{url},r=>{result=r;});
        return result;
    };
    assert.equal(send('info',null,'https://example.org/'),undefined);
    const info=send('info');
    assert.equal(info.time,114);
    send('clip','wrong');
    assert.equal(opened,0);
    send('clip',info.key);
    send('clip',info.key);
    assert.equal(opened,1);
    shell.destroy();
    assert.equal(w.popupListener,null);
});

test('пробел на кнопке, выбранной клавишей Tab, нажимает её, а после мыши ставит паузу', () => {
    const { w, sh, shell } = mount();
    const v = w.document.querySelector('video.fp-engine');
    let pauses = 0;
    Object.defineProperty(v, 'paused', { get: () => false, configurable: true });
    v.pause = () => { pauses++; };
    let nativeToggles = 0;
    w.document.addEventListener('keyup', () => { nativeToggles++; });
    const button = sh.querySelector('[data-act="voices"]');
    const press = (type, code) => {
        const e = new w.KeyboardEvent(type, { code, key: code === 'Space' ? ' ' : code, bubbles: true, cancelable: true, composed: true });
        button.dispatchEvent(e);
        return e.defaultPrevented;
    };
    press('keydown', 'Tab');
    assert.equal(press('keydown', 'Space'), false, 'нажатие остаётся браузеру');
    assert.equal(press('keyup', 'Space'), false);
    assert.deepEqual({ pauses, nativeToggles }, { pauses: 0, nativeToggles: 0 });

    button.dispatchEvent(new w.MouseEvent('pointerdown', { bubbles: true, composed: true }));
    press('keydown', 'Space');
    assert.equal(pauses, 1);
    shell.destroy();
});
