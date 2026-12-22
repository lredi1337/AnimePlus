// Жалоба зрителя: «при переключении перематывает не на одну серию, а на две» (16.6.0, AnimeGO, Kodik).
// Одна команда зрителя, даже пришедшая дважды или из двух кадров сразу, сдвигает серию ровно на одну.
// Проверяется каждый сайт (страница) и каждый путь кадра плеера: список Kodik, <select>, кнопка «Дальше», адаптер другого плеера
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { read, isValidOriginSource, loadPlayerFrame } = require('./helpers');
const { makeContentWindow } = require('./dom-helpers');

const tick = (ms = 30) => new Promise(r => setTimeout(r, ms));
const opened = [];
test.afterEach(() => { opened.splice(0).forEach(close => close()); });

// ---------- Страница сайта: features/player-bridge.js и провайдер ----------

/** Мост плеера с настоящим провайдером сайта. Кадры плеера — заглушки, которые записывают полученные команды */
function startPage(html, url, settings = {}) {
    const { window: w } = makeContentWindow(html, url);
    w.eval(read('modules/site-selectors.js'));
    w.eval(isValidOriginSource().code);
    w.eval(read('modules/shared/diag.js'));
    w.eval(read('modules/shared/episode-switch.js'));
    w.eval(read('features/player-bridge.js'));
    const notes = [];
    w.chrome.runtime.sendMessage = (msg, cb) => { if (msg.action === 'diag_note') notes.push(msg.detail); if (cb) cb(null); };
    const site = w.AgSites.byUrl(url);
    const provider = new w.AgProviders.registry[site.provider || site.platform](site, {});
    const scope = new w.AgProviders.Scope();
    w.AgFeatures.playerBridge({ provider, scope, settings, site });
    opened.push(() => { scope.dispose(); w.close(); });
    const frame = (origin = 'https://kodikplayer.com') => {
        const got = [];
        const win = { postMessage: (m) => got.push(m) };
        const send = (data) => w.dispatchEvent(new w.MessageEvent('message', { data, origin, source: win }));
        return { win, got, send };
    };
    return { w, doc: w.document, provider, scope, frame, notes };
}

// Сайт отмечает нажатую серию активной сразу, ещё до загрузки нового кадра плеера
const markOnClick = (items, activeClass = 'active', on = (el) => el) => items.forEach((el) => el.addEventListener('click', () => {
    items.forEach(x => on(x).classList.remove(activeClass));
    on(el).classList.add(activeClass);
}));

const ANIMEGO_LD = JSON.stringify({ '@type': 'TVSeries', name: 'Оммёдзи', datePublished: '2023-01-01' });
const animegoHtml = (active) => `<script type="application/ld+json">${ANIMEGO_LD}</script><div class="entity__title"><h1>Оммёдзи</h1></div>
    <div class="player-video">${[1, 2, 3, 4, 5, 6, 7, 8].map(n => `<div${n === active ? ' class="active"' : ''} data-anime-player-episodes-target="episode" data-episode-number="${n}"><button>${n}</button></div>`).join('')}
    <iframe src="https://kodikplayer.com/seria/1/x/720p"></iframe></div>`;

function animego(active = 5) {
    const env = startPage(animegoHtml(active), 'https://animego.me/anime/reinkarnaciya-2221');
    markOnClick([...env.doc.querySelectorAll('[data-anime-player-episodes-target="episode"]')]);
    env.current = () => env.doc.querySelector('[data-anime-player-episodes-target="episode"].active').dataset.episodeNumber;
    return env;
}

