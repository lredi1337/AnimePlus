(() => {
    'use strict';
    const active = new WeakSet();
    // По умолчанию браузер помнит 250 запросов страницы: за серию список заполняется, и поток следующей в него не попадает
    globalThis.performance?.setResourceTimingBufferSize?.(3000);
    const WINDOWS = [90,60];
    function open(video,context,onDone) {
        const src = video.currentSrc, at = video.currentTime, duration = video.duration;
        const initial = context?.() || {};
        const ctrl = new AbortController();
        const current = ()=>{
            const value = context?.() || {};
            return video.currentSrc===src && ['player','episode','season','voice'].every(k=>initial[k]===value[k]);
        };
        video.pause();
        active.add(video);
        const load = async port=>{
            const progress = (i,total)=>port.postMessage({progress:i,total});
            let prepared;
            for (const size of WINDOWS) {
                const start = Math.max(0,Math.min(duration-size,at-size*2/3));
                try {
                    prepared = await globalThis.AgClipMp4.prepare(video,start,Math.min(duration,start+size),ctrl.signal,progress,120);
                    break;
                } catch (err) {
                    // Длинные куски (Aksor, 17 с) или тяжёлое качество: хватит и отрывка покороче
                    if (size===WINDOWS.at(-1) || !['Segment limit','size'].includes(err.message)) throw err;
                }
            }
            if (!current()) throw new Error('Source changed');
            return prepared;
        };
        transfer(load,{...initial,at},initial.episode,ctrl).then(()=>finish(true),()=>finish(false));
        function finish(ok) {
            active.delete(video);
            onDone(ok);
        }
        return {video,src,cancel:()=>ctrl.abort()};
    }
    // Chrome messages are JSON. Keep at most one 384 KiB block in flight.
    function transfer(file,meta,episode,ctrl) {
        const editor = typeof file==='function';
        const token = crypto.randomUUID();
        return new Promise((resolve,reject)=>{
            let channel, offset = 0, busy = false, finished = false;
            const timer = setTimeout(()=>finish(false),600000);
            function finish(ok) {
                if (finished) return;
                finished = true;
                clearTimeout(timer);
                ctrl?.abort();
                chrome.runtime.onConnect.removeListener(connect);
                try { channel?.disconnect(); } catch { /* disconnected by the receiver */ }
                if (ok) resolve(); else reject(new Error('Clip transfer interrupted'));
            }
            async function connect(port) {
                if (channel || port.name !== token ||
                    port.sender?.url?.split('#')[0] !== chrome.runtime.getURL(editor?'moments/editor.html':'moments/index.html')) return;
                channel = port;
                port.onDisconnect.addListener(()=>finish(false));
                if (editor) {
                    try {
                        const result = await file(port);
                        file = result.file;
                        meta = {...meta,start:result.start,end:result.end,lead:result.lead||0,partial:!!result.partial};
                    } catch (err) {
                        try { port.postMessage({error:err.message==='Source changed'?'changed':
                            ['manifest','tracks','protected','layout','network','denied','codec','size','Segment limit'].includes(err.message)?err.message:
                                ['TypeError','TimeoutError'].includes(err.name)?'network':'unsupported'}); } catch { /* tab closed */ }
                        return finish(false);
                    }
                }
                port.onMessage.addListener(async msg=>{
                    if (msg.saved && offset === file.size) return finish(true);
                    if (!msg.next || busy || offset >= file.size) return finish(false);
                    busy = true;
                    try {
                        const bytes = new Uint8Array(await file.slice(offset,offset+393216).arrayBuffer());
                        let str = '';
                        for (let i=0;i<bytes.length;i+=8192) str+=String.fromCharCode(...bytes.subarray(i,i+8192));
                        offset += bytes.length;
                        port.postMessage({data:btoa(str)});
                    } catch { finish(false); }
                    finally { busy = false; }
                });
                try { port.postMessage({meta,size:file.size}); } catch { finish(false); }
            }
            ctrl?.signal.addEventListener('abort',()=>finish(false),{once:true});
            chrome.runtime.onConnect.addListener(connect);
            chrome.runtime.sendMessage({action:'collect_clip',token,episode,editor}).then(r=>{
                if (!r?.success) finish(false);
            }).catch(()=>finish(false));
        });
    }
    globalThis.AgClip = {open,transfer,editing:v=>active.has(v)};
})();
