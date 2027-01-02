const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const read = file => fs.readFileSync(path.join(__dirname,'../home',file),'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

async function setup(t, data = {}, suffix = '', send) {
    const dom = new JSDOM(read('home.html'), {url:'https://extension.test/home/home.html' + suffix, runScripts:'outside-only'});
    const w = dom.window;
    t.after(() => w.close());
    const $ = s => w.document.querySelector(s);
    $('dialog').showModal = () => { $('dialog').open = true; };
    const listeners = [];
    w.changed = (...args) => listeners.forEach(fn => fn(...args));
    w.chrome = {
        storage: {local:{get: async () => data,set:async patch => {
            Object.assign(data,patch);
            w.changed(patch,'local');
        }}, onChanged:{addListener(fn){ listeners.push(fn); }}},
        runtime:{sendMessage: async msg => {
            w.lastMessage = msg;
            const own = await send?.(msg);
            if (own) return own;
            return {results:[{url:'https://animego.me/anime/title'},{url:'https://example.org/'},{url:'https://jut-su.net/title'}]};
        }}
    };
    w.fetch = async url => ({json: async () => JSON.parse(read(url))});
    for (const script of w.document.scripts) w.eval(read(script.getAttribute('src')));
    await tick();
    return {w,$};
}

// Ссылка из окна расширения со страницы сайта ведёт сразу в карточку, а не в поиск
const settle = async () => { for (let i = 0; i < 5; i++) await tick(); };
const fromSite = '?q=' + encodeURIComponent('Тетрадь смерти') + '&name=Death+Note&name=' + encodeURIComponent('Тетрадь смерти') + '&year=2006&kind=tv';

test('Home: по названиям со страницы сайта сразу открывается карточка',async t => {
    const sent = [];
    const {$} = await setup(t,{},fromSite,msg => {
        sent.push(msg);
        return msg.action === 'resolve_shikimori_id' && {id:1535};
    });
    await settle();
    const asked = sent.find(m => m.action === 'resolve_shikimori_id');
    assert.deepEqual([...asked.titles],['Death Note','Тетрадь смерти']);
    assert.equal(asked.year,'2006');
    assert.equal(asked.kind,'tv');
    assert.equal($('dialog').open,true);
    assert.equal($('#name').textContent,'Тетрадь смерти');
    assert.equal($('input').value,'');
});

test('Home: тайтл вне каталога открывается по ID с названием из Shikimori',async t => {
    let cards = 0;
    const {$} = await setup(t,{},'?anime=999999&q=x',msg => {
        if (msg.action !== 'get_anime_card') return null;
        cards++;
        return {anime:{id:999999,name:'New Show',russian:'Новинка',screenshots:[],genres:[]}};
    });
    await settle();
    assert.equal($('dialog').open,true);
    assert.equal($('#name').textContent,'Новинка');
    assert.equal(cards,1,'подробности запрошены один раз');
});

test('Home: тайтл не опознан — остаётся обычный поиск по названию',async t => {
    const {$} = await setup(t,{},fromSite,msg => msg.action === 'resolve_shikimori_id' && {id:null});
    await settle();
    assert.ok(!$('dialog').open);
    assert.equal($('input').value,'Тетрадь смерти');
    assert.equal($('#catalog b').textContent,'Тетрадь смерти');
});

test('Home: explain recommendations, exclude known items and persist dismissals',async t => {
    const data = {ag_watch_history:[{id:1535,russian:'Тетрадь смерти'}]};
    const {w,$} = await setup(t,data);
    assert.equal($('#personal').hidden,false);
    assert.match($('#personal small').textContent,/Тетрадь смерти/);
    const first = $('#personal b').textContent;
    assert.notEqual(first,'Тетрадь смерти');
    $('#personal .hide-title').click();
    await tick();
    assert.notEqual($('#personal b').textContent,first);
    const next = await setup(t,data);
    assert.notEqual(next.$('#personal b').textContent,first);
    next.$('#restore').click();
    await tick();
    assert.equal(next.$('#personal b').textContent,first);
    const id = w.AgPick.unpack(JSON.parse(read('../pick/catalog.json'))).find(t => t.ru === first).id;
    await w.AgLibrary.change({id,ru:first},{status:'completed'});
    await tick();
    assert.notEqual($('#personal b').textContent,first);
});

test('Home: first visit, navigation, paging and bilingual search', async t => {
    const {$, w} = await setup(t);
    assert.equal($('#action').getAttribute('href'),'../pick/pick.html');
    for (const a of w.document.querySelectorAll('nav a')) {
        const href = a.getAttribute('href');
        assert.ok(read(href.split('?')[0]));
        if (/schedule|top/.test(href)) assert.equal(new URL(a.href).searchParams.get('pick'),'1');
    }
    assert.equal($('#catalog').childElementCount,12);
    $('#more').click();
    assert.equal($('#catalog').childElementCount,24);
    for (const text of ['death note','ТЕТРАДЬ смерти','zzzzzzzz','']) {
        $('input').value = text;
        $('input').dispatchEvent(new w.Event('input'));
        assert.equal($('#start').hidden,!!text);
        if (text.startsWith('z')) assert.equal($('#catalog').childElementCount,0);
        else assert.equal($('#catalog b').textContent,'Тетрадь смерти');
    }
});

test('Home: latest position, stale entries, completed episode and live history', async t => {
    const now = Date.now();
    const data = {ag_watch_history:[{id:12,russian:'<i>Тест</i>',url:'https://animego.me/anime/test'}],
        ag_shared_progress:{'12#1':{position:50,ts:now-5000},'12#2':{position:62,ts:now},'123#8':{position:123,ts:now}}};
    const {$,w} = await setup(t,data);
    assert.equal($('h1 i'), null);
    assert.match($('#meta').textContent,/Серия 2 .*1:02/);
    assert.equal($('#action').href,data.ag_watch_history[0].url);
    for (const item of [{ts:now,position:0},{ts:now-31*86400000,position:100}]) {
        data.ag_shared_progress = {'12#2':item};
        w.changed({ag_shared_progress:{}},'local');
        await tick();
        assert.equal($('#meta').textContent,'AnimeGO');
    }
    data.ag_watch_history = [];
    w.changed({ag_watch_history:{}},'local');
    await tick();
    assert.equal($('#action').textContent,'Пройти тест');
});

test('Home: respect enabled sites and resolve catalogue matches', async t => {
    const {$,w} = await setup(t,{ag_settings:{sites_enabled:{jutsu:false}}});
    $('#catalog button').click();
    await tick();
    assert.equal(w.lastMessage.action,'resolve_all_sites');
    assert.equal(w.lastMessage.siteIds.includes('jutsu'),false);
    assert.equal($('#sources').childElementCount,1);
    assert.equal($('#sources a').hostname,'animego.me');
});

test('Home: show exact last URL and episode in title details, discard disabled site',async t => {
    const url = 'https://animego.me/anime/test?episode=8';
    const data = {ag_watch_history:[{id:1535,russian:'Тетрадь смерти',url}],
        ag_shared_progress:{'1535#8':{position:872,ts:Date.now()}}};
    const {w,$} = await setup(t,data,'?anime=1535');
    assert.equal($('#resume').href,url);
    assert.match($('#resume').textContent,/Серия 8.*14:32/);
    data.ag_settings = {sites_enabled:{animego:false}};
    w.changed({ag_settings:{}},'local');
    await tick();
    assert.equal($('#resume').hidden,true);
    assert.equal($('#resume').hasAttribute('href'),false);
    assert.equal($('#action').textContent,'Выбрать сайт');
});

test('Home: library persists status and favorite independently, popup link reopens title', async t => {
    const data = {ag_watch_history:[{id:1535,name:'Death Note'}],ag_shared_progress:{'1535#1':{position:60,ts:Date.now()}}};
    const {w,$} = await setup(t,data,'?q=death+note');
    assert.equal($('input').value,'death note');
    $('#catalog button').click();
    $('#save').click();
    await tick();
    assert.equal(data.ag_library_v1[1535].status,'planned');
    assert.equal($('#catalog [data-list-id="1535"]').textContent,'Запланировано');
    $('#status').value = 'completed';
    $('#status').dispatchEvent(new w.Event('change'));
    await tick();
    $('#favorite').click();
    await tick();
    assert.equal(data.ag_library_v1[1535].favorite,true);
    assert.equal(data.ag_library_v1[1535].status,'completed');
    const next = await setup(t,data,'?anime=1535#library');
    assert.equal(next.$('#name').textContent,'Тетрадь смерти');
    assert.equal(next.$('#status').value,'completed');
    assert.equal(next.$('#favorite').getAttribute('aria-pressed'),'true');
    next.$('[data-list="planned"]').click();
    assert.equal(next.$('#catalog').childElementCount,0);
    next.$('[data-list="favorite"]').click();
    assert.equal(next.$('#catalog').childElementCount,1);
    next.w.confirm = () => false;
    next.$('#remove').click();
    assert.ok(data.ag_library_v1[1535]);
    next.w.confirm = () => true;
    next.$('#remove').click();
    await tick();
    assert.equal(Object.keys(data.ag_library_v1).length,0);
    assert.equal(data.ag_watch_history.length,1);
    assert.equal(data.ag_shared_progress['1535#1'].position,60);
});

test('Home: handle missing catalogue entry, updates from another tab and storage failures', async t => {
    const data = {ag_library_v1:{999999:{id:999999,ru:'<i>Редкость</i>',status:'planned'}}};
    const {w,$} = await setup(t,data,'#library');
    assert.equal($('#catalog b').textContent,'<i>Редкость</i>');
    assert.equal($('#catalog b i'),null);
    $('#catalog button').click();
    w.chrome.storage.local.set = async () => { throw new Error('quota'); };
    $('#favorite').click();
    await tick();
    assert.match($('#notice').textContent,/Не удалось/);
    assert.equal($('#favorite').getAttribute('aria-pressed'),'false');
    data.ag_library_v1 = {};
    w.changed({ag_library_v1:{}},'local');
    await tick();
    assert.equal($('#catalog').childElementCount,0);
});

test('Import: only new items selected, conflict requires opt-in, preserves favorites and progress', async t => {
    const data = {ag_library_v1:{1:{id:1,ru:'Один',favorite:true,status:'watching'}},ag_shared_progress:{'1#3':{position:47}}};
    const {w,$} = await setup(t,data,'#library');
    const calls = [];
    w.chrome.runtime.sendMessage = async msg => {
        calls.push(msg.action);
        if (msg.action === 'shiki_get_status') return {isLoggedIn:true,user:{id:5}};
        return {success:true,userId:5,fromCache:true,items:[{animeId:1,russian:'Один'},{animeId:2,name:'Two'},{animeId:2,name:'Two'}]};
    };
    $('#importToggle').click();
    $('#importStatus').value = 'completed';
    $('#checkList').click();
    await tick();
    assert.match($('#importNote').textContent,/копия/);
    assert.equal($('#importRows').childElementCount,2);
    assert.equal($('#importRows input').checked,false);
    assert.equal(data.ag_library_v1[2],undefined);
    $('#applyList').click();
    await tick();
    assert.equal(data.ag_library_v1[1].status,'watching');
    assert.equal(data.ag_library_v1[2].status,'completed');
    assert.equal($('#catalog').childElementCount,2);
    $('#checkList').click();
    await tick();
    assert.equal($('#applyList').disabled,true);
    $('#importRows input').click();
    $('#applyList').click();
    await tick();
    assert.equal(data.ag_library_v1[1].status,'completed');
    assert.equal(data.ag_library_v1[1].favorite,true);
    assert.equal(data.ag_shared_progress['1#3'].position,47);
    assert.ok(calls.every(c => ['shiki_get_status','get_shiki_watching_list','library_info'].includes(c)));
});

test('Import: reject account changes and skip records added after comparison', async t => {
    const data = {};
    const {w,$} = await setup(t,data,'#library');
    let owner = 5;
    w.chrome.runtime.sendMessage = async msg => msg.action === 'shiki_get_status' ?
        {isLoggedIn:!!owner,user:{id:owner}} : {success:true,userId:5,items:[{animeId:2,name:'Two'}]};
    $('#importToggle').click();
    $('#checkList').click();
    await tick();
    owner = 6;
    $('#applyList').click();
    await tick();
    assert.equal(data.ag_library_v1,undefined);
    assert.match($('#importNote').textContent,/не выполнен/);
    owner = 5;
    $('#checkList').click();
    await tick();
    await w.AgLibrary.change({id:2,ru:'Два'},{status:'watching'});
    $('#applyList').click();
    await tick();
    assert.equal(data.ag_library_v1[2].status,'watching');
    owner = null;
    $('#checkList').click();
    await tick();
    assert.match($('#importNote').textContent,/Войдите/);
});

test('Home: merge Overlord seasons by ID and keep library searches local',async t => {
    const {w,$} = await setup(t,{},'?q=Повелитель');
    let calls = 0;
    w.chrome.runtime.sendMessage = async msg => {
        calls++;
        assert.equal(msg.action,'home_search');
        assert.equal(msg.query,'Повелитель');
        return {success:true,items:[[' IV',48895,2022],['',29803,2015],[' III',37675,2018],[' II',35073,2018]]
            .map(([suffix,id,year])=>({id,year,ru:'Повелитель'+suffix,en:'Overlord'+suffix}))};
    };
    await new Promise(resolve=>setTimeout(resolve,500));
    const names = [...w.document.querySelectorAll('#catalog b')].map(b=>b.textContent);
    assert.deepEqual(names.slice(0,4),['Повелитель','Повелитель II','Повелитель III','Повелитель IV']);
    assert.equal(names.filter(n=>n==='Повелитель').length,1);
    w.location.hash = '#library';
    w.dispatchEvent(new w.Event('hashchange'));
    $('input').value='Повелитель';
    $('input').oninput();
    await new Promise(resolve=>setTimeout(resolve,500));
    assert.equal(calls,1);
});

test('Import: 1501 completed titles, resume failed batch without partial writes',async t=>{
    const data={};
    const {w,$}=await setup(t,data,'#library');
    let pages=0,first=0,failures=0;
    w.chrome.runtime.sendMessage=async m=>{
        if(m.action==='shiki_get_status') return {isLoggedIn:true,user:{id:5}};
        if(m.action==='get_shiki_watching_list'){
            assert.equal(m.status,'completed');
            assert.equal(m.importPage,++pages);
            const items=Array.from({length:pages===6?1:300},(_,i)=>({animeId:(pages-1)*300+i+1}));
            return {success:true,userId:5,items,more:pages<6};
        }
        assert.equal(m.action,'shiki_import_titles');
        if(m.ids[0]===1) first++;
        if(m.ids[0]===501 && failures++<2) throw Error('offline');
        return {success:true,userId:5,items:m.ids.map(animeId=>({animeId,name:'T'+animeId}))};
    };
    $('#importToggle').click();
    $('#importStatus').value='completed';
    await $('#checkList').onclick();
    assert.equal($('#checkList').textContent,'Продолжить загрузку');
    assert.equal(data.ag_library_v1,undefined);
    await $('#checkList').onclick();
    assert.equal(first,1);
    assert.equal(pages,6);
    assert.equal($('#importRows').childElementCount,1501);
    await $('#applyList').onclick();
    assert.equal(Object.keys(data.ag_library_v1).length,1501);
    assert.equal(data.ag_library_v1[1501].status,'completed');
});

test('Import: first page fallback, HTTP diagnostics and resume',async t=>{
    const {w,$}=await setup(t,{},'#library');
    const calls=[];
    let ready=false;
    w.chrome.runtime.sendMessage=async m=>{
        if(m.action==='shiki_get_status') return {isLoggedIn:true,user:{id:5}};
        calls.push(m.withTitles);
        if(m.withTitles) return {success:false,http:404};
        if(!ready) return {success:false,http:429};
        return {success:true,userId:5,items:[{animeId:15,russian:'Аниме 15'}]};
    };
    $('#importToggle').click();
    await $('#checkList').onclick();
    assert.deepEqual(calls,[true,false]);
    assert.match($('#importNote').textContent,/страница 1.*404.*429/);
    ready=true;
    await $('#checkList').onclick();
    assert.equal($('#importRows').childElementCount,1);
    assert.deepEqual(calls,[true,false,false]);
});

test('Import: повтор страницы запасным запросом — конец списка, а не ошибка',async t=>{
    const {w,$}=await setup(t,{},'#library');
    w.chrome.runtime.sendMessage=async m=>{
        if(m.action==='shiki_get_status') return {isLoggedIn:true,user:{id:5}};
        if(m.withTitles) return {success:false,http:500};
        // Ровно 300 тайтлов: по длине ответа не понять, что это уже всё
        return {success:true,userId:5,items:Array.from({length:300},(_,i)=>({animeId:i+1,name:'T'+i})),more:true};
    };
    $('#importToggle').click();
    await $('#checkList').onclick();
    assert.equal($('#importRows').childElementCount,300);
});

test('Library: removing titles keeps expanded results, filter and position across storage notifications',async t=>{
    const records={};
    for(let id=900001;id<=900050;id++) records[id]={id,ru:'Сериал '+id,status:'completed',updatedAt:id};
    const data={ag_library_v1:records};
    const {w,$}=await setup(t,data,'#library');
    w.confirm=()=>true;
    const list=$('#catalog');
    $('[data-list="completed"]').click();
    $('input').value='сериал';
    $('input').oninput();
    $('#more').click();
    $('#more').click();
    assert.equal(list.childElementCount,36);
    w.scrollY=1800;
    w.scrollTo=(_,y)=>{ w.scrollY=y; };
    const replace=list.replaceChildren.bind(list);
    list.replaceChildren=(...nodes)=>{ replace(...nodes); w.scrollY=0; };
    for(let i=0;i<3;i++){
        const next=list.children[27].querySelector('b').textContent;
        list.children[26].click();
        $('#remove').click();
        await tick();
        w.changed({ag_library_v1:{}},'local');
        await tick();
        assert.equal(list.childElementCount,36);
        assert.equal(w.scrollY,1800);
        assert.equal(list.children[26].querySelector('b').textContent,next);
        assert.equal($('input').value,'сериал');
        assert.equal($('[data-list="completed"]').getAttribute('aria-pressed'),'true');
    }
    $('#more').click();
    assert.equal(list.childElementCount,47);
    assert.equal($('#more').hidden,true);
    list.lastElementChild.click();
    $('#remove').click();
    await tick();
    assert.equal(list.childElementCount,46);
    $('[data-list="all"]').click();
    assert.equal(list.childElementCount,12);
});

test('Formats: combine list, kind, title and favorite without losing selection',async t=>{
    const records={};
    ['TV','movie','ova','special','tv_special','ona','music',''].forEach((kind,i)=>{
        const id=910000+i;
        records[id]={id,ru:'Тайтл '+i,kind,status:i===1?'planned':'completed',favorite:i===3};
    });
    records[1535]={id:1535,ru:'Тетрадь смерти',status:'completed'};
    const {w,$}=await setup(t,{ag_library_v1:records},'#library');
    const pick=k=>$('[data-format="'+k+'"]').click();
    const size=()=>$('#catalog').childElementCount;
    for (const [k,n] of Object.entries({all:9,tv:2,movie:1,ova:1,special:2,ona:1,other:1,unknown:1})) {
        pick(k);
        assert.equal(size(),n,k);
    }
    pick('movie');
    $('[data-list="completed"]').click();
    assert.equal(size(),0);
    pick('special');
    assert.equal(size(),2);
    $('input').value='Тайтл 4';
    $('input').oninput();
    assert.equal(size(),1);
    $('input').value='';
    $('input').oninput();
    $('[data-list="favorite"]').click();
    assert.equal(size(),1);
    assert.equal($('#catalog b').textContent,'Тайтл 3');
    w.confirm=()=>true;
    $('#catalog button').click();
    $('#remove').click();
    await tick();
    assert.equal(size(),0);
    assert.equal($('[data-format="special"]').getAttribute('aria-pressed'),'true');
});

test('Formats: enrich older entries in batches, resume and preserve concurrent edits',async t=>{
    const records={};
    for(let id=920000;id<920052;id++)records[id]={id,ru:'Тайтл '+id,status:'completed',updatedAt:10};
    const data={ag_library_v1:records};
    const {w,$}=await setup(t,data,'#library');
    const sizes=[];
    w.chrome.runtime.sendMessage=async m=>{
        sizes.push(m.ids.length);
        if(sizes.length===2){
            delete records[920001];
            records[920000].favorite=true;
            return {success:false};
        }
        return {success:true,items:m.ids.map(id=>({id,kind:'movie'}))};
    };
    await $('#getFormats').onclick();
    assert.equal(data.ag_library_v1[920001],undefined);
    assert.equal(data.ag_library_v1[920000].favorite,true);
    assert.equal(data.ag_library_v1[920000].updatedAt,10);
    assert.equal($('#formatTools').hidden,false);
    await $('#getFormats').onclick();
    assert.deepEqual(sizes,[50,2,2]);
    assert.equal($('#formatTools').hidden,true);
    assert.match($('[data-format="movie"]').textContent,/51$/);
    w.chrome.runtime.sendMessage=async()=>({isLoggedIn:true,user:{id:5}});
    await w.AgLibrary.importList([{item:{animeId:999901,name:'OVA',kind:'ova'},before:null}],'planned',5);
    assert.equal(data.ag_library_v1[999901].kind,'ova');
});

test('Home: history opens exact season or offers search when ID is missing',async t=>{
    const data={ag_watch_history:[{id:999001,russian:'Сезон 2',url:'https://animego.me/anime/second'},{russian:'Без ID'}]};
    const {$}=await setup(t,data);
    $('#lastLibrary').click();
    assert.equal($('#name').textContent,'Сезон 2');
    $('#save').click();
    await tick();
    assert.equal(data.ag_library_v1[999001].status,'planned');
    assert.match($('#lastLibrary').textContent,/Запланировано/);
    $('#recent .history-library').click();
    assert.equal($('input').value,'Без ID');
    assert.equal(Object.keys(data.ag_library_v1).length,1);
});

test('Home: switch recommendation sources, cycle without hiding and select films',async t=>{
    const data={ag_watch_history:[{id:1535,russian:'Тетрадь смерти'}],
        ag_library_v1:{29803:{id:29803,ru:'Повелитель',status:'completed',favorite:true}}};
    const {w,$}=await setup(t,data);
    const names=()=>[...w.document.querySelectorAll('#personal b')].map(n=>n.textContent);
    const select=(selector,value)=>{ $(selector).value=value; $(selector).onchange(); };
    select('#basedOn','history');
    assert.match($('#personal small').textContent,/Тетрадь смерти/);
    const before=names();
    assert.equal(before.length,6);
    $('#nextPicks').click();
    assert.ok(names().every(n=>!before.includes(n)));
    assert.equal(data.ag_home_hidden_v1,undefined);
    select('#basedOn','favorite');
    assert.match($('#personal small').textContent,/Повелитель/);
    select('#pickKind','movie');
    const movies=new Set(JSON.parse(read('../pick/catalog.json')).items.filter(row=>row[3]==='movie').map(row=>row[1]||row[2]));
    assert.ok(names().length>0 && names().every(name=>movies.has(name)));
    await w.AgLibrary.change({id:29803,ru:'Повелитель'},{favorite:false});
    await tick();
    assert.equal(names().length,0);
    assert.equal($('#personal').hidden,false);
    select('#basedOn','history');
    assert.ok(names().length>0);
});

test('Library: 1501 records, keep unaffected cards and defer recommendations until Home',async t=>{
    const data={ag_library_v1:{}};
    for(let id=910001;id<=911501;id++)data.ag_library_v1[id]={id,ru:'Сериал '+id,kind:'tv',status:'completed',updatedAt:id};
    const {w,$}=await setup(t,data,'#library');
    w.confirm=()=>true;
    let computations=0;
    w.AgPick.personal=()=>{computations++;return [];};
    for(let i=0;i<9;i++)$('#more').click();
    const grid=$('#catalog');
    const before=new Set(grid.children);
    grid.children[75].click();
    $('#remove').click();
    await tick();
    assert.equal([...grid.children].filter(n=>before.has(n)).length,119);
    assert.equal(grid.childElementCount,120);
    assert.equal(computations,0);
    $('input').value='Сериал 911501';
    $('input').oninput();
    assert.equal(grid.childElementCount,1);
    assert.equal(grid.firstElementChild.dataset.id,'911501');
    w.location.hash='';
    w.dispatchEvent(new w.Event('hashchange'));
    assert.equal(computations,1);
});

test('Home: old batch timestamps prefer a resumable episode, newer completion still wins',async t=>{
    const ts=Date.now();
    const data={ag_watch_history:[{id:12,russian:'Сезон',url:'https://animego.me/anime/12'}],
        ag_shared_progress:{'12#2':{ts,position:0},'12#3':{ts,position:179}}};
    const {w,$}=await setup(t,data);
    assert.match($('#meta').textContent,/Серия 3 .*2:59/);
    data.ag_shared_progress['12#4']={ts:ts+1,position:0};
    w.changed({ag_shared_progress:{}},'local');
    await tick();
    assert.equal($('#meta').textContent,'AnimeGO');
});

test('Home: separate headings, labels, natural sorting and resetting filters',async t=>{
    const data={ag_watch_history:[{id:2,russian:'Длинное название '.repeat(14)}],ag_library_v1:{}};
    for(let i=1;i<=15;i++)data.ag_library_v1[930000+i]={id:930000+i,ru:'Сезон '+i,year:2010+i,kind:'tv',favorite:i===7,status:'completed',updatedAt:i};
    const {w,$}=await setup(t,data);
    assert.equal($('#library h1').textContent,'Моя библиотека');
    assert.equal($('#start h1').textContent,data.ag_watch_history[0].russian);
    assert.ok($('#catalog .format-label'));
    w.location.hash='#library';
    w.dispatchEvent(new w.Event('hashchange'));
    assert.equal($('#shownCount').textContent,'Показано 12 из 15');
    $('#more').click();
    assert.equal($('#toTop').hidden,false);
    const sort=k=>{ $('#sortShelf').value=k; $('#sortShelf').onchange(); };
    sort('name');
    assert.equal($('#catalog').children[1].title,'Сезон 2');
    assert.equal($('#catalog').children.length,15);
    sort('favorite');
    assert.equal($('#catalog b').textContent,'Сезон 7');
    sort('year');
    assert.equal($('#catalog b').textContent,'Сезон 15');
    $('[data-format="movie"]').click();
    assert.equal($('#catalog').childElementCount,0);
    $('#clearFilters').click();
    assert.equal($('#catalog').childElementCount,12);
    assert.equal($('#clearFilters').hidden,true);
    assert.equal($('#sortShelf').value,'year');
});

test('Import controls keep conflicting statuses opt-in and count hidden choices',async t=>{
    const data={ag_library_v1:{1:{id:1,ru:'Один',status:'watching'}}};
    const {w,$}=await setup(t,data,'#library');
    w.chrome.runtime.sendMessage=async msg=>msg.action==='shiki_get_status'?{isLoggedIn:true,user:{id:5}}:
        {success:true,userId:5,items:[{animeId:1,name:'One'},{animeId:2,name:'Two',year:2019}]};
    $('#importToggle').click();
    $('#importStatus').value='completed';
    await $('#checkList').onclick();
    $('#showConflicts').click();
    assert.equal($('#importRows').lastElementChild.hidden,true);
    assert.match($('#applyList').textContent,/скрыто 1/);
    $('#selectNone').click();
    assert.equal($('#applyList').disabled,true);
    $('#importRows input').click();
    $('#onlyNew').click();
    assert.equal($('#importRows input').checked,false);
    await $('#applyList').onclick();
    assert.equal(data.ag_library_v1[1].status,'watching');
    assert.equal(data.ag_library_v1[2].status,'completed');
    assert.equal($('#importTools').hidden,true);
    assert.equal(data.ag_library_v1[2].year,2019);
});

test('Home: browse franchise on demand, switch season by ID and save independently',async t => {
    const data = {ag_library_v1:{29803:{id:29803,ru:'Повелитель',status:'completed'}}};
    const {w,$} = await setup(t,data,'?anime=29803');
    const calls = [];
    w.chrome.runtime.sendMessage = async msg => {
        calls.push(msg);
        if (msg.action !== 'get_franchise') return {results:[]};
        return {franchise:{nodes:[
            {id:48895,name:'Повелитель IV',year:2022,kind:'TV Сериал'},
            {id:29803,name:'Повелитель',year:2015},
            {id:35073,name:'Повелитель II',year:2018,kind:'TV Сериал'},
            {id:35073,name:'Дубль'}, {id:-1,name:'Неверный'}
        ]}};
    };
    const panel = $('#franchise');
    panel.open = true;
    panel.dispatchEvent(new w.Event('toggle'));
    await tick();
    assert.equal(calls[0].id,29803);
    assert.equal($('#parts').childElementCount,3);
    assert.equal($('#parts small').textContent,'Просмотрено');
    assert.match($('#parts button:nth-child(2)').textContent,/Повелитель II.*2018.*Сериал/);
    $('#parts button:last-child').click();
    await tick();
    assert.equal(calls.at(-1).shikimoriId,48895);
    assert.equal($('#name').textContent,'Повелитель IV');
    assert.equal(panel.open,false);
    $('#save').click();
    await tick();
    assert.equal(data.ag_library_v1[48895].kind,'tv');
    assert.equal(data.ag_library_v1[29803].status,'completed');
    assert.equal($('#parts [aria-current=true] small').textContent,'Запланировано');
    panel.open = true;
    panel.dispatchEvent(new w.Event('toggle'));
    assert.equal(calls.filter(c=>c.action==='get_franchise').length,1);
});

test('Home: franchise retry and late responses leave a new title untouched',async t => {
    const {w,$} = await setup(t,{},'?anime=1535');
    let finish;
    w.chrome.runtime.sendMessage = async () => ({reason:'error',franchise:null});
    $('#franchise').open = true;
    $('#franchise').dispatchEvent(new w.Event('toggle'));
    await tick();
    w.chrome.runtime.sendMessage = msg => msg.action==='get_franchise' ?
        new Promise(resolve=>{finish=resolve;}) : Promise.resolve({results:[]});
    $('#partsNote button').click();
    $('#catalog .tile:nth-child(2)').click();
    finish({franchise:{nodes:[{id:222,name:'Устаревшее'}]}});
    await tick();
    assert.equal($('#parts').childElementCount,0);
    assert.equal($('#partsNote').textContent,'');
});

test('Home: подробная карточка из библиотеки, кадры, клавиатура и кэш по ID',async t=>{
    const {w,$} = await setup(t,{ag_library_v1:{48895:{id:48895,ru:'Повелитель IV',status:'watching'}}},'#library');
    let calls=0;
    w.chrome.runtime.sendMessage=async m=>{
        if(m.action!=='get_anime_card') return {results:[{url:'https://animego.me/anime/overlord'}]};
        calls++;
        assert.equal(m.deferFranchise,true);
        return {anime:{id:m.id,name:'Overlord IV',kindLabel:'Сериал',year:2022,status:'ongoing',
            score:'8.2',studio:'Madhouse',episodes:13,aired:10,duration:24,genres:['Экшен','Фэнтези'],
            description:'Описание <b>текст</b>',poster:'https://shikimori.io/x.jpg',
            screenshots:Array.from({length:7},(_,i)=>({full:'https://shikimori.io/'+i+'.jpg',thumb:'https://shikimori.io/s'+i+'.jpg'}))}};
    };
    $('#catalog button').click();
    await tick();
    assert.equal($('#original').textContent,'Overlord IV');
    assert.match($('#facts').textContent,/8.2.*10 из 13.*24 мин.*Madhouse/);
    assert.equal($('#genres').children.length,2);
    assert.equal($('#description b'),null);
    assert.match($('#description').textContent,/Описание/);
    assert.equal($('#status').value,'watching');
    assert.ok($('#sources a'));
    assert.equal($('#stills').childElementCount,4);
    assert.equal($('#stills button:last-child').dataset.extra,'+3');
    $('#stills button').click();
    const key = key=>w.document.dispatchEvent(new w.KeyboardEvent('keydown',{key,cancelable:true,bubbles:true}));
    assert.equal($('.home__viewer-count').textContent,'1 / 7');
    key('ArrowLeft');
    assert.equal($('.home__viewer-count').textContent,'7 / 7');
    key('ArrowRight');
    key('Escape');
    assert.ok($('.home__viewer').hidden);
    assert.equal(w.document.activeElement,$('#stills button'));
    $('#catalog button').click();
    await tick();
    assert.equal(calls,1);
});

test('Home: медленный ответ не меняет следующую карточку, сбой можно повторить',async t=>{
    const {w,$}=await setup(t);
    let resolveFirst,attempt=0;
    w.chrome.runtime.sendMessage=async m=>{
        if(m.action!=='get_anime_card') return {results:[]};
        attempt++;
        if(attempt===1) return new Promise(resolve=>{resolveFirst=()=>resolve({anime:{id:m.id,description:'Старое описание'}});});
        if(attempt===2) throw new Error('offline');
        return {anime:{id:m.id,description:'Новое описание',screenshots:[]}};
    };
    $('#catalog button').click();
    $('#catalog button:nth-child(2)').click();
    await tick();
    assert.ok($('#infoState button'));
    assert.equal($('#save').hidden,false);
    $('#infoState button').click();
    await tick();
    resolveFirst();
    await tick();
    assert.equal($('#description').textContent,'Новое описание');
    assert.equal($('#frames').hidden,true);
    assert.equal($('#infoState').hidden,true);
});

test('Home: все стили и обе темы переключаются без закрытия карточки',async t=>{
    const {w,$}=await setup(t,{ag_settings:{look:{style:'manga',theme:'auto'}}});
    assert.equal($('html').dataset.look,'manga');
    assert.equal($('html').dataset.theme,'light');
    $('#catalog button').click();
    const name=$('#name').textContent;
    for(const {id:style} of w.AgLook.STYLES) {
        for(const theme of ['light','dark']) {
            w.changed({ag_settings:{newValue:{look:{style,theme}}}},'local');
            assert.equal($('html').dataset.look,style);
            assert.equal($('html').dataset.theme,theme);
            assert.ok($('dialog').open);
            assert.equal($('#name').textContent,name);
        }
    }
    await tick();
});

test('Home: стиль меняет заголовки, места нумеруются только у «Популярного»', async t => {
    const {w,$} = await setup(t);
    assert.equal($('#title').textContent,'Популярное');
    assert.ok($('#catalog').hasAttribute('data-ranked'));
    w.document.documentElement.dataset.look = 'arcade';
    w.document.dispatchEvent(new w.CustomEvent('ag-look'));
    assert.equal($('#title').textContent,'Таблица рекордов');
    assert.equal($('#recent h2').textContent,'Сохранения');
    w.document.documentElement.dataset.look = 'classic';
    w.document.dispatchEvent(new w.CustomEvent('ag-look'));
    assert.equal($('#title').textContent,'Популярное');
    $('header input[type=search]').value = 'тетрадь';
    $('header input[type=search]').dispatchEvent(new w.Event('input',{bubbles:true}));
    await new Promise(resolve => setTimeout(resolve,400));
    assert.ok(!$('#catalog').hasAttribute('data-ranked'));
    w.document.documentElement.dataset.look = 'arcade';
    w.document.dispatchEvent(new w.CustomEvent('ag-look'));
    assert.notEqual($('#title').textContent,'Таблица рекордов');
});

test('Home: все плитки, сайты, музыка из открытой серии, озвучки и помощь',async t=>{
    const data={ag_settings:{},ag_voice_watches_v1:[{russian:'Тайтл',ep:2,voice:'Тест',key:'key'}],ag_watch_history:[{id:1,russian:'Из истории'}]};
    const {w,$}=await setup(t,data);
    const panel=$('#hub');
    panel.showModal=()=>{panel.open=true;};
    panel.close=()=>{panel.open=false;panel.onclose();};
    const open=async name=>{
        w.document.querySelector('[data-hub="'+name+'"]').click();
        await tick();await tick();
        assert.equal(panel.dataset.mode,name);
        assert.equal($('#hubError').textContent,'');
    };
    w.chrome.tabs={query:async()=>[{id:8,url:'https://animego.me/anime/7'}],
        sendMessage:async()=>({title:'Открытый тайтл',episode:'7'}),reload:async()=>{}};
    assert.equal($('nav #homeClips').getAttribute('href'),'../moments/index.html');
    await open('music');
    assert.equal($('.hub-music input').value,'Открытый тайтл');
    assert.equal($('.hub-music input[type=number]').value,'7');
    assert.equal($('#hub select').options.length,2);
    assert.equal(w.document.querySelectorAll('#hub a[href^="https://www.youtube.com/"]').length,2);
    await open('sites');
    const button=$('.hub-sites button');
    assert.equal(button.getAttribute('aria-checked'),'true');
    button.click();await tick();
    assert.equal(button.getAttribute('aria-checked'),'false');
    assert.equal(data.ag_settings.sites_enabled[w.AgSites.list[0].id],false);
    await open('voices');
    assert.match($('#hubBody').textContent,/Тайтл/);
    await open('help');
    assert.ok($('#hubBody a[href$="#support"]'));
    await open('shiki');
    assert.equal($('#hub iframe').getAttribute('src'),'../popup/popup.html?panel=shiki');
    $('#hubClose').click();
    assert.equal($('#hub iframe'),null);
    $('#homeToggle').click();await tick();
    assert.equal(data.ag_settings.global_enabled,false);
});

test('Home: вся история открывается и сворачивается',async t=>{
    const {$}=await setup(t,{ag_watch_history:Array.from({length:8},(_,i)=>({id:i+1,russian:'Тайтл '+i}))});
    assert.equal($('#historyGrid').children.length,4);
    $('#historyMore').click();
    assert.equal($('#historyGrid').children.length,7);
    assert.match($('#historyGrid').textContent,/Тайтл 7/);
    $('#historyMore').click();
    assert.equal($('#historyGrid').children.length,4);
});

test('Home: размер заголовка адаптируется к названию без потери текста',async t=>{
    const data={ag_watch_history:[{id:1,russian:'Одолженная мной магия будет принудительно возвращена'}]};
    const {$,w}=await setup(t,data);
    const heading=$('#start h1');
    assert.equal(heading.dataset.length,'long');
    assert.equal(heading.textContent,data.ag_watch_history[0].russian);
    for(const [russian,size] of [['Название '.repeat(12).trim(),'extended'],['Твоё имя','short']]){
        data.ag_watch_history=[{id:1,russian}];
        w.changed({ag_watch_history:{newValue:data.ag_watch_history}},'local');
        await tick();
        assert.equal(heading.dataset.length,size);
        assert.equal(heading.textContent,russian);
    }
});

test('Библиотека: чистка пачкой — выбор, диапазон, весь список, смена статуса и удаление',async t => {
    const records = {};
    for (let id=900001;id<=900020;id++) records[id]={id,ru:'Тайтл '+id,kind:id%2 ? 'tv' : 'special',status:'completed',updatedAt:id};
    const data = {ag_library_v1:records,shiki_user:{id:1},ag_library_sync_v1:{owner:1,push:true,at:1,base:{}}};
    const sent = [];
    const {w,$} = await setup(t,data,'#library',m => { sent.push(m); });
    await settle();
    const tile = i => $('#catalog').children[i];
    const shift = {shiftKey:true,bubbles:true,cancelable:true};
    $('#pickMany').click();
    tile(0).click();
    assert.ok(!$('dialog').open,'карточка в режиме выбора не открывается');
    tile(3).dispatchEvent(new w.MouseEvent('click',shift));
    assert.equal($('#pickCount').textContent,'Выбрано: 4');
    $('#pickStatus').value = 'planned';
    $('#pickStatus').onchange({target:$('#pickStatus')});
    await settle();
    assert.equal(Object.values(data.ag_library_v1).filter(r => r.status === 'planned').length,4);
    assert.equal(sent.find(m => m.action === 'library_changed').ids.length,4);

    $('[data-format="special"]').click();
    $('#pickAll').click();
    assert.equal($('#pickCount').textContent,'Выбрано: 10');
    let question = '';
    w.confirm = text => { question = text; return true; };
    $('#pickRemove').click();
    await settle();
    assert.match(question,/10 тайтлов из библиотеки и из вашего списка Shikimori/);
    assert.equal(Object.keys(data.ag_library_v1).length,10);
    assert.equal(sent.find(m => m.action === 'library_removed').records.length,10);
    $('#pickDone').click();
    $('[data-format="all"]').click();
    tile(0).click();
    assert.equal($('dialog').open,true);
});

test('Библиотека: сортировка в обе стороны, неизвестное в конце, выбор запоминается',async t => {
    const row = (id,year,updatedAt) => ({id,ru:'Тайтл '+id,year,kind:'tv',status:'completed',updatedAt});
    const data = {ag_library_v1:{900001:row(900001,2001,3),900002:row(900002,null,2),900003:row(900003,2015,1)},
        ag_title_info_v1:{900001:{ts:Date.now(),score:7.1,eps:12,genres:[]},900002:{ts:Date.now(),score:0,eps:0,genres:[]},900003:{ts:Date.now(),score:8.4,eps:3,genres:[]}},
        ag_library_sync_v1:{scores:{900001:10,900003:4}}};
    const page = await setup(t,data,'#library');
    await settle();
    const ids = ({$}) => [...$('#catalog').children].map(n => Number(n.dataset.id) - 900000).join('');
    const {$} = page;
    const sort = k => { $('#sortShelf').value = k; $('#sortShelf').onchange(); };
    const seen = {};
    for (const key of ['recent','name','year','score','mine','eps']) {
        sort(key);
        seen[key] = [ids(page)];
        $('#sortDir').click();
        seen[key].push(ids(page));
    }
    assert.deepEqual(seen,{recent:['123','321'],name:['123','321'],year:['312','132'],score:['312','132'],mine:['132','312'],eps:['132','312']});
    sort('score');
    assert.match($('#sortDir').title,/^Сначала низкий/);
    assert.match($('#catalog small').textContent,/★ 7\.10/);
    await settle();
    const again = await setup(t,data,'#library');
    await settle();
    assert.equal(again.$('#sortShelf').value,'score');
    assert.equal(ids(again),'132');
});

test('Библиотека: фильтры по жанрам, годам, рейтингу и своей оценке',async t => {
    const info = (score,year,...genres) => ({ts:Date.now(),score,year,eps:12,genres});
    const row = id => ({id,ru:'Тайтл '+id,kind:'tv',status:id === 900004 ? 'planned' : 'completed',updatedAt:id});
    const data = {ag_library_v1:Object.fromEntries([1,2,3,4].map(i => [900000+i,row(900000+i)])),
        ag_title_info_v1:{900001:info(9.1,1999,'Драма','Космос'),900002:info(7.5,2010,'Драма'),900003:info(5.2,2020,'Комедия'),900004:info(8.2,2021,'Комедия','Драма')},
        ag_library_sync_v1:{scores:{900001:10}}};
    const {$} = await setup(t,data,'#library');
    await settle();
    const ids = () => [...$('#catalog').children].map(n => Number(n.dataset.id) - 900000).sort().join('');
    const genre = name => $('[data-genre="'+name+'"]').click();
    const set = (id,value) => { $('#'+id).value = value; $('#'+id).oninput(); };
    $('#filterToggle').click();
    genre('Драма');
    assert.equal(ids(),'124');
    assert.match($('[data-list="completed"]').textContent,/2$/,'счётчики списков учитывают фильтры');
    genre('Комедия');
    assert.equal(ids(),'4');
    genre('Комедия');
    assert.equal(ids(),'12','второе нажатие исключает жанр');
    assert.equal($('#filterToggle').textContent,'Фильтры · 2');
    $('#clearFilters').click();
    assert.equal(ids(),'1234');
    set('yearFrom','2010'); set('yearTo','2020');
    assert.equal(ids(),'23');
    $('#clearFilters').click();
    set('minScore','8');
    assert.equal(ids(),'14');
    set('minScore','-6');
    assert.equal(ids(),'3');
    set('minScore',''); set('myScore','9');
    assert.equal(ids(),'1');
    set('myScore','none');
    assert.equal(ids(),'234');
});

test('Home: редкое спрятано в меню, пустые списки и лишние заголовки не показаны',async t => {
    const row = (id,status,kind) => ({id,ru:'Тайтл '+id,year:2010,kind,status,updatedAt:id});
    const data = {ag_library_v1:{900001:row(900001,'completed','tv'),900002:row(900002,'watching','movie')}};
    const {w,$} = await setup(t,data,'#library');
    await settle();
    const shown = [...w.document.querySelectorAll('#filters button')].filter(b => !b.hidden).map(b => b.dataset.list);
    assert.deepEqual(shown,['all','watching','completed']);
    assert.equal($('#shelfCount').textContent,'2');
    assert.equal($('.results-head').hidden,true);
    assert.deepEqual([...w.document.querySelectorAll('#catalog small')].map(x => x.textContent),['Фильм · 2010 · Смотрю','2010']);
    $('[data-format="movie"]').click();
    assert.equal($('.results-head').hidden,false);
    assert.equal($('#title').textContent,'Найдено · 1');
    assert.equal($('#filterToggle').textContent,'Фильтры · 1');

    const list = $('#shelfMenuList'), press = (sel,key) => $(sel).dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true}));
    $('#shelfMenu').click();
    assert.equal(list.hidden,false);
    press('#pickMany','Escape');
    assert.equal(list.hidden,true);
    $('#shelfMenu').click();
    $('#homeMenu').click();
    assert.equal(list.hidden,true,'открыто только одно меню');
    assert.equal($('#homeMenuList').hidden,false);
    $('#title').click();
    assert.equal($('#homeMenuList').hidden,true);
    $('#shelfMenu').click();
    $('#pickMany').click();
    assert.equal(list.hidden,true);
    assert.equal($('#pickBar').hidden,false);
});
