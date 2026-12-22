const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const {read} = require('./helpers');
require('../moments/store');
const store = globalThis.MomentStore;

// Real files under a unique test root. Browser picker permissions are tested separately.
function folder(root,stats) {
    return {
        kind:'directory',
        name:path.basename(root),
        async removeEntry(name,options){
            assert.ok(!options?.recursive);
            assert.equal(path.basename(name),name);
            const p=path.join(root,name);
            if((await fs.stat(p)).isDirectory())await fs.rmdir(p);
            else await fs.unlink(p);
        },
        isSameEntry: other=>other.path===root,
        path:root,
        async *values() {
            for (const d of await fs.readdir(root,{withFileTypes:true})) if (d.isDirectory()) yield folder(path.join(root,d.name),stats);
        },
        async getDirectoryHandle(name,options) {
            const p = path.join(root,name);
            if (options?.create) await fs.mkdir(p);
            else await fs.access(p).catch(()=>{throw new DOMException('Missing','NotFoundError');});
            return folder(p,stats);
        },
        async getFileHandle(name,options) {
            const p = path.join(root,name);
            if (options?.create) await fs.appendFile(p,'');
            else await fs.access(p).catch(()=>{throw new DOMException('Missing','NotFoundError');});
            return {
                path:p,
                isSameEntry:async other=>p===other.path,
                getFile:async()=>new Blob([await fs.readFile(p)]),
                createWritable:async()=>({
                    async write(blob) {
                        if (name==='clip.mp4') stats.writes++;
                        if (stats.fail===name) throw new DOMException('Full','QuotaExceededError');
                        await fs.writeFile(p,new Uint8Array(await blob.arrayBuffer()));
                    },
                    async close(){},async abort(){}
                })
            };
        }
    };
}
const meta = {id:crypto.randomUUID(),version:1,title:'Тестовая серия',episode:'7',created:123,start:15,end:45};
test('Удаление из папки защищает заменённый клип и сохраняет соседние файлы',async t=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'animeplus-delete-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const dir=folder(root,{writes:0});
    const blob=new Blob(['video']);
    const m={...meta,bytes:blob.size};
    await store.save({dir},m,blob);
    const [row]=(await store.scan(dir)).rows;
    const json=path.join(row.dir.path,'moment.json');
    const other=path.join(row.dir.path,'keep.txt');
    await fs.writeFile(other,'user');
    await fs.writeFile(json,JSON.stringify({...m,id:crypto.randomUUID()}));
    await assert.rejects(store.remove(row,dir),/Changed/);
    assert.equal(await fs.readFile(row.file.path,'utf8'),'video');
    await fs.writeFile(json,JSON.stringify(m));
    await store.remove(row,dir);
    assert.deepEqual(await fs.readdir(row.dir.path),['keep.txt']);
    assert.equal(await fs.readFile(other,'utf8'),'user');
    assert.equal((await store.scan(dir)).rows.length,0);
    await store.save({dir},{...m,id:crypto.randomUUID()},blob);
    const [second]=(await store.scan(dir)).rows;
    await store.remove(second,dir);
    assert.deepEqual(await fs.readdir(root),[row.dir.name]);
});
for (const fail of ['clip.mp4','moment.json']) test('Повтор записи после сбоя '+fail,async t=>{
    const root = await fs.mkdtemp(path.join(os.tmpdir(),'animeplus-retry-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const stats = {fail,writes:0};
    const dir = folder(root,stats);
    const blob = new Blob([Buffer.alloc(1100000,9)]);
    const m = {...meta,bytes:blob.size};
    await assert.rejects(store.save({dir},m,blob),{name:'QuotaExceededError'});
    assert.equal((await store.scan(dir)).rows.length,0);
    stats.fail = null;
    await store.save({dir:folder(root,stats)},m,blob);
    const {rows} = await store.scan(folder(root,stats));
    assert.equal(rows.length,1);
    assert.equal(stats.writes,fail==='clip.mp4'?2:1);
    assert.deepEqual(rows[0].m,m);
    assert.ok(Buffer.from(await (await rows[0].file.getFile()).arrayBuffer()).equals(Buffer.from(await blob.arrayBuffer())));
    assert.equal((await fs.readdir(root)).length,1);
    await assert.rejects(store.save({dir},m,blob),/Duplicate/);
});
test('При повторе чужой файл той же длины не изменяется',async t=>{
    const root = await fs.mkdtemp(path.join(os.tmpdir(),'animeplus-conflict-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const stats = {fail:'moment.json',writes:0};
    const dir = folder(root,stats);
    const blob = new Blob(['first']);
    const m = {...meta,bytes:5};
    await assert.rejects(store.save({dir},m,blob));
    const p = path.join(root,(await fs.readdir(root))[0],'clip.mp4');
    await fs.writeFile(p,'other');
    stats.fail = null;
    await assert.rejects(store.save({dir},m,blob),/File changed/);
    assert.equal(await fs.readFile(p,'utf8'),'other');
});
function signal() {
    const fns = new Set();
    return {addListener:fn=>fns.add(fn),removeListener:fn=>fns.delete(fn),fire:m=>fns.forEach(fn=>fn(m)),fns};
}
for (const interrupt of [false,true]) test('Передача из плеера '+(interrupt?'с обрывом':'до подтверждения'),async t=>{
    const win = new JSDOM(read('moments/index.html'),{runScripts:'outside-only',url:'https://extension.test/moments/index.html'}).window;
    t.after(()=>win.close());
    const sender = new JSDOM('',{runScripts:'outside-only'}).window;
    t.after(()=>sender.close());
    const bytes = Buffer.alloc(900000,128);
    let saved, blocks = 0;
    const connect = signal();
    function port() { return {onDisconnect:signal(),onMessage:signal()}; }
    const left = port(), right = port();
    left.sender = {url:win.location.href};
    left.disconnect = right.disconnect = ()=>{left.onDisconnect.fire();right.onDisconnect.fire();};
    left.postMessage = msg=>queueMicrotask(()=>{
        if (msg.data && ++blocks===2 && interrupt) left.disconnect();
        else right.onMessage.fire(msg);
    });
    right.postMessage = msg=>queueMicrotask(()=>left.onMessage.fire(msg));
    win.IntersectionObserver = class {disconnect(){} observe(){}};
    win.Blob = Blob;
    win.MomentStore = {validate:store.validate,get:async()=>({mode:'local'}),localList:async()=>[],
        save:async(_,m,blob)=>{saved = Buffer.from(await blob.arrayBuffer());}};
    win.chrome = {tabs:{connect:(_,opts)=>{left.name=opts.name;connect.fire(left);return right;}},
        storage:{session:{get:async k=>({[k]:{...meta,frame:5,tab:12,expires:Date.now()+5000}}),remove:async()=>{}},
            local:{get:async()=>({})}}};
    sender.chrome = {runtime:{getURL:s=>'https://extension.test/'+s,onConnect:connect,
        sendMessage:async({token})=>{
            win.location.hash=token;
            win.eval(read('moments/page.js'));
            return {success:true};
        }}};
    sender.eval(read('modules/player/clip.js'));
    const result=sender.AgClip.transfer(new Blob([bytes]),{start:15,end:45},'7');
    if (interrupt) {
        await assert.rejects(result,/interrupted/);
        assert.equal(saved,undefined);
        assert.match(win.document.getElementById('progress').textContent,/прервана/);
    } else {
        await result;
        assert.equal(blocks,3);
        assert.ok(saved.equals(bytes));
    }
    assert.equal(connect.fns.size,0);
});

test('Восстановление доступа после перезапуска не меняет место записи',async t=>{
    const w = new JSDOM(read('moments/index.html'),{runScripts:'outside-only'}).window;
    t.after(()=>w.close());
    let allowed=false;
    const dir={name:'Клипы',queryPermission:async()=>allowed?'granted':'prompt',
        requestPermission:async()=>{allowed=true;return 'granted';}};
    let config={mode:'local',dir};
    w.IntersectionObserver=class {disconnect(){} observe(){}};
    w.chrome={storage:{local:{get:async()=>({})}}};
    w.MomentStore={get:async()=>config,config:async value=>{config=value;},localList:async()=>[],
        scan:async()=>{if(!allowed)throw new DOMException('Blocked','NotAllowedError');return {rows:[],skipped:0};}};
    w.eval(read('moments/page.js'));
    await new Promise(resolve=>setImmediate(resolve));
    const el=id=>w.document.getElementById(id);
    assert.equal(el('allow').hidden,false);
    await el('allow').onclick();
    assert.equal(el('allow').hidden,true);
    assert.equal(config.mode,'local');
    assert.equal(el('useFolder').hidden,false);
    await el('useFolder').onclick();
    assert.equal(config.mode,'folder');
    w.showDirectoryPicker=async()=>{throw new DOMException('Cancelled','AbortError');};
    await el('folder').onclick();
    assert.equal(config.dir,dir);
    assert.equal(el('error').textContent,'');
});

test('В плеер попадают только интервалы выбранного аниме, серии и сезона',()=>{
    const identity={site:'animego',title:'Тайтл',episode:'7',season:'2'};
    const data=[{start:10,end:20},{episode:'8'},{season:'1'},{site:'other'},{title:'Другой'},{start:-1},{start:2,end:500}]
        .map(p=>({...identity,caption:'Личное',start:30,end:45,...p}));
    assert.deepEqual(store.matching(data,identity),[{start:10,end:20}]);
});

test('Пауза и обрезка сохраняют позицию, просмотр ограничен выделением',async t=>{
    const w=new JSDOM(read('moments/editor.html'),{runScripts:'outside-only',pretendToBeVisual:true,
        url:'https://example.org/moments/editor.html#test'}).window;
    t.after(()=>w.close());
    const $=id=>w.document.getElementById(id),v=$('video');
    const flush=()=>new Promise(r=>setImmediate(r));
    let receive,tick;
    w.Blob=Blob;
    w.URL.createObjectURL=()=>'blob:test';
    w.HTMLCanvasElement.prototype.getContext=()=>({});
    w.requestAnimationFrame=f=>{tick=f;return 1;};
    Object.defineProperty(v,'paused',{value:true,writable:true});
    v.pause=()=>{v.paused=true;v.onpause();};
    v.play=async()=>{v.paused=false;v.onplay();};
    w.MomentStore={get:async()=>({})};
    w.ClipTrim={parse:()=>({video:{samples:Array.from({length:900},(_,i)=>({time:i/10}))}})};
    w.chrome={storage:{session:{get:async key=>({[key]:{title:'Тест',episode:'1',expires:Date.now()+60000}}),remove:async()=>{}}},
        tabs:{connect:()=>({postMessage(){},onMessage:{addListener:f=>{receive=f;}},onDisconnect:{addListener(){}}})}};
    w.eval(read('moments/editor.js'));
    await flush();
    receive({meta:{start:600,end:690,at:660},size:1});
    receive({data:'YQ=='});
    await flush();
    v.onloadedmetadata();
    assert.equal(v.currentTime,30);
    $('play').click();
    v.currentTime=38.04;
    $('play').click();
    assert.ok(v.paused);
    $('b').value='10:40';
    $('b').dispatchEvent(new w.Event('change'));
    assert.equal(v.currentTime,38.04);
    $('next').click();
    assert.ok(v.paused);
    $('play').click();
    assert.equal(v.currentTime,38.04);
    v.currentTime=40.11;
    tick();
    assert.ok(v.paused && v.currentTime<40.1);
    $('play').click();
    assert.equal(v.currentTime,30);
    $('scrub').value='4';
    $('scrub').dispatchEvent(new w.Event('input'));
    assert.equal(v.currentTime,34);
    $('start').click();
    assert.equal(v.currentTime,30);
    assert.ok(v.paused);
    const track=$('track');
    track.getBoundingClientRect=()=>({left:0,width:90});
    track.setPointerCapture=()=>{};
    track.onpointerdown({target:track,pointerId:1,clientX:1,button:0});
    assert.equal(v.currentTime,30);
    track.onpointermove({pointerId:1,clientX:84});
    assert.ok(v.currentTime<40.1 && v.currentTime>=40);
});
