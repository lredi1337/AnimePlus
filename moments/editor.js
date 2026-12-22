(() => {
    'use strict';
    const $=id=>document.getElementById(id), v=$('video'), track=$('track');
    const store=globalThis.MomentStore, trim=globalThis.ClipTrim;
    const say=s=>{ $('status').textContent=s; };
    const clamp=(x,l,h)=>Math.max(l,Math.min(h,x));
    const clock=t=>{
        const ms=Math.round(t*1000);
        return String(Math.floor(ms/60000)).padStart(2,'0')+':'+String(Math.floor(ms/1000)%60).padStart(2,'0')+'.'+String(ms%1000).padStart(3,'0');
    };
    let src,meta,base,min,max,a,b,frames,parsed,edge='a',drag,job,cache,settings,raf,loop=false;
    const abs=t=>clock(base+t);
    const percent=t=>100*t/max+'%';
    const nearest=t=>frames.reduce((x,y)=>Math.abs(y-t)<Math.abs(x-t)?y:x);
    const before=t=>frames.findLast(x=>x<t-0.00001)??0;
    const scrub=$('scrub');
    let finished=false, boundaryTimer, scrubPlaying=false, resumeAt;
    function cursor(t){
        const elapsed=clamp(t-a,0,b-a);
        $('head').style.left=percent(clamp(t,a,b));
        $('position').textContent=clock(elapsed)+' / '+clock(b-a);
        $('position').title='В серии · '+abs(a+elapsed);
        scrub.max=b-a;
        scrub.value=elapsed;
        scrub.setAttribute('aria-valuetext',clock(elapsed)+' из '+clock(b-a));
    }
    function seek(t){
        v.pause();
        resumeAt=undefined;
        finished=false;
        const target=clamp(t,a,b-0.000001);
        v.currentTime=target;
        cursor(target);
    }
    function adjust(t){
        if(t>=b)seek(before(b));
        else seek(t);
    }
    function stopClock(){
        clearTimeout(boundaryTimer);
        cancelAnimationFrame(raf);
    }
    function finish(){
        stopClock();
        if(loop && !document.hidden && !$('storage').open){
            v.currentTime=a;
            cursor(a);
            if(v.paused)resume();
            else tick();
        }else{
            seek(before(b));
            finished=true;
            cursor(b);
        }
    }
    function guard(){
        if(v.paused || v.seeking)return;
        const left=b-v.currentTime;
        if(left<=0)return finish();
        clearTimeout(boundaryTimer);
        boundaryTimer=setTimeout(guard,Math.max(4,left*1000/v.playbackRate));
    }
    function tick(){
        if(v.paused)return;
        if(!v.seeking && v.currentTime>=b)return finish();
        cursor(v.currentTime);
        raf=requestAnimationFrame(tick);
    }
    function resume(){
        if(job || !frames || $('storage').open || !v.paused)return;
        if(resumeAt!=null)adjust(resumeAt);
        if(finished || v.currentTime<a || v.currentTime>=b)v.currentTime=a;
        finished=false;
        v.play().catch(e=>{if(e.name!=='AbortError')say('Не удалось начать просмотр.');});
    }
    function toggle(){
        if(!v.paused)v.pause();
        else resume();
    }
    function playState(){
        $('play').textContent=v.paused?'▶':'Ⅱ';
        $('play').setAttribute('aria-label',v.paused?'Воспроизвести выделение':'Пауза');
    }
    v.onplay=()=>{
        playState();
        stopClock();
        if(v.currentTime<a||v.currentTime>=b)v.currentTime=a;
        tick();
    };
    v.onplaying=guard;
    v.onseeked=guard;
    v.onpause=()=>{
        if(!v.paused)return;
        playState();
        stopClock();
        if(!finished&&frames)cursor(v.currentTime);
    };
    v.onended=()=>{if(v.ended&&!finished)finish();};
    $('start').onclick=()=>{const playing=!v.paused;seek(a);if(playing)resume();};
    scrub.onpointerdown=()=>{scrubPlaying=!v.paused;v.pause();};
    scrub.oninput=()=>adjust(a+Number(scrub.value));
    scrub.onpointerup=()=>{if(scrubPlaying)resume();scrubPlaying=false;};
    scrub.onpointercancel=()=>{scrubPlaying=false;};
    document.addEventListener('visibilitychange',()=>{
        if(document.hidden){scrubPlaying=false;v.pause();}
    });
    // Что уже сохранено или скачано: остальное потеряется вместе с вкладкой
    let kept=null;
    const work=()=>JSON.stringify([a,b,$('caption').value.trim()]);
    const renamed=()=>!!cache?.saved && $('caption').value.trim()!==cache.caption;
    function saveState(){
        $('save').disabled=!!cache?.saved && !renamed();
        $('save').textContent=renamed()?'Сохранить название':'Сохранить клип';
    }
    $('caption').addEventListener('input',saveState);
    window.addEventListener('beforeunload',e=>{
        if(disposed || !frames || kept===null || (!job && work()===kept))return;
        e.preventDefault();
        e.returnValue=true;
    });
    function render(){
        $('selection').style.left=percent(a);
        $('selection').style.width=percent(b-a);
        $('a').value=abs(a);
        $('b').value=abs(b);
        $('length').textContent=(b-a).toFixed(3)+' с';
        $('edge').textContent=edge==='a'?'Начало':'Конец';
        for(const [id,t] of [['left',a],['right',b]]){
            const btn=$(id);
            btn.setAttribute('aria-valuemax',max);
            btn.setAttribute('aria-valuenow',t);
            btn.setAttribute('aria-valuetext',abs(t));
        }
        const match=cache?.a===a && cache.b===b;
        if(!match){
            cache=null;
            $('done').hidden=true;
        }
        saveState();
        say(cache?.saved?'Сохранено в «Мои клипы».':'');
        seek(edge==='a'?a:before(b));
    }
    function set(which,t){
        edge=which;
        if(edge==='a')a=clamp(nearest(t),Math.max(min,b-60),b-1);
        else b=clamp(nearest(t),a+1,Math.min(max,a+60));
        render();
    }
    function reset(){
        b=clamp(nearest(meta.at-base),Math.min(min+30,max),max);
        set('a',Math.max(min,b-30));
    }
    function step(d){
        const t=edge==='a'?a:b;
        const position=resumeAt??v.currentTime;
        set(edge,d<0?before(t):(frames.find(x=>x>t+0.00001)??max));
        // Show the trimmed frame, but remember where playback was paused.
        resumeAt=position;
    }
    $('prev').onclick=()=>step(-1);
    $('next').onclick=()=>step(1);
    $('reset').onclick=reset;
    for(const id of ['a','b']){
        $(id).onchange=e=>{
            const position=resumeAt??v.currentTime;
            const parts=e.target.value.trim().replace(',','.').split(':');
            if(parts.length>2 || parts.some(p=>!/^\d+(\.\d+)?$/.test(p)))render();
            else set(id,parts.reduce((n,s)=>n*60+Number(s),0)-base);
            adjust(position);
        };
        $(id).onkeydown=e=>{if(e.key==='Enter')e.target.blur();};
    }
    const point=e=>{
        const r=track.getBoundingClientRect();
        return clamp((e.clientX-r.left)/r.width,0,1)*max;
    };
    track.onpointerdown=e=>{
        if(e.button!==0 || drag)return;
        const mode=({left:'a',right:'b',selection:'move'})[e.target.id]||'seek';
        drag={id:e.pointerId,mode,t:point(e),a,b,position:resumeAt??v.currentTime,moved:false};
        track.setPointerCapture(e.pointerId);
        if(mode==='a'||mode==='b'){edge=mode;render();}
        else adjust(point(e));
    };
    track.onpointermove=e=>{
        if(drag?.id!==e.pointerId)return;
        const {mode,t}=drag,delta=point(e)-t;
        if(mode==='move'){
            if(!drag.moved && Math.abs(delta)*track.getBoundingClientRect().width/max<4)return;
            drag.moved=true;
            edge='a';
            const len=drag.b-drag.a;
            a=clamp(nearest(drag.a+delta),min,max-len);
            b=a+len;
            render();
        }else if(mode==='seek')adjust(point(e));
        else set(mode,drag[mode]+delta);
    };
    track.onlostpointercapture=()=>{
        if(!drag)return;
        if(drag.mode==='a'||drag.mode==='b')adjust(drag.position);
        if(drag.mode==='move'&&drag.moved)adjust(a+drag.position-drag.a);
        drag=null;
    };
    $('play').onclick=v.onclick=toggle;
    $('loop').onclick=()=>{loop=!loop;$('loop').setAttribute('aria-pressed',loop);};
    $('sound').onclick=()=>{v.muted=!v.muted;$('sound').textContent=v.muted?'Без звука':'Звук';};
    document.addEventListener('keydown',e=>{
        if(job || !frames || $('storage').open || e.target.tagName==='INPUT' || e.altKey || e.ctrlKey || e.metaKey)return;
        if(e.target===scrub && e.code!=='Space')return;
        if(e.code==='Space'){e.preventDefault();if(!e.repeat)toggle();}
        if(['ArrowLeft','ArrowRight'].includes(e.key)){
            e.preventDefault();
            if(e.target.id==='left')edge='a';
            if(e.target.id==='right')edge='b';
            step(e.key==='ArrowLeft'?-1:1);
        }
    });
    let sourceUrl, sampler, transfer, disposed=false;
    const chunks=[];
    const downloads=new Set();
    function detach(el){
        if(!el)return;
        el.onplay=el.onpause=el.onplaying=el.onerror=el.onloadedmetadata=el.onseeked=null;
        el.pause();
        el.removeAttribute('src');
        el.load();
    }
    function dispose(){
        if(disposed)return;
        disposed=true;
        job?.abort();
        stopClock();
        chunks.length=0;
        transfer?.disconnect();
        transfer=null;
        detach(sampler);
        detach(v);
        if(sourceUrl)URL.revokeObjectURL(sourceUrl);
        for(const url of downloads)URL.revokeObjectURL(url);
        downloads.clear();
        sourceUrl=sampler=parsed=frames=cache=drag=null;
        $('strip').width=0;
        $('studio').hidden=true;
    }
    function failEditor(reason){
        if(disposed)return;
        dispose();
        say(reason);
    }
    window.addEventListener('pagehide',dispose);
    window.addEventListener('pageshow',e=>{
        if(e.persisted && disposed)say('Редактор закрыт. Откройте его заново из плеера.');
    });
    $('done').onclick=()=>{
        if(job)return;
        dispose();
        say('Редактор закрыт. Эту вкладку можно закрыть.');
        window.close();
    };
    function thumbnails(url){
        const s=document.createElement('video'), canvas=$('strip'), ctx=canvas.getContext('2d');
        sampler=s;
        canvas.width=1920;
        s.muted=true;
        let i=0;
        const sample=()=>{s.currentTime=(i+0.5)*max/12;};
        s.onloadedmetadata=sample;
        s.onseeked=()=>{
            ctx.drawImage(s,i*160,0,160,90);
            if(++i<12)sample();
            else {detach(s);sampler=null;}
        };
        s.src=url;
    }
    async function ready(blob){
        const bytes=await blob.arrayBuffer();
        if(disposed)return;
        parsed=trim.parse(bytes);
        base=meta.start;
        min=meta.lead||0;
        max=meta.end-base;
        if(!(max-min>=1 && max<=120.001))throw new Error();
        frames=[min,...parsed.video.samples.map(s=>s.time).filter(t=>t>min+0.00001&&t<max).sort((x,y)=>x-y),max];
        $('meta').textContent=['Серия '+src.episode,meta.voice,abs(0)+' – '+abs(max),meta.partial&&'только просмотренная часть: этот плеер не отдаёт остальное'].filter(Boolean).join(' · ');
        $('caption').value=src.title+' · '+src.episode;
        for(let i=0;i<=6;i++){
            const label=document.createElement('span');
            label.textContent=abs(max*i/6).split('.')[0];
            $('scale').append(label);
        }
        const url=sourceUrl=URL.createObjectURL(blob);
        v.onerror=()=>failEditor('Браузер не смог воспроизвести видео.');
        v.onloadedmetadata=()=>{$('studio').hidden=false;reset();kept=work();thumbnails(url);};
        v.src=url;
    }
    function busy(on){
        for(const el of document.querySelectorAll('.viewer,section,aside > :not(#abort)'))el.inert=on;
        $('abort').hidden=!on;
    }
    async function output(save){
        if(job||disposed)return;
        v.pause();
        if(save&&renamed()){
            const caption=$('caption').value.trim();
            try {
                await store.update(cache.row,{caption});
                if(disposed)return;
                cache.caption=caption;
                kept=work();
                await store.notify?.();
                say('Название сохранено.');
            } catch {say('Не удалось сменить название. Проверьте доступ к папке.');}
            return saveState();
        }
        if(save&&!settings.mode)return $('storage').showModal();
        job=new AbortController();
        busy(true);
        let writing=false;
        try {
            if(save&&settings.mode==='folder'&&await settings.dir.requestPermission({mode:'readwrite'})!=='granted'){
                return $('storage').showModal();
            }
            if(!cache){
                say('Подготовка MP4…');
                const blob=await trim.trim(parsed,a,b,n=>say('Собираю клип · '+n+'%'),job.signal);
                job.signal.throwIfAborted();
                cache={a,b,blob,id:crypto.randomUUID()};
            }
            job.signal.throwIfAborted();
            const {blob,id}=cache;
            if(!save){
                const link=document.createElement('a');
                link.href=URL.createObjectURL(blob);
                link.download=($('caption').value.trim()||'AnimePlus')+'.mp4';
                const url=link.href;
                downloads.add(url);
                link.click();
                $('done').hidden=false;
                kept=work();
                setTimeout(()=>{if(downloads.delete(url))URL.revokeObjectURL(url);},60000);
                return say('MP4 готов. Проверьте загрузки браузера.');
            }
            writing=true;
            $('abort').hidden=true;
            const m={id,version:1,title:src.title,episode:src.episode,site:src.site,source:src.source,
                caption:$('caption').value.trim(),start:base+a,end:base+b,requestedStart:base+a,requestedEnd:base+b,
                duration:b-a,created:Date.now(),bytes:blob.size,width:v.videoWidth,height:v.videoHeight,
                player:meta.player,voice:meta.voice,season:meta.season};
            const dir=await store.save(settings,m,blob);
            globalThis.AgGuide?.mark('clip');
            if(disposed)return;
            $('done').hidden=false;
            cache.saved=true;
            cache.caption=m.caption;
            cache.row={m,dir};
            kept=JSON.stringify([a,b,m.caption]);
            saveState();
            say('Клип сохранён. Откройте «Мои клипы» для просмотра.');
        } catch(err){
            if(disposed)return;
            if(!writing)cache=null;
            say(job.signal.aborted?'Обработка отменена.':writing?'Не удалось записать клип. Проверьте место и доступ к папке.':
                'Не удалось собрать MP4. Проверьте поддержку H.264 в браузере.');
        } finally {job=null;busy(false);}
    }
    $('save').onclick=()=>output(true);
    $('download').onclick=()=>output(false);
    $('abort').onclick=()=>job?.abort();
    $('cancel').onclick=()=>$('storage').close();
    for(const mode of ['folder','local'])$(mode).onclick=async()=>{
        try{
            const config={...settings,mode};
            if(mode==='folder')config.dir=await window.showDirectoryPicker({mode:'readwrite'});
            await store.config(config);
            settings=config;
            $('storage').close();
            await output(true);
        }catch(e){if(e.name!=='AbortError'){$('storage').close();say('Не удалось настроить хранилище.');}}
    };
    async function init(){
        settings=await store.get('config','storage')||{};
        const token=location.hash.slice(1),key='clip:'+token;
        src=(await chrome.storage.session.get(key))[key];
        await chrome.storage.session.remove(key);
        history.replaceState(null,'',location.pathname);
        if(!(src?.expires>Date.now()))throw new Error();
        $('title').textContent=src.title;
        if(disposed)return;
        const port=transfer=chrome.tabs.connect(src.tab,{frameId:src.frame,name:token});
        let total=0,size=0,done=false;
        function fail(message){
            if(done)return;
            done=true;
            chunks.length=0;
            failEditor(message||'Передача прервалась. Откройте редактор заново из плеера.');
            transfer=null;
        }
        port.onDisconnect.addListener(()=>fail());
        const unsupported='Этот плеер отдаёт видео в формате, из которого клип пока не собрать. Попробуйте другой плеер.';
        const errors={
            changed:'Серия или озвучка изменилась. Откройте редактор заново.',
            manifest:'Плеер не показал адрес потока. Обновите страницу серии, запустите видео и повторите попытку.',
            tracks:'Не удалось сопоставить звук и видео с серией. Запустите её на несколько секунд и повторите попытку.',
            network:'Не удалось загрузить данные с сервера плеера. Обновите страницу серии и повторите попытку.',
            protected:'Защищённое видео нельзя сохранить как клип.',
            layout:'Этот плеер отдаёт видео в формате, из которого клип пока не собрать. Попробуйте другой плеер.',
            codec:'Для клипа нужны видео H.264 и звук AAC, а у этой серии другой формат. Попробуйте другое качество или плеер.',
            denied:'Этот плеер отдаёт для клипа только то, что уже загрузил сам. Посмотрите нужную сцену и нажмите «Создать клип» ещё раз.',
            size:'Отрывок слишком большой. Попробуйте снизить качество видео в плеере.',
            'Segment limit':'Сегменты потока слишком длинные для клипа.'
        };
        port.onMessage.addListener(msg=>{
            if(done||disposed)return;
            try{
                if(msg.error)return fail(errors[msg.error]||unsupported);
                if(msg.total)return say('Загружаю отрывок · '+msg.progress+' из '+msg.total);
                if(!meta){
                    meta=msg.meta;
                    total=msg.size;
                    if(!meta||!Number.isSafeInteger(total)||total<=0||total>96*1024*1024)throw new Error();
                }else{
                    const bytes=Uint8Array.from(atob(msg.data),x=>x.charCodeAt(0));
                    size+=bytes.length;
                    if(!bytes.length||bytes.length>393216||size>total)throw new Error();
                    chunks.push(bytes);
                }
                say('Подготовка видео · '+Math.floor(100*size/total)+'%');
                if(size<total)return port.postMessage({next:true});
                port.postMessage({saved:true});
                done=true;
                transfer=null;
                ready(new Blob(chunks,{type:'video/mp4'})).catch(()=>failEditor('Видео получено, но редактор не смог разобрать дорожки MP4.'));
                chunks.length=0;
            }catch{fail();}
        });
    }
    init().catch(()=>failEditor('Откройте серию и нажмите «Создать клип» в настройках плеера.'));
})();
