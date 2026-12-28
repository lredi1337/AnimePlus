const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { read } = require('./helpers');
const tick = () => new Promise(resolve => setImmediate(resolve));

async function setup(t, store) {
    const dom = new JSDOM(read('popup/popup.html'), {runScripts:'outside-only',url:'https://test.invalid/popup/popup.html'});
    const w = dom.window;
    t.after(() => w.close());
    w.chrome = {storage:{local:{get:async()=>store, set:async data=>Object.assign(store,data)}}};
    for (const file of ['modules/shared/sites.js','modules/shared/guide-fox.js','modules/shared/library.js','popup/navigation.js']) w.eval(read(file));
    await tick();
    return {w, el:id=>w.document.getElementById(id)};
}

test('Popup 17: each destination has a label, only one visible screen, no history required', async t => {
    const {w,el} = await setup(t,{});
    const pages = [...w.document.querySelectorAll('.vpage')];
    const tabs = [...w.document.querySelectorAll('.vnav button')];
    assert.deepEqual(tabs.map(b=>b.textContent),['Главная','Обзор','Библиотека']);
    assert.ok(el('page1').querySelector('.vfeatures #btnClips [data-ap-icon=clips]'));
    assert.ok(el('page1').querySelector('.vfeatures #btnMusic'));
    for (const tab of tabs) {
        tab.click();
        assert.deepEqual(pages.filter(p=>!p.hidden).map(p=>p.id),[tab.getAttribute('aria-controls')]);
        assert.equal(tab.getAttribute('aria-pressed'),'true');
    }
    assert.equal(el('moment17'),null);
    assert.equal(el('momentSearch17'),null);
    tabs[0].click();
    el('welcome17').click();
    assert.equal(el('page1').hidden,false);
    assert.equal(tabs[1].getAttribute('aria-pressed'),'true');
});

// Строчная ссылка с рамкой при переносе названия рвала рамку на два куска
test('Библиотека: кнопка добавления с рамкой остаётся блоком, скрытая не показывается', async t => {
    const {w,el} = await setup(t,{});
    const style = w.document.createElement('style');
    style.textContent = read('popup/navigation.css');
    w.document.head.append(style);
    const link = el('currentLibrary17');
    assert.equal(w.getComputedStyle(link).display,'none');
    link.hidden = false;
    assert.equal(w.getComputedStyle(link).display,'block');
});

test('Поп-ап: полный набор действий в Обзоре, логотип ведёт в Home', async t => {
    const history = [1,2,3,4,5].map(id => ({id,russian:'Тайтл '+id,url:'https://animego.me/anime/'+id}));
    const {w} = await setup(t,{ag_watch_history:history});
    const doc = w.document;
    const homes = [...doc.querySelectorAll('a')].filter(a => a.getAttribute('href') === '../home/home.html');
    assert.deepEqual(homes.map(a => a.className),['brand home-link']);
    for (const [name,id] of [['Расписание','btnSchedule'],['Случайное','btnRandom'],['Топ аниме','btnTop'],['Подбор по вкусу','btnPick']]) {
        const same = [...doc.querySelectorAll('#page1 button,#page1 a')].filter(b => b.textContent.trim().startsWith(name));
        assert.deepEqual(same.map(b => b.id),[id],name);
        assert.ok(same[0].closest('#page1 .vfeatures'),name);
    }
    // История целиком на главной: первый тайтл в карточке «Продолжить», остальные списком
    const rows = [...doc.querySelectorAll('a.recent-row')];
    assert.deepEqual(rows.map(r => r.querySelector('b').textContent),['Тайтл 2','Тайтл 3','Тайтл 4','Тайтл 5']);
    assert.ok(rows.every(r => r.closest('#page0')));
});

test('Popup: three latest local titles link to the matching Home item', async t => {
    const ag_library_v1 = {};
    for (let id = 1; id <= 4; id++) ag_library_v1[id] = {id,ru:'Тайтл ' + id,updatedAt:id,status:'watching'};
    const {el} = await setup(t,{ag_library_v1});
    const links = el('local17').querySelectorAll('a');
    assert.equal(links.length,3);
    assert.equal(links[0].getAttribute('href'),'../home/home.html?anime=4#library');
    assert.match(links[0].textContent,/Смотрю/);
});

test('Voice watch: ready link and cancellation in popup',async t=>{
    const {w,el}=await setup(t,{ag_voice_watches_v1:[{key:'k',url:'https://animego.me/anime/title',ep:2,voice:'Studio',name:'Series'}]});
    assert.equal(el('voices17').hidden,false);
    assert.match(el('voiceRows17').textContent,/Вышла/);
    let msg;
    w.chrome.runtime={sendMessage:async m=>{msg=m;return {success:true};}};
    el('voiceRows17').querySelector('button').click();
    await tick();
    assert.equal(msg.remove,'k');
});