test('AnimeGO: резерв той же озвучки, перенос позиции, защита от повторов',async()=>{
    const {doc,frame} = startPage(animegoHtml(5),'https://animego.me/anime/reinkarnaciya-2221',{autoRecover:true});
    Object.defineProperty(doc,'hidden',{value:false});
    doc.body.insertAdjacentHTML('beforeend',`
        <button class="active" data-anime-player-target="translation" data-translation="12"></button>
        <button class="active" data-anime-player-target="provider" data-ptranslation="12" data-provider-slug="kodik"></button>
        <button data-anime-player-target="provider" data-ptranslation="11" data-provider-slug="other"></button>
        <button data-anime-player-target="provider" data-ptranslation="12" data-provider-slug="backup"></button>`);
    const clicks = [];
    doc.addEventListener('click',e=>clicks.push(e.target.dataset.providerSlug));
    const a = frame(), b = frame();
    a.send({type:'AG_VIDEO_PROGRESS',duration:1420,episode:5,currentTime:199,volume:0.4});
    // Зритель перемотал далеко вперёд, поток встал: плеер не успел сообщить новое место
    const stall = {type:'AG_STALL',episode:5,time:900};
    b.send(stall);
    a.send({...stall,episode:6});
    assert.equal(clicks.length,0);
    a.send(stall);
    a.send(stall);
    await tick();
    assert.deepEqual(clicks,['backup']);
    b.send({type:'AG_GET_HANDOFF',visible:true});
    assert.equal(b.got.find(m=>m.type==='AG_HANDOFF').episode,'5');
    assert.equal(b.got.find(m=>m.type==='AG_HANDOFF').time,900);
});

// Зависший плеер меняется на всех сайтах, где есть второй, а не только на AnimeGO
for (const [name,url] of [
    ['Jut-Su','https://jut-su.net/67-magicheskaja-bitva-r1.html'],
    ['YummyAnime.TV','https://yummyanime.tv/1231-kiberpank-p1.html'],
    ['AnimeGO.online','https://animego.online/98-magicheskaja-bitva-x1.html'],
    ['YummyAnime.Club','https://yammyanime.club/catalog/item/kiberpank']
]) {
    test(name+': зависший плеер меняется по кругу один раз, выбор зрителя не трогаем',async t=>{
        const titles = ['Kodik','CVH','Alloha','Трейлер'];
        const {w,doc,frame,provider} = startPage(`<h1>Тайтл</h1><div data-player-anime-id="1">
            <div class="tabs-block__select">${titles.map((x,i)=>`<button class="${i?'':'is-active'}">${x}</button>`).join('')}</div>
            ${titles.map((x,i)=>`<div data-player-slot="${i}" data-player-title="Плеер ${x}" class="tabs-block__content"></div>`).join('')}</div>`,url,{autoRecover:true});
        Object.defineProperty(doc,'hidden',{value:false});
        let now = 1e12;
        t.mock.method(w.Date,'now',()=>now);
        const saved = [];
        w.AgPlayerChoice.set = (...a)=>saved.push(a);
        const tabs = [...doc.querySelectorAll('button')];
        markOnClick(tabs,'is-active');
        const active = ()=>doc.querySelector('.is-active').textContent;
        const freeze = async time=>{
            now += 200000;
            const f = frame();
            // Номер серии известен не каждому плееру
            f.send({type:'AG_VIDEO_PROGRESS',duration:1420,episode:null,currentTime:time-1,volume:0.4});
            f.send({type:'AG_STALL',time});
            await tick();
        };
        await freeze(300);
        assert.equal(active(),'CVH');
        const next = frame();
        next.send({type:'AG_GET_HANDOFF',visible:true});
        const handoff = next.got.find(m=>m.type==='AG_HANDOFF');
        assert.deepEqual([handoff.time,handoff.episode,handoff.volume],[300,null,0.4]);
        await freeze(400);
        assert.equal(active(),'Alloha');
        // Все плееры уже пробовали: дело в сети, ходить по кругу и крутить рекламу незачем
        await freeze(500);
        assert.equal(active(),'Alloha');
        assert.deepEqual(saved,[]);
        // Повторный подбор плеера страницей не возвращает зрителя в зависший
        provider.selectPreferredPlayer();
        assert.equal(active(),'Alloha');
    });
}

