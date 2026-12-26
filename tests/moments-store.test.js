const test = require('node:test');
const assert = require('node:assert/strict');
require('../moments/store');
const store = globalThis.MomentStore;
function folder() {
    const files = new Map(), dirs = new Map();
    function lookup(map,name,opts,make) {
        if (!map.has(name)) {
            if (!opts?.create) throw new DOMException('Missing','NotFoundError');
            map.set(name,make());
        }
        return map.get(name);
    }
    return {
        kind:'directory',dirs,files,values:()=>dirs.values(),
        getDirectoryHandle:(name,opts)=>lookup(dirs,name,opts,folder),
        getFileHandle:(name,opts)=>lookup(files,name,opts,()=>{
            let data;
            return {getFile:()=>data,createWritable:()=>({write:b=>{data=b;},close:()=>{}})};
        })
    };
}
const m = {version:1,id:crypto.randomUUID(),title:'Название',episode:'7',start:750,end:780,bytes:5,created:123};
const video = new Blob(['video']);
test('Папка восстанавливается без внутреннего индекса и после переименования',async()=>{
    const dir = folder();
    await store.save({mode:'folder',dir},m,video);
    const copy = folder();
    copy.dirs.set('Другое имя',[...dir.dirs.values()][0]);
    const {rows} = await store.scan(copy);
    assert.deepEqual(rows[0].m,m);
    assert.equal(await rows[0].file.getFile().text(),'video');
    await assert.rejects(store.save({mode:'folder',dir},m,video),/Duplicate/);
});
test('Повторяющиеся и повреждённые записи не мешают открыть коллекцию',async()=>{
    const dir = folder();
    await store.save({mode:'folder',dir},m,video);
    const item = [...dir.dirs.values()][0];
    dir.dirs.set('duplicate',item);
    dir.dirs.set('other',folder());
    const result = await store.scan(dir);
    assert.equal(result.rows.length,1);
    assert.equal(result.skipped,2);
    item.files.delete('clip.mp4');
    assert.equal((await store.scan(dir)).rows.length,0);
});
test('Неполное видео и неизвестная версия не сохраняются',async()=>{
    const dir = folder();
    await assert.rejects(store.save({dir},m,new Blob()));
    await assert.rejects(store.save({dir},{...m,version:2},video));
    assert.equal(dir.dirs.size,0);
});

test('Название и избранное переживают переподключение без перезаписи MP4',async()=>{
    const dir = folder();
    await store.save({dir},m,video);
    const row = (await store.scan(dir)).rows[0];
    await store.update(row,{favorite:true});
    await store.update(row,{caption:'  Встреча  '});
    const fresh = (await store.scan(dir)).rows[0];
    assert.equal(fresh.m.caption,'Встреча');
    assert.equal(fresh.m.favorite,true);
    assert.equal(fresh.m.title,m.title);
    assert.equal(await fresh.file.getFile(),video);
    await store.update(fresh,{caption:'',favorite:false});
    assert.equal((await store.scan(dir)).rows[0].m.caption,'');
});

test('Большая папка: ограничение параллельных чтений, посторонние каталоги, повторы',async()=>{
    const root=folder();
    let active=0, peak=0;
    for(let i=0;i<301;i++){
        const dir=folder();
        const info={...m,id:crypto.randomUUID()};
        dir.files.set('moment.json',{getFile:async()=>{
            active++;
            peak=Math.max(peak,active);
            await new Promise(resolve=>setImmediate(resolve));
            active--;
            return new Blob([JSON.stringify(info)]);
        }});
        dir.files.set('clip.mp4',{getFile:async()=>video});
        root.dirs.set(i,dir);
    }
    root.dirs.set('other',{...folder(),name:'Документы'});
    root.dirs.set('duplicate',root.dirs.get(0));
    const result=await store.scan(root);
    assert.equal(result.rows.length,301);
    assert.equal(result.rows[0].dir,root.dirs.get(0));
    assert.equal(result.skipped,1);
    assert.equal(peak,8);
});

