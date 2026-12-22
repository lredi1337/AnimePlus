// Общая проверка для расписания и подписок на отдельные серии.
(() => {
    'use strict';
    const cache = new Map();
    const normalize = value => String(value || '').toLowerCase().replace(/\s*\(\d+\s*эп\.?\)\s*$/u,'')
        .replace(/\s*\d+\s*\/\s*\d+\s*$/u,'').replace(/[^\p{L}\p{N}]+/gu,'');
    // YummyAnime возвращает «Озвучка AniLibria». Ключи уже сохранённых подписок не меняем.
    function studioLabel(value) {
        return String(value || '').trim()
            .replace(/^(?:озвучка|дубляж)(?:\s*[:–-]\s*|\s+)(?=\S)/iu,'')
            .replace(/\s*\(\d+\s*эп\.?\)\s*$/iu,'')
            .replace(/\s*\d+\s*\/\s*\d+(?:[.,]\d+)?[kк]?\s*$/iu,'').trim();
    }
    function studio(value) {
        const name = normalize(studioLabel(value));
        if (/^(?:anilibria|анилибрия)(?:tv|online)?$/.test(name)) return 'anilibria';
        if (/^(?:aniliberty|анилиберти)(?:tv|online)?$/.test(name)) return 'aniliberty';
        return name;
    }
    // В списке озвучек зрителя есть не только студии, но и виды перевода: «Дубляж» и «Subtitles»
    const kindOf = raw => /^\s*субтитры/iu.test(raw) ? 'subs' : /^\s*дубляж|дублированн/iu.test(raw) ? 'dub' : '';
    const wantedKind = voice => ({subtitles:'subs',субтитры:'subs',дубляж:'dub',дублированная:'dub'})[normalize(voice)];
    async function json(url,wait = 9000) {
        const response = await fetch(url,{credentials:'omit',signal:AbortSignal.timeout(wait)});
        if (!response.ok) throw new Error('HTTP error');
        return (await response.json()).response;
    }
    async function episodes(site, entry) {
        const id = String(entry.id);
        const titles = [...new Set([entry.russian,entry.name].filter(Boolean))];
        for (const title of titles) {
            const items = await json(site.home + '/api/search?q=' + encodeURIComponent(title) + '&limit=20');
            if (!Array.isArray(items)) throw new Error('Invalid result');
            const hit = items.find(item => String(item?.remote_ids?.shikimori_id) === id);
            if (!hit?.anime_url) continue;
            const slug = encodeURIComponent(hit.anime_url);
            const anime = await json(site.home + '/api/anime/' + slug + '?need_videos=true',25000); // у «Ван-Писа» ответ почти 5 МБ
            if (String(anime?.remote_ids?.shikimori_id) !== id || !Array.isArray(anime.videos)) throw new Error('Invalid title');
            return {
                url:site.home + '/catalog/item/' + slug,
                videos:anime.videos.map(v => [Number(v?.number), studioLabel(v?.data?.dubbing), kindOf(v?.data?.dubbing || '')])
            };
        }
        return null;
    }
    async function check(entry,voice,refresh = false) {
        const site = globalThis.AgSites.byId('yummy_ru');
        const {ag_settings:settings} = await chrome.storage.local.get(['ag_settings']);
        if (!globalThis.AgSites.isEnabled(settings || {},site.id)) return {state:'disabled'};
        if (!normalize(voice) || !Number(entry.id) || !Number(entry.ep)) return {state:'unknown'};
        const key = String(entry.id);
        let current = cache.get(key);
        if (!current || current.until < Date.now() || (refresh && current.done)) {
            current = {until:Date.now()+10*60000, promise:episodes(site,entry)};
            cache.set(key,current);
        }
        try {
            const data = await current.promise;
            current.done = true;
            if (!data) return {state:'missing'};
            const episode = data.videos.filter(([n]) => n === Number(entry.ep));
            if (episode.length && !episode.some(([,name]) => name)) return {state:'unknown'};
            const available = [...new Set(episode.map(([,name])=>name).filter(Boolean))];
            const target = studio(voice), kind = wantedKind(voice);
            const found = episode.some(([,name,type]) => (kind && type === kind) || (target && studio(name) === target));
            return {state:found ? 'ready' : 'unlisted',
                url:data.url,available};
        } catch {
            cache.delete(key);
            return {state:'unknown'};
        }
    }
    const key = 'ag_voice_watches_v1';
    const watchId = (entry,voice) => JSON.stringify([Number(entry.id),Number(entry.ep),normalize(voice)]);
    globalThis.AgScheduleVoices = {check,normalize,key,watchId};
    if (typeof window !== 'undefined') return;

    const alarmName = 'ag_voice_watch';
    const read = async () => (await chrome.storage.local.get([key]))[key] || [];
    async function refresh(rows) {
        const count = rows.filter(r => r.url).length;
        await chrome.action?.setBadgeText({text:count ? String(count) : ''});
        if (!rows.some(r => !r.url && r.state !== 'expired')) await chrome.alarms.clear(alarmName);
        else if (!await chrome.alarms.get(alarmName)) {
            await chrome.alarms.create(alarmName,{delayInMinutes:1,periodInMinutes:5});
        }
    }
    let queue = Promise.resolve();
    function change(fn) {
        const task = queue.then(async () => {
            const rows = await read();
            const result = fn(rows);
            if (!result.success) return result;
            await chrome.storage.local.set({[key]:rows});
            await refresh(rows);
            return result;
        });
        queue = task.catch(() => {});
        return task;
    }
    globalThis.AgScheduleVoices.update = ({entry,voice,remove},sender) => {
        if (!sender.url?.startsWith(chrome.runtime.getURL(''))) return {success:false};
        return change(rows => {
            if (remove) {
                const index = rows.findIndex(r => r.key === remove);
                if (index >= 0) rows.splice(index,1);
            } else {
                if (!Number.isSafeInteger(entry?.id) || entry.id <= 0 || !Number.isSafeInteger(entry.ep) || entry.ep <= 0 ||
                    !Number.isFinite(entry.at) || !normalize(voice) || !(entry.russian || entry.name)) return {success:false};
                const id = watchId(entry,voice);
                // Подписка истекла: новая начинает отсчёт заново
                const old = rows.findIndex(r => r.key === id);
                if (old >= 0 && rows[old].state !== 'expired') return {success:true};
                if (old >= 0) rows.splice(old,1);
                if (rows.length >= 30) return {success:false,full:true};
                const {ep,at,name,russian} = entry;
                rows.push({key:id,id:entry.id,ep,at,name,russian,voice,created:Date.now(),checked:0});
            }
            return {success:true};
        });
    };
    async function poll() {
        await globalThis.AgSites.ready;
        const now = Date.now();
        const next = (await read()).filter(r => !r.url && r.state !== 'expired' && r.at <= now && now-r.checked >= 15*60000)
            .sort((a,b) => a.checked-b.checked)[0];
        if (!next) return;
        const expired = now - Math.max(next.at,next.created) >= 14*86400000;
        const result = expired ? null : await check(next,next.voice);
        await change(rows => {
            const i = rows.findIndex(r => r.key === next.key && r.created === next.created);
            if (i < 0) return {success:false};
            if (expired) rows[i].state = 'expired';
            else {
                rows[i].checked = now;
                rows[i].state = result.state;
                if (result.state === 'ready') rows[i].url = result.url;
            }
            return {success:true};
        });
    }
    chrome.alarms.onAlarm.addListener(alarm => {
        if (alarm.name === alarmName) return poll().catch(() => {});
    });
    const restore = () => read().then(refresh).catch(() => {});
    chrome.runtime.onStartup.addListener(restore);
    chrome.runtime.onInstalled.addListener(restore);
})();