for (const [name,url] of [['YummyAnime','https://ru.yummyani.me/catalog/item/x'],['YummyAnime Old','https://old.yummyani.me/catalog/item/x']]) {
    test(name+': зависший плеер меняется через меню сайта, серия остаётся',async()=>{
        const {w,doc,frame} = startPage(`<h1>Тайтл</h1><iframe src="https://kodikplayer.com/x?episode=2"></iframe>
            <div id="eps">${[1,2,3].map(n=>`<div role="button" data-selected="${n===2?1:0}">${n}</div>`).join('')}</div>
            <div id="sel"><div class="s-control"><div class="s-singleValue">Плеер Kodik</div><div class="s-indicatorContainer"></div></div></div>`,url,{autoRecover:true});
        Object.defineProperty(doc,'hidden',{value:false});
        w.scrollTo = ()=>{};
        const saved = [];
        w.AgPlayerChoice.set = (...a)=>saved.push(a);
        const eps = [...doc.querySelectorAll('#eps div')];
        const select = n=>eps.forEach(e=>{e.dataset.selected = e.textContent===n ? '1' : '0';});
        eps.forEach(e=>e.addEventListener('click',()=>select(e.textContent)));
        const box = doc.getElementById('sel'), value = box.querySelector('.s-singleValue');
        box.querySelector('.s-indicatorContainer').addEventListener('mousedown',()=>{
            const open = box.querySelectorAll('.s-option');
            if (open.length) return open.forEach(o=>o.remove());
            for (const p of ['Kodik','Alloha','Aksor']) {
                const o = doc.createElement('div');
                o.className = 's-option';
                o.textContent = 'Плеер '+p;
                // Со сменой плеера сайт может открыть первую серию
                o.onclick = ()=>{ value.textContent = 'Плеер '+p; select('1'); box.querySelectorAll('.s-option').forEach(x=>x.remove()); };
                box.append(o);
            }
        });
        const f = frame();
        // Сайт открывает Kodik сразу на нужной серии, а сам Kodik называет её первой: верим странице
        f.send({type:'AG_VIDEO_PROGRESS',duration:1420,episode:'1',currentTime:299,volume:0.4});
        f.send({type:'AG_STALL',episode:'1',time:300});
        await tick(1500);
        const next = frame();
        next.send({type:'AG_GET_HANDOFF',visible:true});
        assert.equal(next.got.find(m=>m.type==='AG_HANDOFF').episode,'2');
        assert.equal(value.textContent,'Плеер Alloha');
        assert.equal(doc.querySelector('[data-selected="1"]').textContent,'2');
        assert.deepEqual(saved,[]);
    });
}

test('Зритель сам сменил зависший плеер: старый кадр второй раз его не меняет',async()=>{
    const {doc,frame} = startPage(animegoHtml(5)+`
        <button class="active" data-anime-player-target="translation" data-translation="12"></button>
        <button class="active" data-anime-player-target="provider" data-ptranslation="12" data-provider-slug="kodik"></button>
        <button data-anime-player-target="provider" data-ptranslation="12" data-provider-slug="backup"></button>`,'https://animego.me/anime/reinkarnaciya-2221',{autoRecover:true});
    Object.defineProperty(doc,'hidden',{value:false});
    const clicks = [];
    doc.addEventListener('click',e=>clicks.push(e.target.dataset.providerSlug));
    const f = frame();
    f.send({type:'AG_VIDEO_PROGRESS',duration:1420,episode:null,currentTime:199,volume:0.4});
    doc.dispatchEvent(new doc.defaultView.CustomEvent('ag-player-switch'));
    f.send({type:'AG_STALL',time:200});
    await tick();
    assert.deepEqual(clicks,[]);
});

test('Зависание старой серии не меняет плеер, если зритель уже открыл другую',async()=>{
    const {doc,frame} = startPage(animegoHtml(5)+`
        <button class="active" data-anime-player-target="translation" data-translation="12"></button>
        <button class="active" data-anime-player-target="provider" data-ptranslation="12" data-provider-slug="kodik"></button>
        <button data-anime-player-target="provider" data-ptranslation="12" data-provider-slug="backup"></button>`,'https://animego.me/anime/reinkarnaciya-2221',{autoRecover:true});
    Object.defineProperty(doc,'hidden',{value:false});
    const clicks = [];
    doc.addEventListener('click',e=>clicks.push(e.target.dataset.providerSlug));
    const f = frame();
    f.send({type:'AG_VIDEO_PROGRESS',duration:1420,episode:null,currentTime:199,volume:0.4});
    doc.querySelector('[data-episode-number].active').classList.remove('active');
    doc.querySelector('[data-episode-number="6"]').classList.add('active');
    f.send({type:'AG_STALL',time:200});
    await tick();
    assert.deepEqual(clicks,[]);
});