const shot = {version:1,kind:'shot',id:crypto.randomUUID(),title:'Название',episode:'7',start:754.6,end:754.6,bytes:3,created:124,site:'animego'};
const picture = new Blob(['PNG']);
test('Скриншот лежит в папке как клип, только картинкой, и находится после переподключения',async()=>{
    const dir = folder();
    await store.save({mode:'folder',dir},shot,picture);
    const item = [...dir.dirs.values()][0];
    assert.deepEqual([...item.files.keys()].sort(),['moment.json','shot.png']);
    const {rows} = await store.scan(dir);
    assert.deepEqual(rows[0].m,shot);
    assert.equal(await rows[0].file.getFile().text(),'PNG');
    await store.update(rows[0],{favorite:true,caption:'Кадр с лисой'});
    assert.equal((await store.scan(dir)).rows[0].m.caption,'Кадр с лисой');
});
test('У скриншота нет длины, а клип без длины по-прежнему ошибка',()=>{
    assert.equal(store.validate(shot),shot);
    assert.throws(()=>store.validate({...shot,end:760}));
    assert.throws(()=>store.validate({...m,end:m.start}));
});
test('На полосе серии скриншот отмечен своим временем',()=>{
    const identity={site:'animego',title:'Название',episode:'7'};
    assert.deepEqual(store.matching([shot,{...m,site:'animego'}],identity),
        [{start:750,end:780},{start:754.6,end:754.6,kind:'shot'}]);
});

async function library(t,{source,clipboard=true}){
    const {JSDOM}=require('jsdom');
    const {read}=require('./helpers');
    const w=new JSDOM(read('moments/index.html'),{runScripts:'outside-only',url:'https://extension.test/moments/index.html'}).window;
    t.after(()=>w.close());
    const rows=[{...m,bytes:5,source,voice:'Студия Банда',season:'2'}];
    const copied=[],asked=[];
    w.IntersectionObserver=class {disconnect(){} observe(){} unobserve(){}};
    w.chrome={storage:{local:{get:async()=>({})}}};
    w.prompt=(...args)=>asked.push(args[1]);
    Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async text=>{if(!clipboard)throw new Error('blocked');copied.push(text);}}});
    w.MomentStore={get:async()=>({mode:'local'}),localList:async()=>rows,fileOf:store.fileOf};
    w.eval(read('modules/shared/moment-link.js'));
    w.eval(read('moments/page.js'));
    await new Promise(r=>setTimeout(r,20));
    w.document.querySelector('.tile .share').click();
    await new Promise(r=>setTimeout(r,20));
    return {w,copied,asked,note:()=>w.document.getElementById('note').textContent};
}
test('«Поделиться» копирует ссылку на момент: серия, отрезок и озвучка после #',async t=>{
    const env=await library(t,{source:'https://animego.me/anime/test-2221'});
    const url=new URL(env.copied[0]);
    assert.equal(url.origin+url.pathname,'https://animego.me/anime/test-2221');
    require('../modules/shared/moment-link');
    assert.deepEqual(globalThis.AgMomentLink.parse(env.copied[0]),{episode:'7',time:750,end:780,season:'2',voice:'Студия Банда'});
    assert.match(env.note(),/Ссылка скопирована/);
});
test('Буфер закрыт: ссылку можно скопировать вручную, а без адреса страницы об этом сказано',async t=>{
    const blocked=await library(t,{source:'https://animego.me/anime/test-2221',clipboard:false});
    assert.match(blocked.asked[0],/#animeplus=1/);
    const none=await library(t,{source:undefined});
    assert.equal(none.copied.length,0);
    assert.match(none.note(),/нет адреса страницы/);
});
test('Ссылка на момент: скриншот отмечен одним временем, чужие и кривые адреса не принимаются',()=>{
    require('../modules/shared/moment-link');
    const {make,parse}=globalThis.AgMomentLink;
    const link=make({...shot,source:'https://jut-su.net/x.html'});
    assert.deepEqual(parse(link),{episode:'7',time:754.6,end:754.6,season:'',voice:''});
    const base='https://jut-su.net/x.html#';
    for(const hash of ['','top','ep=1&t=5','animeplus=1&t=5','animeplus=1&ep=1','animeplus=1&ep=1&t=abc',
        'animeplus=1&ep=1&t=-5','animeplus=1&ep=1&t=5-500','animeplus=1&ep=1&t=50-40','animeplus=1&ep=<b>&t=5']) {
        assert.equal(parse(base+hash),null,hash);
    }
    assert.equal(parse('не адрес'),null);
});