test('Popup: recent history uses Home when the original site is disabled',async t=>{
    const {el}=await setup(t,{ag_settings:{global_enabled:false},ag_watch_history:[
        {id:11,russian:'В карточке',url:'https://animego.me/anime/c'},
        {russian:'Второй',url:'https://animego.me/anime/b'},
        {id:12,russian:'Первый',url:'https://animego.me/anime/a'}]});
    const links=[...el('recent17').querySelectorAll('a.recent-row')].map(a=>new URL(a.href).search);
    assert.deepEqual(links,['?q='+encodeURIComponent('Второй'),'?anime=12']);
});

test('Popup: поддержка и оценка раскрываются в обзоре, Shikimori рядом с библиотекой',async t=>{
    const {w,el}=await setup(t,{});
    const doc=w.document;
    const help=el('help17');
    doc.querySelector('[data-page="1"]').click();
    assert.ok(el('page1').contains(help));
    assert.equal(help.open,false);
    assert.ok(help.contains(el('btn-support')) && help.contains(el('btnRate')));
    assert.ok(el('page2').contains(el('btn-shiki')));
    assert.ok(el('page2').contains(el('trackerToast')));
    help.querySelector('summary').click();
    assert.equal(help.open,true);
    el('btnRate').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    assert.equal(help.open,false);
    assert.equal(doc.activeElement,help.querySelector('summary'));
    help.open=true;
    doc.querySelector('[data-page="2"]').click();
    assert.equal(help.open,false);
});

test('Быстрые действия сохраняются, используют кнопки Обзора и не теряют историю',async t=>{
    const data={ag_watch_history:[1,2,3,4].map(id=>({id,name:'Test'+id}))};
    const {el}=await setup(t,data);
    const quick=()=>[...el('quickRow').children].map(x=>x.textContent);
    assert.deepEqual(quick(),['Расписание','Мои клипы Бета','Музыка']);
    for(const id of ['makeClip','btnClips','quickRow']){
        assert.equal(el(id).querySelector('.clip-beta').textContent,'Бета');
    }
    let calls=0;
    el('btnClips').onclick=()=>calls++;
    el('quickRow').children[1].click();
    assert.equal(calls,1);
    el('quickDialog').showModal=()=>{};
    el('quickDialog').close=()=>{};
    el('editQuick').click();
    assert.ok(el('quickOptions').querySelector('[data-action=Clips] .clip-beta'));
    el('quickOptions').children[2].click();
    assert.equal(el('saveQuick').disabled,true);
    el('quickOptions').children[5].click();
    el('saveQuick').click();
    await tick();
    assert.deepEqual([...data.ag_quick_actions_v1],['Schedule','Clips','Top']);
    assert.equal(quick()[2],'Топ аниме');
    el('recent17').querySelector('button').click();
    assert.ok(el('recent17').classList.contains('all'));
});
test('Попап адресует создание клипа тому же плееру, который сообщил время',async t=>{
    const {el,w}=await setup(t,{ag_watch_history:[{name:'Test'}]});
    const calls=[];
    w.chrome.runtime={};
    w.chrome.tabs={sendMessage:(id,msg,cb)=>{
        calls.push([id,msg.cmd,msg.key]);
        cb(msg.cmd==='info'?{key:'frame',time:73.438085,duration:1400.085000000000036,title:'Anime'}:{ok:false});
    }};
    w.agPopupPlayer({id:7,url:'https://animego.me/'});
    assert.equal(el('liveCard').hidden,false);
    assert.equal(el('liveTime').textContent,'01:13 / 23:20');
    assert.equal(el('recent17').querySelectorAll('.recent-row').length,1);
    el('makeClip').click();
    assert.deepEqual(calls[1],[7,'clip','frame']);
});

test('Окно на низком экране ужимается, чтобы шапка и меню остались на месте',async t=>{
    const {el,w}=await setup(t,{});
    const app=el('popupApp');
    w.innerHeight=510;
    w.agFitPopup();
    assert.equal(app.style.height,'510px');
    // Окно ещё растёт после открытия: такую высоту не запоминаем
    w.innerHeight=120;
    w.agFitPopup();
    assert.equal(app.style.height,'');
    w.innerHeight=600;
    w.agFitPopup();
    assert.equal(app.style.height,'');
});