test('AnimeGO: команда «дальше», пришедшая дважды подряд, сдвигает серию на одну', async () => {
    const { frame, current } = animego(5);
    const kodik = frame();
    kodik.send({ type: 'AG_NAV', dir: 'next', source: 'end', frame: 'a' });
    kodik.send({ type: 'AG_NAV', dir: 'next', source: 'end', frame: 'a' });
    await tick();
    assert.equal(current(), '6');
});

test('AnimeGO: команды из двух кадров одновременно сдвигают серию на одну', async () => {
    const { frame, current } = animego(5);
    frame().send({ type: 'AG_NAV', dir: 'next', source: 'key', frame: 'a' });
    frame('https://player.cdnvideohub.com').send({ type: 'AG_NAV', dir: 'next', source: 'media', frame: 'b' });
    await tick();
    assert.equal(current(), '6');
});

test('AnimeGO: «назад» дважды подряд тоже ровно на одну', async () => {
    const { frame, current } = animego(5);
    const kodik = frame();
    kodik.send({ type: 'AG_NAV', dir: 'prev', source: 'button', frame: 'a' });
    kodik.send({ type: 'AG_NAV', dir: 'prev', source: 'button', frame: 'a' });
    await tick();
    assert.equal(current(), '4');
});

test('AnimeGO: когда новая серия загрузилась, следующая команда снова работает', async () => {
    const { frame, current } = animego(5);
    const old = frame();
    old.send({ type: 'AG_GET_DATA', frame: 'a' });
    old.send({ type: 'AG_NAV', dir: 'next', source: 'button', frame: 'a' });
    await tick();
    // Сайт загрузил новый кадр Kodik с 6-й серией: он сообщает о себе
    const fresh = frame();
    fresh.send({ type: 'AG_GET_DATA', frame: 'b' });
    await tick();
    fresh.send({ type: 'AG_NAV', dir: 'next', source: 'button', frame: 'b' });
    await tick();
    assert.equal(current(), '7');
});

test('AnimeGO: сообщение старого кадра не открывает замок раньше времени', async () => {
    const { frame, current } = animego(5);
    const old = frame();
    old.send({ type: 'AG_GET_DATA', frame: 'a' });
    old.send({ type: 'AG_NAV', dir: 'next', source: 'end', frame: 'a' });
    await tick();
    old.send({ type: 'AG_EPISODE_CHANGED', episode: '5', frame: 'a' });
    old.send({ type: 'AG_PLAYER_READY', frame: 'a' });
    await tick();
    old.send({ type: 'AG_NAV', dir: 'next', source: 'end', frame: 'a' });
    await tick();
    assert.equal(current(), '6');
});

test('AnimeGO: сайт сам перешёл на следующую серию, опоздавшая команда старого кадра ничего не делает', async () => {
    const { doc, frame, current, notes } = animego(5);
    const old = frame();
    old.send({ type: 'AG_GET_DATA', frame: 'a' });
    await tick();
    // Свой автопереход сайта по концу серии
    doc.querySelector('[data-episode-number="6"]').click();
    await tick(600);
    old.send({ type: 'AG_NAV', dir: 'next', source: 'end', frame: 'a' });
    await tick();
    assert.equal(current(), '6');
    assert.ok(notes.some(n => /drop/.test(n) && /end/.test(n)), `в сведениях о работе есть отсечённая команда: ${notes}`);
});

test('AnimeGO: серия ушла дальше цели без зрителя — возвращается на цель, это записано', async () => {
    const { doc, frame, current, notes } = animego(5);
    const old = frame();
    old.send({ type: 'AG_GET_DATA', frame: 'a' });
    old.send({ type: 'AG_NAV', dir: 'next', source: 'end', frame: 'a' });
    await tick();
    assert.equal(current(), '6');
    // Свой автопереход сайта следом за нашим
    doc.querySelector('[data-episode-number="7"]').click();
    await tick(1200);
    assert.equal(current(), '6');
    assert.ok(notes.some(n => /back/.test(n)), `возврат записан: ${notes}`);
});

