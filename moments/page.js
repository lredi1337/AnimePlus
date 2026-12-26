(() => {
    'use strict';
    const store = globalThis.MomentStore;
    const $ = id=>document.getElementById(id);
    const time = n=>Math.floor(n/60)+':'+String(Math.floor(n%60)).padStart(2,'0');
    const label = m=>m.title+' · серия '+m.episode;
    const isShot = m=>m.kind==='shot';
    const span = m=>isShot(m)?time(m.start):time(m.start)+' – '+time(m.end);
    const fileName = m=>(typeof m.caption==='string' && m.caption.trim() || m.title+' - '+m.episode+' - '+time(m.start))
        .replace(/[\\/:*?"<>|]/g,'-')+(isShot(m)?'.png':'.mp4');
    const local = 'Внутри Anime+';
    const video = document.querySelector('video');
    let config = {}, rows = [], pending, saving = false, generation = 0, fileUrl, opening = 0;
    const error = text=>{ $('error').textContent = text; };
    let current=null;
    $('jump').onclick=async()=>{
        const m=current, seq=opening;
        if(!m||$('jump').disabled)return;
        video.pause();
        const pos=Math.min(m.end,m.start+video.currentTime);
        $('jump').disabled=true;
        const status=$('jumpStatus');
        status.textContent='Открываю серию '+m.episode+' · '+time(pos)+'…';
        let tab;
        try {
            const sites=globalThis.AgSites;
            await sites.ready;
            const url=new URL(m.source);
            const {ag_settings={}}=await chrome.storage.local.get('ag_settings');
            if(url.protocol!=='https:'||url.username||url.password||url.port||
                sites.byUrl(url.href)?.id!==m.site||!m.site||!sites.isEnabled(ag_settings,m.site)||
                !Number.isFinite(pos)||pos<0||!m.episode)throw new Error();
            if(opening!==seq)return;
            const origin=await chrome.tabs.getCurrent();
            tab=await chrome.tabs.create({url:url.href,active:false});
            const request={type:'AG_CLIP_JUMP',site:m.site,path:url.pathname,episode:String(m.episode),
                time:pos,season:m.season,voice:m.voice,id:crypto.randomUUID()};
            // Only activate a prepared tab, and never take focus back from another tab.
            // Зритель мог сам перейти на новую вкладку раньше: момент всё равно готовим.
            for(let i=0;i<180&&opening===seq;i++){
                if(i===40)status.textContent='Сайт отвечает медленно, жду…';
                const result=await chrome.tabs.sendMessage(tab.id,request,{frameId:0}).catch(()=>null);
                if(result?.ready){
                    if(opening===seq&&(await chrome.tabs.get(origin.id)).active){
                        await chrome.tabs.update(tab.id,{active:true});
                    }
                    if(opening===seq)status.textContent='';
                    return;
                }
                await new Promise(resolve=>setTimeout(resolve,250));
            }
            throw new Error();
        }catch{
            if(opening===seq)status.textContent=tab?'Серия открыта в соседней вкладке. Перейдите вручную к '+time(pos)+'.':
                'Проверьте адрес сайта и включён ли он в Anime+.';
        }finally{
            if(opening===seq)$('jump').disabled=false;
        }
    };

    // «Поделиться» копирует ссылку на страницу серии с моментом после # (modules/shared/moment-link.js)
    async function share({m}, say) {
        if (!m.source) return say('У этой записи нет адреса страницы: поделиться ссылкой нельзя.');
        const link = globalThis.AgMomentLink.make(m);
        try {
            await navigator.clipboard.writeText(link);
            say('Ссылка скопирована. У кого стоит Anime+, по ней откроется этот момент.');
        } catch { window.prompt('Скопируйте ссылку на момент',link); }
    }
    let noteTimer;
    const toast = text=>{
        $('note').textContent = text;
        clearTimeout(noteTimer);
        noteTimer = setTimeout(()=>{ $('note').textContent = ''; },7000);
    };

    function release() {
        current=null;
        opening++;
        video.pause();
        video.removeAttribute('src');
        video.load();
        $('picture').removeAttribute('src');
        if (fileUrl) URL.revokeObjectURL(fileUrl);
        fileUrl = null;
        $('download').removeAttribute('href');
    }
    $('close').onclick = ()=>$('player').close();
    $('player').onclose = release;
    async function open(row) {
        const {m,file} = row;
        error('');
        try {
            const seq = ++opening;
            const blob = file ? await file.getFile() : await store.get('media',m.id);
            if (seq!==opening) return;
            if (blob.size!==m.bytes) throw new Error();
            const shot = isShot(m);
            fileUrl = URL.createObjectURL(shot ? new Blob([blob],{type:'image/png'}) : blob);
            $('download').href = fileUrl;
            $('download').download = fileName(m);
            $('download').textContent = shot ? 'Скачать PNG' : 'Скачать MP4';
            (shot ? $('picture') : video).src = fileUrl;
            video.hidden = shot;
            $('picture').hidden = $('copy').hidden = !shot;
            $('copy').onclick = async()=>{
                try {
                    await navigator.clipboard.write([new ClipboardItem({'image/png':new Blob([blob],{type:'image/png'})})]);
                    $('jumpStatus').textContent = 'Картинка скопирована.';
                } catch { $('jumpStatus').textContent = 'Браузер не дал скопировать. Скачайте PNG.'; }
            };
            $('share').onclick = ()=>share(row,text=>{ $('jumpStatus').textContent = text; });
            $('name').textContent = caption(m);
            $('sub').textContent = [label(m),m.season,m.voice,span(m)].filter(Boolean).join('　·　');
            current=m;
            $('jump').hidden=!m.source;
            $('jump').disabled=false;
            $('jumpStatus').textContent='';
            $('player').showModal();
            if (!shot) video.play().catch(()=>{});
        } catch { error('Файл недоступен. Проверьте папку и разрешение.'); }
    }
    const caption = m=>typeof m.caption==='string' && m.caption || m.note || m.title;
    const length = m=>Math.max(0,(m.end||0)-m.start);
    const pretty = n=>time(Math.round(n));
    const el = (tag,cls,text)=>{
        const node = document.createElement(tag);
        node.className = cls;
        if (text!=null) node.textContent = text;
        return node;
    };
    const queue = [];
    const cache = new WeakMap();
    let active = 0, filter = '', editing;
    const observer = new IntersectionObserver(entries=>{
        for (const e of entries) if (e.isIntersecting) {
            observer.unobserve(e.target);
            queue.push(e.target);
        }
        pump();
    },{rootMargin:'180px'});
    function pump() {
        while (active<2 && queue.length) {
            const target = queue.shift();
            if (!target.isConnected) continue;
            active++;
            frame(target).catch(()=>{}).finally(()=>{ active--; pump(); });
        }
    }
    async function frame(target) {
        const row = target.clipRow;
        const blob = row.file ? await row.file.getFile() : await store.get('media',row.m.id);
        if (!target.isConnected || blob?.size!==row.m.bytes) return;
        // Уменьшенная картинка на карточке: кадр из клипа или сам скриншот
        const thumb = (source,sw,sh)=>{
            const canvas = el('canvas','');
            canvas.width = 560;
            canvas.height = 315;
            const scale = Math.max(560/sw,315/sh);
            canvas.getContext('2d').drawImage(source,(560-sw*scale)/2,(315-sh*scale)/2,sw*scale,sh*scale);
            const src = canvas.toDataURL('image/webp',0.78);
            cache.set(row,src);
            target.src = src;
        };
        if (isShot(row.m)) {
            const picture = await createImageBitmap(blob);
            thumb(picture,picture.width,picture.height);
            picture.close();
            return;
        }
        const v = document.createElement('video');
        v.muted = true;
        v.playsInline = true;
        const url = URL.createObjectURL(blob);
        try {
            await new Promise((resolve,reject)=>{
                const timer = setTimeout(()=>reject(new Error('Frame unavailable')),8000);
                v.onerror = ()=>{clearTimeout(timer);reject(new Error('Decode failed'));};
                v.onloadedmetadata = ()=>{ v.currentTime = Math.min(v.duration*0.35,4); };
                v.onseeked = ()=>{clearTimeout(timer);resolve();};
                v.src = url;
            });
            thumb(v,v.videoWidth,v.videoHeight);
        } finally {
            v.removeAttribute('src');
            v.load();
            URL.revokeObjectURL(url);
        }
    }
    async function change(row,patch) {
        error('');
        try {
            row.m = await store.update(row,patch);
            render();
            return true;
        } catch {
            error('Изменение не сохранено. Проверьте доступ к папке и обновите список.');
            return false;
        }
    }
    $('back').onclick = ()=>$('edit').close();
    $('rename').onsubmit = async e=>{
        e.preventDefault();
        $('apply').disabled = true;
        const ok = await change(editing,{caption:$('caption').value});
        $('apply').disabled = false;
        if (ok) $('edit').close();
        else $('original').textContent = $('error').textContent;
    };
    let deleting, removing=false;
    function askDelete(row){
        opening++;
        error('');
        deleting=row;
        const m=row.m;
        const title=caption(m);
        const prefix=title===m.title||title===m.title+' · '+m.episode?'':title+' · ';
        $('deleteTitle').textContent=isShot(m)?'Удалить скриншот?':'Удалить клип?';
        $('confirmDelete').textContent=isShot(m)?'Удалить скриншот':'Удалить клип';
        $('deleteName').textContent=prefix+label(m)+' · '+span(m);
        $('deleteText').textContent=row.dir?
            'Из папки «'+row.dir.name+'» будут безвозвратно удалены '+store.fileOf(m)+' и moment.json. Другие файлы останутся.':
            (isShot(m)?'Картинка и её данные':'Видео и его данные')+' будут безвозвратно удалены из Anime+. Скачанные отдельно копии останутся.';
        $('deleteError').textContent='';
        $('deleteDialog').showModal();
        $('keep').focus();
    }
    $('keep').onclick=()=>$('deleteDialog').close();
    $('deleteDialog').oncancel=e=>{if(removing)e.preventDefault();};
    $('deleteDialog').onclose=()=>{deleting=null;};
    $('confirmDelete').onclick=async()=>{
        if(!deleting||removing)return;
        const row=deleting;
        removing=$('confirmDelete').disabled=$('keep').disabled=true;
        $('deleteError').textContent='';
        try{
            if(row.dir && await config.dir.requestPermission({mode:'readwrite'})!=='granted'){
                $('deleteError').textContent='Нет доступа к папке. Разрешите запись и попробуйте снова.';
                return;
            }
            const warning=await store.remove(row,config.dir);
            generation++;
            rows=rows.filter(item=>item!==row);
            cache.delete(row);
            $('deleteDialog').close();
            render();
            error(warning||'');
        }catch{
            $('deleteError').textContent='Не удалось удалить. Проверьте доступ к папке и обновите список.';
        }finally{
            removing=$('confirmDelete').disabled=$('keep').disabled=false;
        }
    };
    function tile(row) {
        const {m} = row;
        const shot = isShot(m);
        const card = el('article',shot?'tile shot':'tile');
        // Для раскладок стилей (modules/looks/moments.css): свой оттенок у тайтла и длина клипа относительно минуты
        let hue = 0;
        for (const ch of m.title) hue = (hue*31+ch.codePointAt(0))%360;
        card.style.setProperty('--hue',hue);
        card.style.setProperty('--len',Math.min(1,length(m)/60).toFixed(2));
        const btn = el('button','play');
        const cover = el('span','cover');
        const img = el('img','');
        img.alt = '';
        cover.append(img);
        const src = cache.get(row);
        if (src) img.src = src;
        else { img.clipRow = row; observer.observe(img); }
        if (!shot) cover.append(el('span','playicon','▶'));
        cover.append(el('span','duration',shot?'Кадр':pretty(length(m))));
        const fav = el('button','heart',m.favorite?'♥':'♡');
        fav.setAttribute('aria-pressed',String(!!m.favorite));
        fav.setAttribute('aria-label','Избранное · '+caption(m));
        fav.onclick = async()=>{fav.disabled = true;await change(row,{favorite:!m.favorite});fav.disabled = false;};
        const rename = el('button','pencil','✎');
        rename.setAttribute('aria-label','Переименовать · '+caption(m));
        rename.title = 'Переименовать';
        rename.onclick = ()=>{
            editing = row;
            $('caption').value = m.caption||'';
            $('original').textContent = label(m);
            $('editTitle').textContent = shot ? 'Название скриншота' : 'Название клипа';
            $('edit').showModal();
            $('caption').focus();
        };
        const send = el('button','share');
        send.title = 'Поделиться';
        send.setAttribute('aria-label','Поделиться · '+caption(m));
        send.innerHTML = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3m0 0L7.5 7.5M12 3l4.5 4.5M5 12v8h14v-8"/></svg>';
        send.onclick = ()=>share(row,toast);
        const trash=el('button','trash');
        trash.title=shot?'Удалить скриншот':'Удалить клип';
        trash.setAttribute('aria-label',trash.title+' · '+caption(m));
        trash.innerHTML='<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/></svg>';
        trash.onclick=()=>askDelete(row);
        card.append(fav,send,rename,trash);
        const title = el('b','',caption(m));
        title.title = caption(m);
        const sub = el('small','', (caption(m)!==m.title ? m.title+' · ':'')+'Серия '+(m.episode||'—'));
        sub.title = sub.textContent;
        const detail = el('small','detail');
        detail.append(el('span','time',span(m)),el('span','place',row.file?'В папке':local));
        btn.append(cover,title,sub,detail);
        btn.onclick = ()=>open(row);
        card.append(btn);
        return card;
    }
    $('filter').onclick = e=>{
        const b = e.target.closest('button');
        if (!b) return;
        filter = b.dataset.type;
        for (const item of $('filter').children) item.setAttribute('aria-pressed',String(item===b));
        render();
    };
    function render() {
        const q = $('search').value.trim().toLowerCase();
        const grid = $('grid');
        observer.disconnect();
        queue.length = 0;
        grid.replaceChildren();
        const kinds = {fav:m=>m.favorite, clip:m=>!isShot(m), shot:isShot};
        const list = rows.filter(({m})=>
            (!filter || kinds[filter](m)) &&
            (label(m)+' '+caption(m)+' '+(m.note||'')).toLowerCase().includes(q));
        if ($('sort').value==='title') list.sort((a,b)=>caption(a.m).localeCompare(caption(b.m),'ru'));
        if ($('sort').value==='old') list.reverse();
        if ($('sort').value==='long') list.sort((a,b)=>length(b.m)-length(a.m));
        for (const row of list) grid.append(tile(row));
        const bytes = list.reduce((n,r)=>n+r.m.bytes,0);
        $('count').textContent = 'Показано '+list.length+' из '+rows.length+'　·　'+(bytes/1048576).toFixed(1)+' МБ';
        if (!list.length) grid.append(el('p','empty',!rows.length?'Нажмите «Клипы» внизу плеера и выберите «Кадр» или «Клип».':
            filter==='fav'?'Нажмите на сердечко на карточке.':
            filter==='shot'&&!q?'Нажмите «Клипы» внизу плеера и выберите «Кадр».':'Попробуйте другой запрос или фильтр.'));
    }

    // quiet — без сообщения другим вкладкам: иначе две открытые коллекции обновляли бы друг друга без конца
    async function refresh({quiet = false} = {}) {
        const seq = ++generation;
        // Скриншоты, снятые без доступа к папке, переезжают в неё, как только доступ есть
        if (config.dir && config.mode==='folder') {
            try {
                if (await config.dir.queryPermission({mode:'readwrite'})==='granted') await store.flush(config);
            } catch { /* папка недоступна: об этом скажем ниже */ }
        }
        const list = (await store.localList()).map(m=>({m}));
        let message = '';
        let needsAccess = false;
        if (config.dir) {
            try {
                if (await config.dir.queryPermission({mode:'readwrite'})!=='granted') {
                    needsAccess = true;
                    message = 'Для изменения клипов верните доступ к папке.';
                }
                const {rows:found,skipped} = await (!quiet && store.refreshFolder || store.scan)(config.dir);
                list.push(...found);
                if (skipped) message += ' Пропущено неполных или повторяющихся записей — '+skipped;
            } catch (err) {
                needsAccess = err.name==='NotAllowedError';
                message = needsAccess ? 'Доступ к папке ограничен. Файлы не удалены.' :
                    'Папка недоступна. Подключите диск и нажмите «Обновить» или выберите папку заново.';
            }
        }
        if (seq!==generation) return;
        rows = list.sort((a,b)=>b.m.created-a.m.created);
        $('place').textContent = (config.mode?'Новые клипы · '+(config.mode==='local'?local:'Папка «'+config.dir.name+'»'):'')+
            (message?'　'+message:'');
        $('allow').hidden = !needsAccess;
        $('useFolder').hidden = !config.dir || config.mode==='folder';
        if (config.dir) $('useFolder').textContent = 'Сохранять в «'+config.dir.name+'»';
        render();
    }
    async function commit() {
        if (!pending || saving) return;
        const target = config;
        if (!target.mode || (target.mode==='folder' && await target.dir.queryPermission({mode:'readwrite'})!=='granted')) {
            if (target.dir) $('allow').hidden = false;
            $('choice').hidden = false;
            $('progress').textContent = 'Выберите хранилище или верните доступ к папке.';
            return;
        }
        if (saving || !pending || target!==config) return;
        saving = true;
        error('');
        $('commit').hidden = true;
        $('progress').textContent = 'Сохраняю клип…';
        try {
            await store.save(target,pending.m,pending.blob);
            const port = pending.port;
            pending = null;
            $('progress').textContent = 'Клип сохранён ✓';
            try { port.postMessage({saved:true}); } catch { /* player already closed */ }
        } catch (err) {
            $('progress').textContent = err.name==='QuotaExceededError' ?
                'Недостаточно места. Освободите место и повторите сохранение в этой вкладке.' :
                ['Duplicate','File changed'].includes(err.message) ?
                    'В папке уже есть другие данные. Они не изменены. Выберите другую папку.' :
                    'Проверьте доступ и свободное место. Не закрывая вкладку, повторите сохранение.';
            $('choice').hidden = $('commit').hidden = false;
        } finally { saving = false; }
        await refresh();
    }
    function guard(fn) {
        return async ()=>{
            try { await fn(); }
            catch (e) {
                if (e.name!=='AbortError') {
                    error('Хранилище недоступно. Проверьте разрешения и свободное место.');
                    $('choice').hidden = false;
                }
            }
        };
    }
    async function choose(value) {
        if (saving) return;
        await store.config(value);
        config = value;
        $('choice').hidden = true;
        error('');
        if (pending) await commit();
        else await refresh();
    }
    $('settings').onclick = ()=>{ $('choice').hidden = !$('choice').hidden; };
    $('folder').onclick = guard(async()=>{
        const dir = await window.showDirectoryPicker({mode:'readwrite',id:'animeplus'});
        await choose({mode:'folder',dir});
    });
    $('allow').onclick = guard(async()=>{
        if (await config.dir.requestPermission({mode:'readwrite'})!=='granted') throw new Error();
        error('');
        if (pending && config.mode==='folder') await commit();
        else await refresh();
    });
    $('useFolder').onclick = guard(async()=>{
        const dir = config.dir;
        if (await dir.requestPermission({mode:'readwrite'})!=='granted') throw new Error();
        await choose({mode:'folder',dir});
    });
    $('local').onclick = ()=>$('warning').showModal();
    $('cancel').onclick = ()=>$('warning').close();
    $('accept').onclick = guard(async()=>{
        $('warning').close();
        await choose({...config,mode:'local'});
    });
    $('commit').onclick = guard(commit);
    $('refresh').onclick = guard(()=>refresh());
    // Клип сохранили в другой вкладке: он появляется сам
    let stale;
    const catchUp = ()=>{
        clearTimeout(stale);
        stale = setTimeout(()=>{
            if (editing || saving || pending || receiving) return catchUp();
            store.get('config','storage').then(saved=>{
                if (saved) config = saved;
                return refresh({quiet:true});
            }).catch(()=>{});
        },400);
    };
    globalThis.chrome?.storage?.onChanged?.addListener((changes,area)=>{
        if (area==='local' && changes.ag_clips_revision) catchUp();
    });
    $('search').oninput = $('sort').onchange = render;
    let receiving = false;
    window.addEventListener('beforeunload',e=>{
        if (receiving || pending || saving) {
            e.preventDefault();
            e.returnValue = true;
        }
    });
    function receive(token,source) {
        const port = chrome.tabs.connect(source.tab,{frameId:source.frame,name:token});
        receiving = true;
        let m, size = 0, done = false;
        const chunks = [];
        const fail = ()=>{
            if (!done) {
                done = true;
                receiving = false;
                clearTimeout(timeout);
                chunks.length = 0;
                $('progress').textContent = 'Передача прервана. Откройте клип в плеере повторно.';
            }
        };
        const timeout = setTimeout(()=>{fail();port.disconnect();},Math.max(0,source.expires-Date.now()));
        port.onDisconnect.addListener(fail);
        port.onMessage.addListener(msg=>{
            try {
                if (done) return;
                if (!m) {
                    m = store.validate({...msg.meta,id:token,version:1,title:source.title,episode:source.episode,
                        site:source.site,source:source.source,bytes:msg.size,created:Date.now()});
                    m.duration = m.end-m.start;
                    $('title').textContent = label(m)+' · '+time(m.start)+' – '+time(m.end);
                } else {
                    const bin = atob(msg.data);
                    if (!bin.length || bin.length>393216 || size+bin.length>m.bytes) throw new Error();
                    const chunk = new Uint8Array(bin.length);
                    for (let i=0;i<bin.length;i++) chunk[i] = bin.charCodeAt(i);
                    chunks.push(chunk);
                    size += bin.length;
                }
                $('progress').textContent = 'Получаю клип · '+Math.floor(100*size/m.bytes)+'%';
                if (size<m.bytes) return port.postMessage({next:true});
                done = true;
                receiving = false;
                clearTimeout(timeout);
                pending = {port,m,blob:new Blob(chunks,{type:'video/mp4'})};
                chunks.length = 0;
                guard(commit)();
            } catch { fail(); port.disconnect(); }
        });
    }
    guard(async()=>{
        config = await store.get('config','storage') || {};
        $('choice').hidden = !!config.mode;
        const token = location.hash.slice(1);
        if (/^[a-f0-9-]{36}$/.test(token)) {
            const key = 'clip:'+token;
            const source = (await chrome.storage.session.get(key))[key];
            await chrome.storage.session.remove(key);
            history.replaceState(null,'',location.pathname);
            $('pending').hidden = false;
            if (source?.expires>Date.now()) receive(token,source);
            else $('progress').textContent = 'Срок передачи истёк. Откройте клип заново.';
        }
        await refresh();
    })();
})();
