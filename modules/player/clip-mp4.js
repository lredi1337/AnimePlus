// Собирает отрывок серии для редактора клипов. Источник — тот поток, который играет сам плеер:
// HLS fMP4 (Alloha), HLS TS (Kodik, Parlorate), DASH кусками (Aksor, AniBoom) и одним файлом (CVH), обычный MP4 (AnimeVost).
(() => {
    'use strict';
    const check = ok => { if (!ok) throw new Error('Unsupported clip source'); };
    function boxes(v, parent = {at:-8,end:v.byteLength}) {
        const list = [];
        for (let at = parent.at+8; at < parent.end;) {
            const size = v.getUint32(at);
            check(size >= 8 && at+size <= parent.end);
            const type = String.fromCharCode(...new Uint8Array(v.buffer,at+4,4));
            list.push({type,at,end:at+size});
            at += size;
        }
        return list;
    }
    function one(list,type) {
        const matches = list.filter(b=>b.type === type);
        check(matches.length === 1);
        return matches[0];
    }
    // Кусок может состоять из нескольких пар moof+mdat (CVH). Каждая пара — отдельный фрагмент
    function fragments(buffer) {
        const list = boxes(new DataView(buffer)), out = [];
        list.forEach((b,i)=>{
            if(b.type !== 'moof')return;
            check(list[i+1]?.type === 'mdat');
            out.push(buffer.slice(b.at,list[i+1].end));
        });
        check(out.length);
        return out;
    }
    function mux(init,sharedStart) {
        const header = new DataView(init);
        const top = boxes(header);
        one(top,'ftyp');
        const movie = boxes(header,one(top,'moov'));
        one(movie,'mvex');
        const tracks = new Map();
        for (const track of movie.filter(b=>b.type === 'trak')) {
            const children = boxes(header,track);
            const tk = one(children,'tkhd').at;
            const id = header.getUint32(tk+(header.getUint8(tk+8) ? 28 : 20));
            const media = boxes(header,one(children,'mdia'));
            const md = one(media,'mdhd').at;
            const scale = header.getUint32(md+(header.getUint8(md+8) ? 28 : 20));
            const kind = header.getUint32(one(media,'hdlr').at+16);
            check(scale && id && !tracks.has(id));
            tracks.set(id,{scale,kind});
        }
        const kinds = [...tracks.values()].map(t=>t.kind);
        check(kinds.length === 2 && kinds.includes(0x76696465) && kinds.includes(0x736f756e));
        check(!/encv|enca|pssh/.test(new TextDecoder('latin1').decode(init)));
        const pieces = [init];
        let seq = 0, origin=sharedStart;
        return {
            append(source) {
                for(const buffer of fragments(source))this.add(buffer);
            },
            add(buffer) {
                const v = new DataView(buffer);
                const list = boxes(v);
                const moof = one(list,'moof'), data = one(list,'mdat');
                check(moof.end === data.at && data.end > data.at+8);
                const children = boxes(v,moof);
                v.setUint32(one(children,'mfhd').at+12,++seq);
                const times = new Map();
                for (const traf of children.filter(b=>b.type === 'traf')) {
                    const fields = boxes(v,traf);
                    const tf = one(fields,'tfhd').at;
                    let flags = v.getUint32(tf+8);
                    // С одной дорожкой смещения и так считаются от начала moof
                    if(!(flags & 0x20001) && children.filter(b=>b.type==='traf').length===1)v.setUint32(tf+8,flags|=0x20000);
                    check((flags & 0x20000) && !(flags & 1) && !fields.some(b=>b.type === 'senc'));
                    const id = v.getUint32(tf+12);
                    check(tracks.has(id) && !times.has(id));
                    const t = one(fields,'tfdt').at;
                    const wide = v.getUint8(t+8) === 1;
                    const ticks = wide ? Number(v.getBigUint64(t+12)) : v.getUint32(t+12);
                    check(Number.isSafeInteger(ticks));
                    times.set(id,{ticks,t,wide});
                }
                check(times.size === (sharedStart===undefined?2:1));
                // One shared offset preserves the relative delay between audio and video.
                origin ??= Math.min(...Array.from(times,([id,x])=>x.ticks/tracks.get(id).scale));
                for (const [id,{ticks,t,wide}] of times) {
                    const track = tracks.get(id);
                    const time = ticks-Math.round(origin*track.scale);
                    check(time >= 0 && !(time <= track.last));
                    track.last = time;
                    if (wide) v.setBigUint64(t+12,BigInt(time));
                    else v.setUint32(t+12,time);
                }
                pieces.push(new Uint8Array(buffer,moof.at,data.end-moof.at));
            },
            file() { check(seq); return new Blob(pieces,{type:'video/mp4'}); }
        };
    }
    function plan(text,url,duration,a,b,limit=60) {
        check(/^#EXTM3U/.test(text) && text.includes('#EXT-X-ENDLIST') &&
            !/#EXT-X-(?:KEY|SESSION-KEY|GAP|DISCONTINUITY|BYTERANGE|STREAM-INF)|BYTERANGE=/i.test(text) &&
            (text.match(/#EXT-X-MAP:/g)?.length??0) <= 1);
        const {segments,init,total} = globalThis.AgLookahead.parseMedia(text,url);
        check(Math.abs(total-duration)<1.5 && segments.every(s=>s.dur>0 && Number.isFinite(s.dur)));
        const chosen = segments.filter(s=>s.at+s.dur>a+0.001 && s.at<b-0.001);
        const start = chosen[0]?.at, last = chosen.at(-1);
        const end = last?.at+last?.dur;
        if (end-start>limit+0.001) throw new RangeError('Segment limit');
        check(a>=0 && b<=duration && b-a>=1 && chosen.length<=120);
        return {start,end,init,ts:!init,chosen,segments};
    }
    // Видео должно совпасть с серией по длине. Звук бывает длиннее: у Aksor на 1,01 с
    const SLACK={video:1.5,audio:5};
    // Only static, unprotected DASH with observed AVC and AAC renditions.
    async function dashPlan(xml,url,duration,a,b,limit,resources,read) {
        const fail=code=>{throw new Error(code);};
        if (/<!DOCTYPE|<(\w+:)?ContentProtection\b/i.test(xml)) fail('protected');
        const doc=new DOMParser().parseFromString(xml,'application/xml');
        const list=(el,tag)=>Array.from(el.children).filter(n=>n.localName===tag);
        const root=doc.documentElement, periods=list(root,'Period');
        if(root.localName!=='MPD'||root.getAttribute('type')==='dynamic'||periods.length!==1)fail('layout');
        const recent=new Map();
        // CVH просит части одного файла параметром bytes: сам файл тот же
        const plain=name=>name.replace(/([?&])bytes=\d+-\d+&?/,'$1').replace(/[?&]$/,'');
        resources.map(plain).forEach((name,i)=>{if(!recent.has(name))recent.set(name,i);});
        const tracks={};
        let count=0;
        for(const group of list(periods[0],'AdaptationSet')){
            for(const rep of list(group,'Representation')){
                const attr=k=>rep.getAttribute(k)||group.getAttribute(k)||'';
                const kind=attr('contentType')||attr('mimeType').split('/')[0];
                if(kind!=='video'&&kind!=='audio')continue;
                if(attr('codecs')&&!(kind==='video'?/^avc1/i:/^mp4a\.40/i).test(attr('codecs')))continue;
                const outer=list(group,'SegmentTemplate')[0], inner=list(rep,'SegmentTemplate')[0];
                const get=k=>inner?.getAttribute(k)??outer?.getAttribute(k);
                const timeline=(inner&&list(inner,'SegmentTimeline')[0])||(outer&&list(outer,'SegmentTimeline')[0]);
                const single=list(rep,'SegmentBase')[0], index=single?.getAttribute('indexRange'), head=single&&list(single,'Initialization')[0]?.getAttribute('range');
                const whole=/^\d+-\d+$/.test(index||'')&&/^\d+-\d+$/.test(head||'')&&!Number(single.getAttribute('presentationTimeOffset')||0);
                if(!whole&&(!timeline||!get('media')||!get('initialization')||Number(get('presentationTimeOffset')||0)))continue;
                let base=url;
                for(const node of [root,periods[0],group,rep]){
                    const path=list(node,'BaseURL')[0]?.textContent.trim();
                    if(path)base=new URL(path,base).href;
                }
                if(whole){
                    const seenAt=recent.get(plain(base))??Infinity;
                    if(seenAt<(tracks[kind]?.rank??Infinity))tracks[kind]={init:{url:base,range:head},index,rank:seenAt};
                    continue;
                }
                const scale=Number(get('timescale')||1);
                let num=Number(get('startNumber')??1),time=0,rank=Infinity;
                const expand=pattern=>{
                    const values={RepresentationID:attr('id'),Number:num,Time:time,Bandwidth:attr('bandwidth')};
                    const path=pattern.replace(/\$(RepresentationID|Number|Time|Bandwidth)(?:%0(\d{1,2})d)?\$/g,
                        (_,k,w)=>String(values[k]).padStart(Number(w)||0,'0'));
                    check(!path.includes('$'));
                    return new URL(path,base).href;
                };
                const init=expand(get('initialization')),segments=[];
                check(scale>0&&Number.isSafeInteger(scale)&&Number.isSafeInteger(num));
                for(const s of list(timeline,'S')){
                    const d=Number(s.getAttribute('d')), r=Number(s.getAttribute('r')||0);
                    if(s.hasAttribute('t')&&Math.abs(Number(s.getAttribute('t'))-time)>1)fail('layout');
                    check(Number.isSafeInteger(d)&&d>0&&Number.isSafeInteger(r)&&r>=0);
                    for(let i=0;i<=r;i++){
                        check(++count<=40000 && Number.isSafeInteger(time+d));
                        const name=expand(get('media'));
                        rank=Math.min(rank,recent.get(name)??Infinity);
                        segments.push({url:name,at:time/scale,end:(time+d)/scale});
                        time+=d;
                        num++;
                    }
                }
                if(rank<(tracks[kind]?.rank??Infinity)&&Math.abs(time/scale-duration)<SLACK[kind])
                    tracks[kind]={init,segments,rank};
            }
        }
        if(!tracks.audio||!tracks.video)fail('tracks');
        for(const track of Object.values(tracks)){
            if(!track.index)continue;
            const file=track.init.url, table=await read(file,1024*1024,track.index);
            track.segments=globalThis.AgLookahead.parseSidx(table,file,Number(track.index.split('-')[1])).map(s=>({...s,end:s.at+s.dur}));
            if(!track.segments.length||Math.abs(track.segments.at(-1).end-duration)>=SLACK[track===tracks.video?'video':'audio'])fail('tracks');
        }
        const chosen=tracks.video.segments.filter(s=>s.end>a+0.001&&s.at<b-0.001);
        const start=chosen[0]?.at,end=chosen.at(-1)?.end;
        const audio=tracks.audio.segments.filter(s=>s.end>start+0.001&&s.at<end-0.001);
        check(chosen.length&&audio.length&&chosen.length+audio.length<=260);
        if(end-Math.min(start,audio[0].at)>limit+0.001)fail('Segment limit');
        return {dash:true,rank:Math.max(tracks.video.rank,tracks.audio.rank),start,end,
            tracks:[{init:tracks.video.init,chosen},{init:tracks.audio.init,chosen:audio}]};
    }

    // FFmpeg DASH often uses track ID 1 in both files. Rewrite tkhd, trex and
    // tfhd together. Keep each moof adjacent to its mdat so trun offsets survive.
    function dashHeader(buffer,id,movieRate) {
        const v=new DataView(buffer),top=boxes(v),movie=boxes(v,one(top,'moov'));
        const trak=one(movie,'trak'),children=boxes(v,trak),media=boxes(v,one(children,'mdia'));
        const tk=one(children,'tkhd').at,md=one(media,'mdhd').at;
        const trex=one(boxes(v,one(movie,'mvex')),'trex');
        const mvhd=one(movie,'mvhd');
        const field=tk+(v.getUint8(tk+8)?28:20),original=v.getUint32(field);
        check(v.getUint32(one(media,'hdlr').at+16)===(id===1?0x76696465:0x736f756e));
        check(original&&v.getUint32(trex.at+12)===original);
        check(!/encv|enca|pssh/.test(new TextDecoder('latin1').decode(buffer)));
        v.setUint32(field,id);
        v.setUint32(trex.at+12,id);
        v.setUint32(mvhd.end-4,3);
        const rate=v.getUint32(mvhd.at+(v.getUint8(mvhd.at+8)?28:20));
        check(rate && !v.getUint8(tk+8));
        if(movieRate && movieRate!==rate){
            // tkhd and edit durations use movie units. Media times stay in mdhd units.
            const convert=p=>v.setUint32(p,Math.round(v.getUint32(p)*movieRate/rate));
            convert(tk+28);
            const edits=children.find(b=>b.type==='edts');
            if(edits){
                const el=one(boxes(v,edits),'elst');
                const n=v.getUint32(el.at+12);
                check(!v.getUint8(el.at+8)&&n<=2&&el.at+16+n*12<=el.end);
                for(let i=0;i<n;i++)convert(el.at+16+i*12);
            }
        }
        const raw=x=>new Uint8Array(buffer,x.at,x.end-x.at);
        return {id,original,scale:v.getUint32(md+(v.getUint8(md+8)?28:20)),
            rate,
            ftyp:raw(one(top,'ftyp')),mvhd:raw(mvhd),trak:raw(trak),trex:raw(trex)};
    }
    function dashFragment(buffer,track){
        const v=new DataView(buffer),moof=boxes(v).find(b=>b.type==='moof');
        check(moof);
        const fields=boxes(v,one(boxes(v,moof),'traf'));
        const id=one(fields,'tfhd').at+12,tf=one(fields,'tfdt').at;
        check(v.getUint32(id)===track.original);
        v.setUint32(id,track.id);
        const ticks=v.getUint8(tf+8)?Number(v.getBigUint64(tf+12)):v.getUint32(tf+12);
        check(Number.isSafeInteger(ticks)&&track.scale);
        return ticks/track.scale;
    }
    async function dashFile(plan,read,progress){
        const heads=[],first=[];
        let total=0,done=0;
        for(const t of plan.tracks){
            heads.push(dashHeader(await read(t.init.url||t.init,2*1024*1024,t.init.range),heads.length+1,heads[0]?.rate));
            total+=t.chosen.length;
        }
        const [v,a]=heads;
        const box=(type,...parts)=>{
            const bytes=new Uint8Array(8);
            new DataView(bytes.buffer).setUint32(0,8+parts.reduce((n,p)=>n+p.size,0));
            bytes.set(new TextEncoder().encode(type),4);
            return new Blob([bytes,...parts]);
        };
        const ext=box('mvex',new Blob([v.trex,a.trex]));
        const movie=box('moov',new Blob([v.mvhd,v.trak,a.trak]),ext);
        const init=await new Blob([v.ftyp,movie]).arrayBuffer();
        async function load(i,s){
            const parts=fragments(await read(s.url,32*1024*1024,s.range));
            const [time]=parts.map(part=>dashFragment(part,heads[i]));
            check(Math.abs(time-s.at)<0.5);
            progress(++done,total);
            return {data:await new Blob(parts).arrayBuffer(),time};
        }
        for(const [i,t] of plan.tracks.entries()) first.push(await load(i,t.chosen[0]));
        const start=Math.min(...first.map(f=>f.time));
        const output=mux(init,start);
        for(const f of first)output.append(f.data);
        const rest=plan.tracks.flatMap((t,i)=>t.chosen.slice(1).map(s=>({s,i})));
        for(const {s,i} of rest.sort((x,y)=>x.s.at-y.s.at))output.append((await load(i,s)).data);
        return {file:output.file(),start,end:plan.end,lead:Math.max(0,plan.start-start)};
    }

    // Адреса, которые запрашивал сам плеер, новые первыми. Запросов расширения здесь нет: Chrome не пишет их в список страницы
    const requested = ()=>performance.getEntriesByType('resource').map(e=>e.name).filter(s=>/^https?:/.test(s)).reverse();
    // Плейлист, запрошенный повторно, ведёт на другой сервер (Kodik) или к новым разовым токенам (Parlorate),
    // поэтому куски сравниваем и без сервера, и без токенов
    const keys = url=>{
        const path = new URL(url).pathname;
        return [url,path,path.split('/').filter(s=>!/^[\w-]{16,}$|^\d{10}$/.test(s)).join('/')];
    };
    function rankOf(segments,resources) {
        const seen = resources.map(keys);
        // Решает свежесть запроса: сервер у Kodik случайный, и прошлая серия могла бы совпасть точнее нынешней.
        // Точность разводит только равных: без токенов куски разных серий Alloha называются одинаково
        let rank = Infinity;
        for (let level=0;level<3;level++) {
            const own = new Set(segments.map(s=>keys(s.url)[level]));
            const index = seen.findIndex(k=>own.has(k[level]));
            if (index>=0) rank = Math.min(rank,index*3+level);
        }
        return rank;
    }

    // Alloha отдаёт куски только своему плееру: запрос подписан его токеном, и чужим токеном мы не пользуемся.
    // То, что плеер уже загрузил зрителю, лежит в кеше браузера. Берём непрерывный участок вокруг места просмотра
    const WATCHED_MIN = 5;
    async function watched(chosen,at,segment) {
        const mid = chosen.findIndex(s=>at>=s.at && at<s.at+s.dur);
        const take = async i=>{
            try { return await segment(chosen[i]); } catch (err) {
                if (err.message === 'denied') return null;
                throw err;
            }
        };
        const center = mid<0 ? null : await take(mid);
        if (!center) throw new Error('denied');
        const parts = [center];
        let first = mid, last = mid;
        for (let data; first>0 && (data = await take(first-1)); first--) parts.unshift(data);
        for (let data; last+1<chosen.length && (data = await take(last+1)); last++) parts.push(data);
        const start = chosen[first].at, end = chosen[last].at+chosen[last].dur;
        if (end-start<WATCHED_MIN) throw new Error('denied');
        return {parts,start,end};
    }

    async function prepare(video,a,b,signal,progress,limit=60) {
        if(video.mediaKeys)throw new Error('protected');
        const resources = requested();
        const isManifest = s=>/\.(?:mpd|m3u8)(?:\?|$)/i.test(s) || !!globalThis.AgLookahead?.isManifestUrl?.(s);
        const isMp4 = s=>/^https:/.test(s) && /\.mp4(\?|$)/i.test(s);
        const direct = isManifest(video.currentSrc);
        let budget = 96*1024*1024;
        // Referer не прячем: без него сервер Aksor отвечает 403
        async function once(url,limit,range) {
            const u = new URL(url);
            check(u.protocol === 'https:' && !u.username && !u.password);
            const res = await fetch(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),
                credentials:'omit',...(range?{headers:{Range:'bytes='+range}}:{})});
            if(res.url)check(new URL(res.url).protocol === 'https:');
            // Без поддержки диапазонов сервер отдал бы серию целиком
            if(!res.ok||(range&&res.status!==206)){
                await res.body?.cancel().catch(()=>{});
                throw Object.assign(new Error([401,403,410].includes(res.status)?'denied':'network'),{retry:res.status>=500||res.status===429});
            }
            const reader = res.body.getReader();
            const chunks = [];
            try {
                for (;;) {
                    const {done,value} = await reader.read();
                    if (done) break;
                    budget -= value.length;
                    limit -= value.length;
                    if(budget<0||limit<0)throw new Error('size');
                    chunks.push(value);
                }
                return {data:await new Blob(chunks).arrayBuffer(),url:res.url||url};
            } finally { await reader.cancel().catch(()=>{}); }
        }
        // Один обрыв не должен губить отрывок из двадцати кусков
        async function load(url,limit,range) {
            try { return await once(url,limit,range); } catch (err) {
                if (signal.aborted || !(err.retry || ['TypeError','TimeoutError'].includes(err.name))) throw err;
                return once(url,limit,range);
            }
        }
        const read = async (url,limit,range)=>(await load(url,limit,range)).data;

        async function fromFile(url) {
            const range = (from,to)=>read(url,16*1024*1024,from+'-'+to);
            const movie = await globalThis.AgClipRemux.openMp4(range);
            if (!movie || Math.abs(movie.video.total-video.duration)>=1.5) throw new Error('tracks');
            return globalThis.AgClipRemux.fromMp4(movie,a,b,limit,range,progress);
        }
        // Прямой файл не должен унаследовать плейлист прошлой серии
        if (!direct && !video.currentSrc.startsWith('blob:')) {
            if (!isMp4(video.currentSrc)) throw new Error('manifest');
            return fromFile(video.currentSrc);
        }
        const urls = direct ? [video.currentSrc] : [...new Set(resources.filter(isManifest))].slice(0,8);
        if(!urls.length){
            // Плеер AnimeVost сам складывает файл в blob. Один файл лежит на нескольких зеркалах, среди запросов бывает и реклама
            const files = new Map();
            for (const s of resources.filter(isMp4)) {
                const path = new URL(s).pathname;
                files.set(path,[...(files.get(path)||[]),s]);
            }
            let reason;
            for (const mirrors of [...files.values()].slice(0,4)) {
                const hosts = new Map();
                for (const s of mirrors) if (!hosts.has(new URL(s).host)) hosts.set(new URL(s).host,s);
                for (const s of [...hosts.values()].slice(0,3)) {
                    signal.throwIfAborted();
                    try { return await fromFile(s); } catch (err) {
                        if (['Segment limit','size','codec'].includes(err.message)) throw err;
                        reason ??= err;
                        if (err.message === 'tracks') break;
                    }
                }
            }
            throw reason||new Error('manifest');
        }
        // Do not fall back to a previous episode after a DASH failure.
        if(!direct){
            const dashIndex=urls.findIndex(s=>!/\.m3u8(?:\?|$)/i.test(s));
            if(dashIndex>=0)urls.length=Math.max(1,dashIndex);
        }
        let best, rank = Infinity, tooLong = false,reason;
        for (const url of urls) {
            signal.throwIfAborted();
            try {
                const list = await load(url,1024*1024);
                const text = new TextDecoder().decode(list.data);
                if(/<MPD\b/.test(text)){
                    const p=await dashPlan(text,list.url,video.duration,a,b,limit,resources,read);
                    if(p.rank<rank){best=p;rank=p.rank;}
                    continue;
                }
                if (text.includes('#EXT-X-STREAM-INF')) {
                    // A native player may expose a master URL. Only follow variants already
                    // observed in this tab, and require evidence of an actual segment request.
                    if (!direct || url!==video.currentSrc) continue;
                    check(!text.includes('#EXT-X-SESSION-KEY'));
                    const variants = new Set(text.split('\n').map(s=>s.trim())
                        .filter(s=>s && !s.startsWith('#')).map(s=>new URL(s,list.url).href));
                    urls.push(...[...new Set(resources.filter(s=>s!==url && variants.has(s)))].slice(0,5));
                    continue;
                }
                const p = plan(text,list.url,video.duration,a,b,limit);
                const index = direct && url===video.currentSrc ? 0 : rankOf(p.segments,resources);
                if (index<rank) { best = p; rank = index; }
            } catch (err) {
                reason??=err;
                if (err.message==='Segment limit') tooLong = true;
            }
        }
        signal.throwIfAborted();
        if (!best && tooLong) throw new RangeError('Segment limit');
        if(!best)throw reason||new Error('tracks');
        if(best.dash)return dashFile(best,read,progress);
        const init = best.ts ? null : await read(best.init,2*1024*1024);
        let parts = [], partial = false, loaded = 0;
        const segment = async s=>{
            signal.throwIfAborted();
            const data = await read(s.url,32*1024*1024);
            progress(++loaded,Math.max(loaded,best.chosen.length));
            return data;
        };
        try {
            for (const s of best.chosen) parts.push(await segment(s));
        } catch (err) {
            if (err.message !== 'denied') throw err;
            const run = await watched(best.chosen,video.currentTime,segment);
            parts = run.parts;
            partial = true;
            best = {...best,start:run.start,end:run.end};
        }
        if (init) {
            const output = mux(init);
            for (const data of parts) output.append(data);
            return {file:output.file(),start:best.start,end:best.end,partial};
        }
        const clip = globalThis.AgClipRemux.fromTs(parts,best.start);
        return {...clip,end:Math.min(clip.end,best.end),partial};
    }
    globalThis.AgClipMp4 = {prepare,plan,mux};
})();