test('AnimeGO: зритель сам выбрал серию в списке — её не возвращают', async () => {
    const { frame, current } = animego(5);
    const old = frame();
    old.send({ type: 'AG_GET_DATA', frame: 'a' });
    old.send({ type: 'AG_NAV', dir: 'next', source: 'key', frame: 'a' });
    await tick();
    // Зритель выбрал 7-ю серию в списке оболочки плеера
    old.send({ type: 'AG_SHELL_PICK', kind: 'episodes', index: 6, frame: 'a' });
    await tick(1200);
    assert.equal(current(), '7');
});

test('YummyAnime: команда «дальше», пришедшая дважды подряд, сдвигает серию на одну', async () => {
    const html = `<h1>Тайтл</h1><div>${[1, 2, 3, 4, 5, 6].map(n => `<div role="button" data-selected="${n === 2 ? 1 : 0}">${n}</div>`).join('')}</div>
        <div><div><iframe src="https://kodikplayer.com/seria/1/x/720p?episode=2"></iframe></div></div>`;
    const { doc, frame } = startPage(html, 'https://ru.yummyani.me/catalog/item/x');
    const buttons = [...doc.querySelectorAll('[role="button"]')];
    buttons.forEach(b => b.addEventListener('click', () => { buttons.forEach(x => x.setAttribute('data-selected', '0')); b.setAttribute('data-selected', '1'); }));
    const kodik = frame();
    kodik.send({ type: 'AG_NAV', dir: 'next', source: 'key', frame: 'a' });
    kodik.send({ type: 'AG_NAV', dir: 'next', source: 'key', frame: 'a' });
    await tick();
    assert.equal(doc.querySelector('[data-selected="1"]').textContent, '3');
});

test('AnimeVost: команда «дальше», пришедшая дважды подряд, сдвигает серию на одну', async () => {
    const { doc, frame } = startPage(read('tests/fixtures/animevost-title.html'), 'https://v14.vost.pw/tip/tv/4008-koori-no-jouheki-2nd-season.html');
    const items = [...doc.querySelectorAll('#items .epizode')];
    items.forEach(el => el.removeAttribute('onclick'));
    markOnClick(items);
    const player = frame('https://v14.vost.pw');
    player.send({ type: 'AG_NAV', dir: 'next', source: 'end', frame: 'a' });
    player.send({ type: 'AG_NAV', dir: 'next', source: 'end', frame: 'a' });
    await tick();
    assert.equal(doc.querySelector('#items .active').id, 'p1');
});

test('DLE: команду исполняет только кадр, который её прислал, а не все кадры плеера', async () => {
    const { doc, frame } = startPage(read('tests/fixtures/yummyanime_tv-title.html'), 'https://yummyanime.tv/8522-monolog-farmacevta-3-sezon-r1.html');
    const kodik = frame();
    const other = frame();
    const slot = doc.querySelector('[data-player-slot]');
    for (const f of [kodik, other]) {
        const el = doc.createElement('iframe');
        Object.defineProperty(el, 'contentWindow', { value: f.win, configurable: true });
        slot.appendChild(el);
    }
    kodik.send({ type: 'AG_NAV', dir: 'next', source: 'key', from: '3', frame: 'a' });
    await tick();
    const isSwitch = (m) => m.type === 'AG_SWITCH_KODIK_EPISODE';
    assert.equal(kodik.got.filter(isSwitch).length, 1);
    assert.equal(other.got.filter(isSwitch).length, 0, 'второй кадр тоже переключил бы серию');
    assert.equal(kodik.got.find(isSwitch).from, '3', 'кадр узнаёт, с какой серии отправлена команда');
});

// ---------- Кадр плеера: content-player.js и modules/player/frame/episodes.js ----------

const kodikItems = (current) => `<div class="dropdown"><div class="dropdown-content">${[1, 2, 3, 4, 5, 6].map(n =>
    `<div class="item${n === current ? ' selected' : ''}"><div class="inner-item"><span>${n} серия</span></div></div>`).join('')}</div></div>`;
const kodikOptions = (current) => [1, 2, 3, 4, 5, 6].map(n => `<option value="${n}"${n === current ? ' selected' : ''}>${n} серия</option>`).join('');

