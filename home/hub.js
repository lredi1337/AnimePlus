// Home shares the popup's settings, voice subscriptions and Shikimori panel.
(()=>{
    'use strict';
    const {AgGuide,AgMusic,AgSites,AgLibrary,chrome}=window;
    const $=id=>document.getElementById(id);
    const panel=$('hub'),body=$('hubBody');
    const titles={sites:'Сайты',shiki:'Shikimori',voices:'Подписки на озвучки',help:'Помощь и отзывы',music:'Музыка из серии'};
    let generation=0,mode='';
    const el=(tag,text,cls)=>{
        const node=document.createElement(tag);
        if(text!=null)node.textContent=text;
        if(cls)node.className=cls;
        return node;
    };
    // Выпадающие меню шапки и библиотеки: щелчок мимо и Esc закрывают. Переключатели меню не закрывают
    for(const button of document.querySelectorAll('.menu-wrap>button')){
        const list=button.nextElementSibling;
        const open=on=>{
            list.hidden=!on;
            button.setAttribute('aria-expanded',String(on));
        };
        button.onclick=()=>{
            open(list.hidden);
            if(!list.hidden)list.querySelector('button:enabled,a')?.focus({preventScroll:true});
        };
        document.addEventListener('click',e=>{
            if(list.hidden||button.contains(e.target))return;
            const item=list.contains(e.target)?e.target.closest('button,a,label'):null;
            if(!list.contains(e.target)||item?.matches('[data-hub],a,#pickMany,#importToggle'))open(false);
        },true);
        button.parentElement.addEventListener('keydown',e=>{
            if(e.key!=='Escape'||list.hidden)return;
            e.stopPropagation();
            open(false);
            button.focus();
        });
    }
    const link=(text,url)=>{
        const a=el('a',text);
        a.href=url;
        a.target='_blank';
        a.rel='noopener';
        return a;
    };
    const row=(title,detail)=>{
        const item=el('div',null,'hub-row');
        const copy=el('div');
        copy.append(el('b',title));
        if(detail)copy.append(el('small',detail));
        item.append(copy);
        return item;
    };
    function fail(){
        $(panel.open?'hubError':'hubNotice').textContent='Не удалось выполнить действие. Попробуйте ещё раз.';
    }
    const guarded=fn=>async e=>{
        const button=e.currentTarget;
        button.disabled=true;
        try{await fn(button);}catch{fail();}finally{button.disabled=false;}
    };
    const action=(label,fn)=>{
        const b=el('button',label);
        b.onclick=guarded(fn);
        return b;
    };
    function updateToggle(settings={}){
        const enabled=settings.global_enabled!==false;
        $('homeToggle').setAttribute('aria-checked',String(enabled));
        $('homeToggle').title=enabled?'Выключить Anime+':'Включить Anime+';
        $('hubNotice').textContent=enabled?'':'Anime+ выключен на сайтах. Библиотека и клипы доступны.';
    }
    function count(list=[]){
        const ready=list.filter(item=>item.url).length;
        $('voiceCount').textContent=String(ready||list.length);
        $('voiceCount').hidden=!list.length;
        $('voiceCount').title=ready?'Вышло серий · '+ready:'Подписок · '+list.length;
    }
    const patterns=()=>AgSites.allHosts().flatMap(h=>['*://'+h+'/*','*://*.'+h+'/*']);
    const local=chrome?.storage?.local;
    $('homeToggle').onclick=guarded(async()=>{
        const {ag_settings={}}=await local.get('ag_settings');
        const enabled=ag_settings.global_enabled===false;
        await window.agPatchSettings({global_enabled:enabled});
        updateToggle({global_enabled:enabled});
        // As in the popup, apply the master switch to open player tabs.
        const tabs=await chrome.tabs.query({url:patterns()});
        await Promise.allSettled(tabs.map(tab=>chrome.tabs.reload(tab.id)));
    });
    function sites(data){
        const grid=el('div',null,'hub-sites');
        body.append(el('p','Название открывает сайт. Переключатель управляет Anime+ на этом сайте.'),grid);
        for(const site of AgSites.list){
            const custom=site.mirrors&&data.ag_site_home?.[site.id];
            const url=custom&&/^https:\/\//i.test(custom)&&AgSites.byUrl(custom)?.id===site.id?custom:site.home;
            const item=el('div',null,'hub-row');
            const a=link(site.name,url);
            a.append(el('small',new URL(url).hostname));
            const button=action('',async b=>{
                const {ag_settings={}}=await local.get('ag_settings');
                const map={...ag_settings.sites_enabled};
                if(b.getAttribute('aria-checked')==='true')map[site.id]=false;
                else delete map[site.id];
                await window.agPatchSettings({sites_enabled:map});
                b.setAttribute('aria-checked',String(map[site.id]!==false));
            });
            button.setAttribute('role','switch');
            button.setAttribute('aria-label','Anime+ · '+site.name);
            button.setAttribute('aria-checked',String(data.ag_settings?.sites_enabled?.[site.id]!==false));
            button.append(el('i'));
            item.append(a,button);
            grid.append(item);
        }
        body.append(el('p','Если сайт сменил адрес, откройте его и нажмите значок Anime+ в браузере, чтобы разрешить доступ.'));
    }
    function voices(list=[]){
        body.replaceChildren();
        if(!list.length)body.append(el('p','Пока нет подписок. В расписании выберите аниме и подпишитесь на нужную озвучку.'));
        for(const v of [...list].sort((a,b)=>Number(!!b.url)-Number(!!a.url))){
            const available=/^https:\/\//i.test(v.url)&&AgSites.byUrl(v.url);
            const item=row(v.russian||v.name,[v.voice,'Серия '+v.ep,available?'Вышла':v.state==='disabled'?'Сайт отключён':v.state==='expired'?'Не вышла за 14 дней':v.state==='missing'?'Нет на YummyAnime':'Ждём'].join(' · '));
            if(available)item.append(link('Смотреть',v.url));
            item.append(action(available?'Убрать':'Отписаться',async()=>{
                const res=await chrome.runtime.sendMessage({action:'voice_watch',remove:v.key});
                if(!res?.success)throw new Error();
            }));
            body.append(item);
        }
        body.append(link('Открыть расписание ↗','../schedule/schedule.html?pick=1'));
    }
    function help(data){
        const state=AgGuide.normalize(data[AgGuide.KEY]);
        const {done,total}=AgGuide.progress(state);
        const list=el('details'),summary=el('summary','Задания лисы · '+done+' из '+total);
        list.append(summary);
        for(const task of AgGuide.TASKS)list.append(row((state.tasks[task.id]?'✓ ':'○ ')+task.title,task.hint));
        list.append(action(state.questHidden?'Показать задания в попапе':'Скрыть задания в попапе',async b=>{
            state.questHidden=!state.questHidden;
            await AgGuide.patch({questHidden:state.questHidden});
            b.textContent=state.questHidden?'Показать задания в попапе':'Скрыть задания в попапе';
        }));
        const rate=link('Оценить Anime+ ↗',AgGuide.REVIEW_URL);
        rate.onclick=()=>AgGuide.patch({rated:true}).catch(fail);
        body.append(link('Написать нам ↗','../options/options.html#support'),rate,list);
    }
    async function music(data,seq){
        const select=el('select'),episode=el('input'),name=el('input');
        const choices=[],fields=el('div',null,'hub-music'),results=el('div');
        let revision=0;
        name.placeholder='Название аниме';
        name.maxLength=120;
        name.setAttribute('aria-label','Название аниме');
        episode.type='number';
        episode.min='1';
        episode.max='99999';
        episode.value='1';
        episode.setAttribute('aria-label','Номер серии');
        select.setAttribute('aria-label','Открытые серии и история');
        function add(title,ep,source,orig){
            if(!title)return;
            const n=Math.max(1,parseInt(ep,10)||1);
            if(choices.some(c=>c.title===title&&c.n===n))return;
            select.add(new Option(source+' · '+title+' · серия '+n,String(choices.length)));
            choices.push({title,n,orig});
        }
        async function search(){
            const query=name.value.trim(),ep=Number(episode.value);
            const request=++revision;
            results.replaceChildren();
            if(!query||!Number.isInteger(ep)||ep<1||ep>99999){
                results.append(el('p','Введите название аниме и номер серии.'));
                return;
            }
            const orig=choices.find(c=>c.title===query)?.orig;
            const current=()=>generation===seq&&revision===request;
            function draw(songs){
                results.replaceChildren();
                for(const kind of ['OP','ED']){
                    const song=AgMusic.pickSong(songs,kind,ep);
                    const q=AgMusic.songQuery(orig||query,kind,ep,song);
                    const item=row((kind==='OP'?'Опенинг ':'Эндинг ')+AgMusic.songNumber(song,ep),q);
                    const a=link('Искать на YouTube ↗',AgMusic.searchUrl(q));
                    item.append(a);
                    results.append(item);
                    if(songs.length)AgMusic.videoId(q).then(id=>{
                        if(id&&current()){a.href=AgMusic.watchUrl(id);a.textContent='Смотреть ↗';}
                    }).catch(()=>{});
                }
            }
            draw([]);
            try{
                const anime=await chrome.runtime.sendMessage({action:'resolve_shikimori_id',titles:[orig,query].filter(Boolean)});
                if(!anime?.id||!current())return;
                const songs=await chrome.runtime.sendMessage({action:'audio_song_list',id:anime.id});
                if(current()&&Array.isArray(songs)&&songs.length)draw(songs);
            }catch{ /* YouTube search stays available offline */ }
        }
        const choose=()=>{
            const c=choices[select.selectedIndex];
            if(!c)return;
            name.value=c.title;
            episode.value=c.n;
            search();
        };
        select.onchange=choose;
        for(const field of [name,episode]){
            field.onkeydown=e=>{if(e.key==='Enter')search();};
            field.oninput=()=>{revision++;results.replaceChildren();};
        }
        fields.append(name,el('span','Серия'),episode,action('Найти',search));
        body.append(el('p','Выберите открытую серию или тайтл из истории. Можно ввести название вручную.'),fields,results);
        const tabs=await chrome.tabs.query({currentWindow:true,url:patterns()}).catch(()=>[]);
        const candidates=tabs.filter(t=>AgSites.isEnabled(data.ag_settings||{},AgSites.byUrl(t.url)?.id)&&AgSites.byUrl(t.url)).sort((a,b)=>b.lastAccessed-a.lastAccessed).slice(0,12);
        const open=await Promise.all(candidates.map(t=>chrome.tabs.sendMessage(t.id,{type:'AG_GET_PAGE_INFO'},{frameId:0}).catch(()=>null)));
        if(generation!==seq)return;
        for(const info of open)if(info)add(info.title||info.origTitle,info.episode,'Открыто',info.origTitle);
        for(const item of data.ag_watch_history||[]){
            const last=AgLibrary.latestProgress(item.id,data.ag_shared_progress||{});
            add(item.russian||item.name,last?.[0]?.split('#')[1]||item.episodesWatched,'История',item.name);
        }
        if(choices.length){
            fields.before(select);
            if(!revision&&!fields.contains(document.activeElement))choose();
        }
    }
    async function show(key){
        const seq=++generation;
        mode=key;
        $('hubTitle').textContent=titles[key];
        $('hubError').textContent='';
        panel.dataset.mode=key;
        body.replaceChildren();
        if(!panel.open)panel.showModal();
        if(key==='shiki'){
            const frame=el('iframe');
            frame.title='Списки и профиль Shikimori';
            frame.src='../popup/popup.html?panel=shiki';
            body.append(frame);
            return;
        }
        const keys={sites:['ag_settings','ag_site_home'],voices:['ag_voice_watches_v1'],help:[AgGuide.KEY],
            music:['ag_watch_history','ag_shared_progress','ag_settings']};
        await AgSites.ready;
        const data=await local.get(keys[key]);
        if(seq!==generation)return;
        if(key==='sites')sites(data);
        if(key==='voices')voices(data.ag_voice_watches_v1);
        if(key==='help')help(data);
        if(key==='music')await music(data,seq);
    }
    $('hubClose').onclick=()=>panel.close();
    panel.onclose=()=>{generation++;mode='';body.replaceChildren();};
    for(const button of document.querySelectorAll('[data-hub]')){
        button.onclick=e=>{
            if(e.ctrlKey||e.metaKey||e.shiftKey)return;
            e.preventDefault();
            show(button.dataset.hub).catch(fail);
        };
    }
    local?.get(['ag_settings','ag_voice_watches_v1']).then(data=>{
        updateToggle(data.ag_settings);
        count(data.ag_voice_watches_v1);
        $('homeToggle').disabled=false;
    }).catch(fail);
    chrome?.storage?.onChanged?.addListener((changes,area)=>{
        if(area!=='local')return;
        if(changes.ag_settings)updateToggle(changes.ag_settings.newValue);
        if(changes.ag_voice_watches_v1){
            const list=changes.ag_voice_watches_v1.newValue;
            count(list);
            if(mode==='voices')voices(list);
        }
    });
    if(new URLSearchParams(location.search).get('music')==='1')show('music').catch(fail);
})();
