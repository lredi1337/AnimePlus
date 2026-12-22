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