/** Кадр плеера внутри страницы сайта. markup — разметка кадра, player — сайт другого плеера вместо Kodik */
async function startFrame({ markup, siteUrl = 'https://yummyanime.tv/8522-x.html', player }) {
    const dom = new JSDOM('<!doctype html><iframe></iframe>', { url: siteUrl, runScripts: 'outside-only', pretendToBeVisual: true });
    const frame = dom.window.document.querySelector('iframe').contentWindow;
    frame.document.body.innerHTML = markup;
    const toTop = [];
    dom.window.addEventListener('message', (e) => { if (e.data && e.data.type) toTop.push(e.data); });
    const notes = [];
    frame.chrome = {
        runtime: { id: 'test', getURL: (p) => p, sendMessage(msg) { if (msg && msg.action === 'diag_note') notes.push(msg.detail); }, onMessage: { addListener() {} } },
        storage: { local: { get: async () => ({ ag_settings: { auto_select_voice: false } }), set: async () => {} }, onChanged: { addListener() {} } }
    };
    loadPlayerFrame(frame, { player });
    await tick(150);
    const origin = new URL(siteUrl).origin;
    const message = (data) => frame.dispatchEvent(new frame.MessageEvent('message', { data, origin }));
    const press = (key) => frame.document.dispatchEvent(new frame.KeyboardEvent('keydown', { key, code: `Key${key.toUpperCase()}`, bubbles: true, cancelable: true }));
    return { dom, frame, toTop, message, press, notes };
}

test('Kodik, список серий: две команды подряд сдвигают серию на одну', async () => {
    const { dom, frame, message } = await startFrame({ markup: `<div class="serial-series-box">${kodikItems(3)}</div><video></video>` });
    const items = [...frame.document.querySelectorAll('.item')];
    markOnClick(items, 'selected');
    message({ type: 'AG_SWITCH_KODIK_EPISODE', dir: 'next' });
    message({ type: 'AG_SWITCH_KODIK_EPISODE', dir: 'next' });
    await tick();
    assert.equal(frame.document.querySelector('.item.selected').textContent.trim(), '4 серия');
    dom.window.close();
});

test('Kodik, список серий: клавиша N дважды, пока новая серия грузится, — на одну', async () => {
    const { dom, frame, press } = await startFrame({ markup: `<div class="serial-series-box">${kodikItems(3)}</div><video></video>` });
    markOnClick([...frame.document.querySelectorAll('.item')], 'selected');
    press('n');
    await tick(900);
    press('n');
    await tick();
    assert.equal(frame.document.querySelector('.item.selected').textContent.trim(), '4 серия');
    dom.window.close();
});

test('Kodik, <select>: две команды подряд сдвигают серию на одну', async () => {
    const { dom, frame, message } = await startFrame({ markup: `<div class="serial-series-box"><select>${kodikOptions(3)}</select></div><video></video>` });
    message({ type: 'AG_SWITCH_KODIK_EPISODE', dir: 'next' });
    message({ type: 'AG_SWITCH_KODIK_EPISODE', dir: 'next' });
    await tick();
    assert.equal(frame.document.querySelector('select').value, '4');
    dom.window.close();
});

test('Kodik, кнопка «Дальше» без списка: две команды подряд нажимают её один раз', async () => {
    const { dom, frame, message } = await startFrame({ markup: '<div class="serial-next"></div><video></video>' });
    let presses = 0;
    frame.document.querySelector('.serial-next').addEventListener('click', () => { presses += 1; });
    message({ type: 'AG_SWITCH_KODIK_EPISODE', dir: 'next' });
    message({ type: 'AG_SWITCH_KODIK_EPISODE', dir: 'next' });
    await tick();
    assert.equal(presses, 1);
    dom.window.close();
});

test('Kodik: команда со старой серии, которая уже сменилась, ничего не делает', async () => {
    const { dom, frame, message, notes } = await startFrame({ markup: `<div class="serial-series-box">${kodikItems(4)}</div><video></video>` });
    markOnClick([...frame.document.querySelectorAll('.item')], 'selected');
    message({ type: 'AG_SWITCH_KODIK_EPISODE', dir: 'next', from: '3', source: 'end' });
    await tick();
    assert.equal(frame.document.querySelector('.item.selected').textContent.trim(), '4 серия');
    assert.ok(notes.some(n => /drop-repeat end 3>4/.test(n)), `повтор записан: ${notes}`);
    dom.window.close();
});

