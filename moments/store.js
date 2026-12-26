(() => {
    'use strict';
    let connection;
    function db() {
        return connection ??= new Promise((resolve,reject)=>{
            const req = indexedDB.open('animeplus-moments',1);
            req.onupgradeneeded = () => {
                for (const key of ['config','records','media']) req.result.createObjectStore(key);
            };
            req.onsuccess = ()=>resolve(req.result);
            req.onerror = ()=>reject(req.error);
        });
    }
    async function transaction(stores,mode,run) {
        const tx = (await db()).transaction(stores,mode);
        return new Promise((resolve,reject)=>{
            tx.onabort = ()=>reject(tx.error);
            const request = run(tx);
            tx.oncomplete = ()=>resolve(request.result);
        });
    }
    const get = (store,key)=>transaction([store],'readonly',tx=>tx.objectStore(store).get(key));
    const config = value=>transaction(['config'],'readwrite',tx=>tx.objectStore('config').put(value,'storage'));
    const localList = ()=>transaction(['records'],'readonly',tx=>tx.objectStore('records').getAll());
    // Скриншот (kind: 'shot') — такой же момент, только это картинка и конец совпадает с началом
    const fileOf = m=>m.kind==='shot'?'shot.png':'clip.mp4';
    function validate(m) {
        if (m?.version!==1 || !/^[a-f0-9-]{36}$/.test(m.id) || typeof m.title!=='string' || !m.title ||
            typeof m.episode!=='string' || !m.episode || !Number.isFinite(m.start) || m.start<0 ||
            !Number.isFinite(m.end) || (m.kind==='shot'?m.end!==m.start:m.end<=m.start) || m.end-m.start>60.01 ||
            !Number.isSafeInteger(m.bytes) || m.bytes<=0 || m.bytes>96*1024*1024 ||
            !Number.isFinite(m.created)) throw new Error('Invalid clip');
        return m;
    }
    async function write(dir,name,value) {
        const file = await dir.getFileHandle(name,{create:true});
        const writer = await file.createWritable();
        try {
            await writer.write(value);
            await writer.close();
        } catch (err) {
            await writer.abort().catch(()=>{});
            throw err;
        }
        if ((await file.getFile()).size!==value.size) throw new Error('Incomplete file');
    }
    // Only a retry of the same in-memory export can reuse an unfinished folder.
    const unfinished = new WeakMap();
    async function ensureFile(dir,name,blob) {
        let existing;
        try { existing = await (await dir.getFileHandle(name)).getFile(); }
        catch (err) { if (err.name!=='NotFoundError') throw err; }
        if (!existing?.size) return write(dir,name,blob);
        if (existing.size!==blob.size) throw new Error('File changed');
        const step = 1024*1024;
        for (let i=0;i<blob.size;i+=step) {
            const a = new Uint8Array(await existing.slice(i,i+step).arrayBuffer());
            const b = new Uint8Array(await blob.slice(i,i+step).arrayBuffer());
            if (a.some((v,j)=>v!==b[j])) throw new Error('File changed');
        }
    }
    async function writeClip(target,m,blob) {
        validate(m);
        if (blob.size!==m.bytes) throw new Error('Incomplete video');
        if (target.mode==='local') {
            return transaction(['media','records'],'readwrite',tx=>{
                tx.objectStore('media').add(blob,m.id);
                return tx.objectStore('records').add(m,m.id);
            });
        }
        const label = (m.title+' - '+m.episode).replace(/[^\p{L}\p{N} _-]/gu,'').slice(0,64);
        const name = label+' - '+m.id;
        const previous = unfinished.get(blob);
        let dir;
        try { dir = await target.dir.getDirectoryHandle(name); }
        catch (e) { if (e.name!=='NotFoundError') throw e; }
        if (dir) {
            if (!previous || previous.id!==m.id ||
                (previous.dir!==dir && !(await previous.dir.isSameEntry?.(dir)))) throw new Error('Duplicate');
        } else {
            dir = await target.dir.getDirectoryHandle(name,{create:true});
            unfinished.set(blob,{dir,id:m.id});
        }
        await ensureFile(dir,fileOf(m),blob);
        // Commit marker last. Incomplete folders are ignored on reconnect.
        await ensureFile(dir,'moment.json',new Blob([JSON.stringify(m,null,2)],{type:'application/json'}));
        unfinished.delete(blob);
        return dir;
    }
    async function scan(root) {
        const rows = [], ids = new Set();
        let skipped = 0;
        async function inspect(dir) {
            let info;
            try {
                info = await (await dir.getFileHandle('moment.json')).getFile();
                if (info.size>65536) throw new Error('Invalid metadata');
                const m = validate(JSON.parse(await info.text()));
                const file = await dir.getFileHandle(fileOf(m));
                const video=await file.getFile();
                if (video.size!==m.bytes) throw new Error('Invalid file');
                return {m,file,dir,modified:video.lastModified};
            } catch (err) {
                if (err.name==='NotAllowedError') throw err;
                if (!info && err.name==='NotFoundError' && dir.name && !/ - [a-f0-9-]{36}$/.test(dir.name)) return null;
                return false;
            }
        }
        // Preserve directory order for duplicate IDs while limiting open file handles.
        const batch = [];
        async function flush() {
            for (const row of await Promise.all(batch.splice(0).map(inspect))) {
                if (row===null) continue;
                if (!row || ids.has(row.m.id)) { skipped++; continue; }
                ids.add(row.m.id);
                rows.push(row);
            }
        }
        for await (const dir of root.values()) {
            if (dir.kind!=='directory') continue;
            batch.push(dir);
            if (batch.length===8) await flush();
        }
        await flush();
        return {rows,skipped};
    }
    async function update(row,patch) {
        const {dir,m} = row;
        const change = async()=>{
            const ref = dir && await dir.getFileHandle('moment.json');
            const current = validate(dir ? JSON.parse(await (await ref.getFile()).text()) : await get('records',m.id));
            if (current.id!==m.id || current.bytes!==m.bytes) throw new Error('Clip changed');
            if (typeof patch.favorite==='boolean') current.favorite = patch.favorite;
            if (typeof patch.caption==='string') current.caption = patch.caption.trim().slice(0,100);
            if (dir) {
                const data = new Blob([JSON.stringify(current,null,2)],{type:'application/json'});
                if (data.size>65536) throw new Error('Metadata too large');
                await write(dir,'moment.json',data);
            } else await transaction(['records'],'readwrite',tx=>tx.objectStore('records').put(current,current.id));
            return current;
        };
        return globalThis.navigator?.locks ? navigator.locks.request('moment-'+m.id,change) : change();
    }
    // Video stays in its original location. Only timings are indexed for the player.
    const compact=({id,site,title,episode,season,start,end,kind})=>({id,site,title,episode,season,start,end,...kind&&{kind}});
    const lock=fn=>globalThis.navigator?.locks ? navigator.locks.request('ag-clip-index',fn) : fn();
    const notify=async()=>{
        try { await globalThis.chrome?.storage?.local?.set({ag_clips_revision:crypto.randomUUID()}); }
        catch { /* the video is already committed */ }
    };
    const putIndex=(dir,items)=>transaction(['config'],'readwrite',tx=>
        tx.objectStore('config').put({dir,items},'folderRanges'));
    async function rebuild(dir){
        const result=await scan(dir);
        await putIndex(dir,result.rows.map(row=>compact(row.m)));
        return result;
    }
    async function refreshFolder(dir){
        const result=await lock(()=>rebuild(dir));
        await notify();
        return result;
    }
    async function save(target,m,blob){
        const dir=await writeClip(target,m,blob);
        if(target.mode==='folder' && globalThis.indexedDB){
            try {
                await lock(async()=>{
                    const index=await get('config','folderRanges');
                    if(!index || !await target.dir.isSameEntry(index.dir))return rebuild(target.dir);
                    const items=index.items.filter(item=>item.id!==m.id);
                    items.push(compact(m));
                    await putIndex(target.dir,items);
                });
            } catch { /* a later collection refresh can rebuild the index */ }
        }
        await notify();
        // Папка клипа нужна, чтобы потом сменить его название
        return target.mode==='folder'?dir:undefined;
    }
    function matching(items,identity){
        const norm=x=>String(x||'').trim().replace(/\s+/g,' ').toLowerCase();
        if(!identity.site||!norm(identity.title)||!identity.episode)return [];
        return items.filter(m=>m.site===identity.site && norm(m.title)===norm(identity.title) &&
            String(m.episode)===String(identity.episode) &&
            (!m.season||!identity.season||norm(m.season)===norm(identity.season)) &&
            Number.isFinite(m.start)&&Number.isFinite(m.end)&&m.start>=0&&
            (m.kind==='shot'?m.end===m.start:m.end>m.start)&&m.end-m.start<=60.01)
            .map(({start,end,kind})=>({start,end,...kind&&{kind}})).sort((a,b)=>a.start-b.start);
    }
    // Скриншот снимают, не уходя из серии: он сохраняется сам. Пока место хранения не выбрано или папка недоступна,
    // лежит внутри Anime+ с пометкой toFolder, а «Мои клипы» переносят его в папку (flush)
    async function saveShot(m,blob){
        const chosen=await get('config','storage');
        if(chosen?.mode==='local'){ await save(chosen,m,blob); return 'local'; }
        if(chosen?.mode==='folder'){
            try{
                if(await chosen.dir.queryPermission({mode:'readwrite'})==='granted'){ await save(chosen,m,blob); return 'folder'; }
            }catch{ /* диск отключён: сохраним внутри */ }
        }
        await save({mode:'local'},{...m,toFolder:true},blob);
        return 'waiting';
    }
    async function flush(target){
        if(target?.mode!=='folder')return;
        const run=async()=>{
            for(const m of await localList()){
                if(!m.toFolder)continue;
                try{
                    const {toFolder:_,...clean}=m;
                    await save(target,clean,await get('media',m.id));
                    // Из внутреннего хранилища убираем только после того, как файл записан в папку
                    await remove({m});
                }catch{ /* не вышло: скриншот остаётся внутри Anime+ */ }
            }
        };
        return globalThis.navigator?.locks?navigator.locks.request('ag-shot-flush',run):run();
    }
    async function ranges(identity){
        const items=await localList();
        const dir=(await get('config','storage'))?.dir;
        if(dir){
            try{
                const folder=await lock(async()=>{
                    const index=await get('config','folderRanges');
                    if(index && await dir.isSameEntry(index.dir))return index.items;
                    if(await dir.queryPermission({mode:'read'})!=='granted')return [];
                    return (await rebuild(dir)).rows.map(row=>compact(row.m));
                });
                items.push(...folder);
            }catch{ /* unavailable drive, keep local clips */ }
        }
        return matching(items,identity);
    }
    async function remove(row,parent){
        const {m,dir,file}=row;
        validate(m);
        const same=record=>record && ['id','created','bytes','title','episode','start','end'].every(k=>record[k]===m[k]);
        const run=async()=>{
            if(!dir && !file){
                // Atomic: both the video and its record disappear, or neither does.
                await transaction(['records','media'],'readwrite',tx=>{
                    const records=tx.objectStore('records');
                    const read=records.get(m.id);
                    read.onsuccess=()=>{
                        if(!same(read.result))return tx.abort();
                        records.delete(m.id);
                        tx.objectStore('media').delete(m.id);
                    };
                    return read;
                });
                return;
            }
            if(!dir || !file || !parent)throw new Error('Changed');
            return lock(async()=>{
                const current=await parent.getDirectoryHandle(dir.name);
                if(!await current.isSameEntry(dir))throw new Error('Changed');
                const info=await (await current.getFileHandle('moment.json')).getFile();
                if(info.size>65536 || !same(validate(JSON.parse(await info.text()))))throw new Error('Changed');
                const video=await current.getFileHandle(fileOf(m));
                const blob=await video.getFile();
                if(!await video.isSameEntry(file)||blob.size!==m.bytes ||
                    (row.modified!=null && row.modified!==blob.lastModified))throw new Error('Changed');
                await current.removeEntry(fileOf(m));
                let warning='';
                try{await current.removeEntry('moment.json');}
                catch{warning='Файл удалён, но в папке остался moment.json.';}
                // Never remove unrelated files, even when the clip folder has extra content.
                if(!warning){
                    try{await parent.removeEntry(dir.name,{recursive:false});}
                    catch{ /* nonempty directory or folder in use */ }
                }
                if(globalThis.indexedDB){
                    try{
                        const index=await get('config','folderRanges');
                        if(index && await parent.isSameEntry(index.dir))
                            await putIndex(parent,index.items.filter(item=>item.id!==m.id));
                    }catch{warning+=' Обновите список, чтобы синхронизировать шкалу серии.';}
                }
                return warning;
            });
        };
        const warning=globalThis.navigator?.locks?await navigator.locks.request('moment-'+m.id,run):await run();
        await notify();
        return warning;
    }
    globalThis.MomentStore = {saveShot,flush,fileOf,remove,matching,ranges,refreshFolder,update,get,config,localList,save,scan,validate,notify};
})();
