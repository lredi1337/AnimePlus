(() => {
    'use strict';
    const $ = id => document.getElementById(id);
    const { AgGuideFox, AgSites } = window;
    const nav = [...document.querySelectorAll('.vnav button')];
    for (const tab of nav) {
        tab.onclick = () => {
            for (const other of nav) {
                other.setAttribute('aria-pressed', String(tab === other));
                $('page' + other.dataset.page).hidden = tab !== other;
            }
            if (!$('sitesPanel').hidden) $('sitesToggle').click();
            $('help17').open = false;
            $('extBody').scrollTop = 0;
            $('popupApp').scrollTop = 0;
        };
    }
    // На низком экране Chrome даёт окну меньше высоты, чем нужно. Без подгонки прокручивается вся страница
    // вместе с шапкой и меню. Сразу после открытия окно ещё растёт, поэтому совсем маленькую высоту пропускаем
    const FULL_HEIGHT = 576, MIN_HEIGHT = 300;
    window.agFitPopup = () => {
        const low = window.innerHeight >= MIN_HEIGHT && window.innerHeight < FULL_HEIGHT;
        document.documentElement.classList.toggle('low-popup',low);
        $('popupApp').style.height = low ? window.innerHeight + 'px' : '';
    };
    if (window.parent === window) setTimeout(window.agFitPopup,400);
    $('help17').addEventListener('keydown',event=>{
        if (event.key !== 'Escape' || !$('help17').open) return;
        event.preventDefault();
        $('help17').open = false;
        $('help17').querySelector('summary').focus();
    });
    $('fox17').innerHTML = AgGuideFox.svg('wink');
    $('pickFox').innerHTML = AgGuideFox.svg('think');
    // Новичку без истории главная предлагает «Обзор»: сами функции живут только там
    $('welcome17').onclick = () => nav[1].click();

    const local = chrome.storage.local;
    const message = text => { $('message17').textContent = text; };
    const name = t => t.russian || t.name;
    const safe = url => /^https:\/\//i.test(url) && AgSites.byUrl(url);
    const format = n => Math.floor(n / 60).toString().padStart(2, '0') + ':' + String(Math.floor(n % 60)).padStart(2, '0');
    const actions = {
        Schedule:['Расписание','calendar'],Clips:['Мои клипы','clips'],Music:['Музыка','music'],
        Pick:['Подбор','compass'],Random:['Случайное','dice'],Top:['Топ аниме','trophy']
    };
    const quickKey='ag_quick_actions_v1';
    const dialog=$('quickDialog');
    let historyEntries=[];
    let selected=['Schedule','Clips','Music'], draft;
    const icon=k=>window.AgUI?.icon(k,20)||'';
    function revealMusic(){
        if(!$('page1').hidden && $('btnMusic').getAttribute('aria-expanded')==='true'){
            $('panelMusic').scrollIntoView?.({block:'nearest'});
        }
    }
    // Called after the toggle listener.
    $('btnMusic').addEventListener('click',()=>setTimeout(revealMusic,0));
    $('help17').addEventListener('toggle',()=>{
        if($('help17').open)$('help17').scrollIntoView?.({block:'nearest'});
    });
    function run(key) {
        const target=$('btn'+key);
        if(key==='Music'){
            nav[1].click();
            if(target.getAttribute('aria-expanded')!=='true')target.click();
            else revealMusic();
            return;
        }
        target.click();
    }
    function renderQuick(edit=false) {
        const box=$(edit?'quickOptions':'quickRow');
        box.replaceChildren();
        for (const key of edit?Object.keys(actions):selected) {
            const [text,glyph]=actions[key];
            const button=document.createElement('button');
            button.dataset.action=key;
            button.innerHTML=icon(glyph);
            button.append(text);
            if(key==='Clips'){
                button.title=$('btnClips').title;
                button.append(' ', $('btnClips').querySelector('.clip-beta').cloneNode(true));
            }
            if(edit){
                const pinned=draft.includes(key);
                button.setAttribute('aria-pressed',String(pinned));
                button.disabled=!pinned && draft.length===3;
                button.onclick=()=>{
                    draft=pinned?draft.filter(x=>x!==key):draft.concat(key);
                    renderQuick(true);
                    box.children[Object.keys(actions).indexOf(key)].focus();
                };
            }else button.onclick=()=>run(key);
            box.append(button);
        }
        if(edit){
            $('saveQuick').disabled=draft.length!==3;
            $('quickHint').textContent=draft.length===3?'Снимите галочку, чтобы заменить кнопку.':'Выберите три действия · '+draft.length+' из 3';
        }
    }
    $('editQuick').onclick=()=>{
        draft=selected.slice();
        renderQuick(true);
        dialog.showModal();
    };
    $('cancelQuick').onclick=()=>dialog.close();
    $('saveQuick').onclick=async()=>{
        try{
            await local.set({[quickKey]:draft});
            selected=draft.slice();
            renderQuick();
            dialog.close();
        }catch{$('quickHint').textContent='Не удалось сохранить выбор.';}
    };
    const mark='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 21V4Q5 3 7 3H17Q19 3 19 4V21L12 16Z"/></svg>';
    $('historySave').innerHTML=$('liveSave').innerHTML=mark;
    window.agPopupPlayer=tab=>{
        chrome.tabs.sendMessage(tab.id,{type:'AG_POPUP_PLAYER',cmd:'info'},info=>{
            if(chrome.runtime.lastError || !info?.key || !info.duration)return;
            const live=$('liveCard');
            $('liveTitle').textContent=info.title||'Текущая серия';
            $('liveMeta').textContent=info.meta||AgSites.byUrl(tab.url)?.name;
            // Ссылка со сведениями со страницы точнее названия из плеера (popup.js)
            $('liveSave').href=window.agCardHref||'../home/home.html?q='+encodeURIComponent(info.title||'');
            $('liveSave').hidden=!info.title;
            $('liveTime').textContent=format(info.time)+' / '+format(info.duration);
            $('liveProgress').style.width=Math.min(100,100*info.time/info.duration)+'%';
            function send(cmd){
                chrome.tabs.sendMessage(tab.id,{type:'AG_POPUP_PLAYER',cmd,key:info.key},reply=>{
                    if(!chrome.runtime.lastError&&reply?.ok)window.close();
                    else $('liveMeta').textContent='Откройте попап заново после запуска серии';
                });
            }
            $('makeClip').onclick=()=>send('clip');
            $('goOpening').onclick=()=>run('Music');
            $('goVoice').hidden=!(info.choices>1);
            $('voiceLabel').textContent='Озвучка'+(info.voice?' · '+info.voice:'');
            $('goVoice').onclick=()=>send('voices');
            $('showRecent').onclick=()=>{
                $('page0').classList.toggle('with-history');
                $('showRecent').textContent=$('page0').classList.contains('with-history')?'Свернуть историю':'История просмотра';
            };
            $('episodeTools').hidden=live.hidden=false;
            renderRecent();
        });
    };
    function row(title, subtitle, url) {
        const link = document.createElement(safe(url) ? 'a' : 'div');
        link.className = 'recent-row';
        if (link.tagName === 'A') {
            link.href = url;
            link.target = '_blank';
            link.rel = 'noopener';
            link.title = 'Открыть страницу аниме';
        }
        const label = document.createElement('b');
        label.textContent = title;
        label.title = title;
        const meta = document.createElement('small');
        meta.textContent = subtitle;
        link.append(label, meta);
        return link;
    }

    function renderWatches(items) {
        $('voices17').hidden = !items.length;
        const box = $('voiceRows17');
        box.replaceChildren();
        for (const item of [...items].sort((a,b) => Number(!!b.url)-Number(!!a.url))) {
            const wrap = document.createElement('div');
            wrap.className = 'moment-row';
            const status = item.url ? 'Вышла' : item.state === 'disabled' ? 'Сайт отключён' : item.state === 'expired' ? 'Не вышла за 14 дней' : item.state === 'missing' ? 'Нет на YummyAnime' : 'Ждём';
            const link = row(item.russian || item.name,status+' · серия '+item.ep+' · '+item.voice,item.url);
            const remove = document.createElement('button');
            remove.textContent = '×';
            remove.setAttribute('aria-label',(item.url ? 'Убрать' : 'Отменить подписку')+' · '+link.textContent);
            remove.onclick = async () => {
                remove.disabled = true;
                const result = await chrome.runtime.sendMessage({action:'voice_watch',remove:item.key}).catch(() => null);
                if (!result?.success) remove.disabled = false;
            };
            wrap.append(link,remove);
            box.append(wrap);
        }
    }

    async function init() {
        await AgSites.ready;
        const data = await local.get(['ag_watch_history','ag_shared_progress','ag_settings','ag_voice_watches_v1',quickKey]);
        const saved=data[quickKey];
        if(Array.isArray(saved)&&saved.length===3&&new Set(saved).size===3&&saved.every(k=>Object.hasOwn(actions,k)))selected=saved;
        renderQuick();
        renderWatches(data.ag_voice_watches_v1 || []);
        const history = (data.ag_watch_history || []).filter(t => t && name(t));
        const latest = t => window.AgLibrary.latestProgress(t.id,data.ag_shared_progress);
        $('showRecent').hidden=!history.length;
        historyEntries=history.map(item=>makeEntry(item,latest,data));
        renderRecent();
    }
    function renderRecent(){
        const history=historyEntries.slice($('liveCard').hidden?1:0);
        $('recent17').replaceChildren();
        if(history.length){
            const heading = document.createElement('h3');
            heading.textContent = 'Недавно смотрели';
            if(history.length>2){
                const expand=document.createElement('button');
                expand.textContent='Вся история ›';
                expand.onclick=()=>{
                    const all=$('recent17').classList.toggle('all');
                    expand.textContent=all?'Свернуть':'Вся история ›';
                };
                heading.append(expand);
            }
            $('recent17').append(heading);
        }
        $('recent17').append(...history);
    }
    function makeEntry(item,latest,data) {
            const pos = latest(item);
            const detail = pos && pos[1].position > 0 ? 'Серия ' + pos[0].split('#')[1] + ' · ' + format(pos[1].position) : safe(item.url)?.name || '';
            const entry = row(name(item), detail, item.url);
            const site = safe(item.url);
            if (site && !AgSites.isEnabled(data.ag_settings || {},site.id)) {
                const query = window.AgLibrary.valid(item.id) ? 'anime=' + Number(item.id) : 'q=' + encodeURIComponent(name(item));
                entry.href = '../home/home.html?' + query;
                entry.title = 'Сайт отключён. Выбрать другой источник в Home';
            }
            const cover=document.createElement('img');
            cover.alt='';
            cover.src=/^https:\/\//i.test(item.poster)?item.poster:'../home/sunset.svg';
            cover.onerror=()=>{cover.onerror=null;cover.src='../home/sunset.svg';};
            entry.prepend(cover);
            return entry;
    }
    let shelfRevision = 0;
    async function shelf() {
        const lib = window.AgLibrary;
        const revision = ++shelfRevision;
        const box = $('local17');
        try {
            const entries = lib.ordered(await lib.read());
            if (revision !== shelfRevision) return;
            $('count17').textContent = ' · ' + entries.length;
            box.replaceChildren();
            if (!entries.length) box.textContent = 'Начните смотреть аниме, и оно появится здесь само.';
            for (const item of entries.slice(0,3)) {
                const link = document.createElement('a');
                link.href = '../home/home.html?anime=' + item.id + '#library';
                link.target = '_blank';
                link.rel = 'noopener';
                const label = document.createElement('b');
                label.textContent = (item.favorite ? '♥ ' : '') + item.ru;
                const status = document.createElement('small');
                status.textContent = lib.statuses[item.status];
                link.append(label,status);
                box.append(link);
            }
        } catch {
            box.textContent = 'Не удалось прочитать библиотеку.';
        }
    }
    if (window.AgLibrary) {
        shelf();
        chrome.storage.onChanged?.addListener((changes,area) => {
            if (area === 'local' && window.AgLibrary.key in changes) shelf();
        });
    }
    if (window.AgLibrarySync) window.AgLibrarySync.mount($('librarySync'), { onlyQuestion: true });
    init().catch(() => message('Не удалось загрузить историю.'));
    chrome.storage.onChanged?.addListener((changes,area) => {
        if (area === 'local' && changes.ag_voice_watches_v1) renderWatches(changes.ag_voice_watches_v1.newValue || []);
    });
})();