test('Kodik: конец серии в двух видео кадра сразу — переход на одну', async () => {
    const { dom, frame } = await startFrame({ markup: `<div class="serial-series-box">${kodikItems(3)}</div><video class="a"></video><video class="b"></video>` });
    markOnClick([...frame.document.querySelectorAll('.item')], 'selected');
    const set = (v, t, d) => {
        Object.defineProperty(v, 'currentTime', { value: t, configurable: true, writable: true });
        Object.defineProperty(v, 'duration', { value: d, configurable: true });
    };
    const [a, b] = frame.document.querySelectorAll('video');
    set(a, 1420, 1420);
    set(b, 1420, 1420);
    frame.document.body.appendChild(frame.document.createElement('span'));
    await tick(50);
    a.dispatchEvent(new frame.Event('ended'));
    await tick(3100);
    b.dispatchEvent(new frame.Event('ended'));
    await tick();
    assert.equal(frame.document.querySelector('.item.selected').textContent.trim(), '4 серия');
    dom.window.close();
});

const allohaMarkup = (current) => `<div data-select="episodeType"><div class="select__drop">${[1, 2, 3, 4, 5].map(n =>
    `<div class="select__drop-item${n === current ? ' active' : ''}">${n} серия</div>`).join('')}</div></div><div id="allplay"><video class="allplay__video"></video></div>`;

test('Другой плеер (Alloha): клавиша N дважды, пока новая серия грузится, — на одну', async () => {
    const { dom, frame, press } = await startFrame({ markup: allohaMarkup(2), player: 'alloha.yani.tv' });
    markOnClick([...frame.document.querySelectorAll('.select__drop-item')]);
    press('n');
    await tick(900);
    press('n');
    await tick();
    assert.equal(frame.document.querySelector('.select__drop-item.active').textContent, '3 серия');
    dom.window.close();
});

test('Другой плеер (Alloha): две команды страницы подряд — на одну', async () => {
    const { dom, frame, message } = await startFrame({ markup: allohaMarkup(2), player: 'alloha.yani.tv' });
    markOnClick([...frame.document.querySelectorAll('.select__drop-item')]);
    message({ type: 'AG_SWITCH_KODIK_EPISODE', dir: 'next' });
    message({ type: 'AG_SWITCH_KODIK_EPISODE', dir: 'next' });
    await tick();
    assert.equal(frame.document.querySelector('.select__drop-item.active').textContent, '3 серия');
    dom.window.close();
});

test('Кадр на сайте, где серии ведёт страница: команда несёт номер, источник и кадр, повтор не уходит', async () => {
    const { dom, toTop, press } = await startFrame({ markup: `<div class="serial-series-box">${kodikItems(3)}</div><video></video>`, siteUrl: 'https://animego.me/anime/x-1' });
    press('n');
    await tick(900);
    press('n');
    await tick();
    const navs = toTop.filter(m => m.type === 'AG_NAV');
    assert.equal(navs.length, 1, 'вторая команда ушла бы странице, пока новая серия грузится');
    assert.equal(navs[0].from, '3');
    assert.equal(navs[0].source, 'key');
    assert.ok(navs[0].frame);
    dom.window.close();
});

test('Kodik: плеер сам ушёл на серию дальше цели — кадр возвращает на цель и записывает это', async () => {
    const { dom, frame, message, notes } = await startFrame({ markup: `<div class="serial-series-box">${kodikItems(3)}</div><video></video>` });
    const items = [...frame.document.querySelectorAll('.item')];
    markOnClick(items, 'selected');
    message({ type: 'AG_SWITCH_KODIK_EPISODE', dir: 'next', source: 'end' });
    await tick();
    // Свой автопереход Kodik: список меняется без нажатия зрителя
    items.forEach(x => x.classList.remove('selected'));
    items[4].classList.add('selected');
    await tick(1200);
    assert.equal(frame.document.querySelector('.item.selected').textContent.trim(), '4 серия');
    assert.ok(notes.some(n => /back end 5>4/.test(n)), `возврат записан: ${notes}`);
    dom.window.close();
});
