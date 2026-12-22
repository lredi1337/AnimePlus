const {test} = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const {read} = require('./helpers');

function setup(t) {
    const w = new JSDOM('<video></video>',{runScripts:'outside-only',pretendToBeVisual:true}).window;
    t.after(()=>w.close());
    const v = w.document.querySelector('video');
    Object.defineProperties(v,{
        currentSrc:{value:'blob:test'},duration:{value:1300},readyState:{value:4},
        paused:{value:false,writable:true}
    });
    v.currentTime = 150;
    v.playbackRate = 1.5;
    v.play = async()=>{ v.paused = false; };
    v.pause = ()=>{ v.paused = true; };
    w.eval(read('modules/player/clip.js'));
    return {w,v,$:s=>w.document.querySelector(s)};
}

test('MP4: границы сегментов, защита от разрывов, шифрования и слишком длинного экспорта',()=>{
    require('../modules/audio/lookahead');
    require('../modules/player/clip-mp4');
    const list=['#EXTM3U','#EXT-X-MAP:URI="init.mp4"',...Array.from({length:8},(_,i)=>'#EXTINF:10,\n'+i+'.m4s'),'#EXT-X-ENDLIST'].join('\n');
    const plan=(s,a,b)=>globalThis.AgClipMp4.plan(s,'https://example.org/list.m3u8',80,a,b);
    const p=plan(list,14,29);
    assert.deepEqual([p.start,p.end],[10,30]);
    assert.throws(()=>plan(list,1,61));
    for(const tag of ['#EXT-X-KEY:METHOD=AES-128','#EXT-X-DISCONTINUITY','#EXT-X-BYTERANGE:30']){
        assert.throws(()=>plan(list.replace('#EXTINF',tag+'\n#EXTINF'),1,12));
    }
    assert.throws(()=>globalThis.AgClipMp4.mux(new ArrayBuffer(10)));
});

test('Громкость: один источник звука и переключение обратно без дублирования',t=>{
    const {w,v} = setup(t);
    const outputs = new Set();
    let created = 0;
    w.AgFingerprint = {};
    w.AudioContext = class {
        state='running';
        destination='direct';
        addEventListener(){}
        createMediaElementSource(){
            created++;
            return {connect:n=>outputs.add(n),disconnect:n=>outputs.delete(n)};
        }
        createDynamicsCompressor(){
            return {threshold:{},knee:{},ratio:{},attack:{},release:{},connect(n){this.next=n;}};
        }
        createGain(){ return {gain:{value:1},connect(n){this.next=n;}}; }
    };
    w.eval(read('modules/audio/audio-skip.js'));
    w.AgAudioSkip.balance(v,false);
    assert.equal(created,0);
    w.AgAudioSkip.balance(v,true);
    w.AgAudioSkip.balance(v,true);
    assert.equal(outputs.size,1);
    // Chrome отдаёт в граф звук, уже уменьшенный ползунком. До сжатия возвращаем полный уровень,
    // после сжатия снова ставим громкость зрителя, иначе на тихом звуке выравнивание только усиливает
    const before = [...outputs][0], comp = before.next, after = comp.next;
    assert.equal(comp.ratio.value,4);
    assert.equal(after.next,'direct');
    for (const volume of [0.1,0.5,1]) {
        v.volume = volume;
        v.dispatchEvent(new w.Event('volumechange'));
        assert.ok(Math.abs(before.gain.value*volume-1)<1e-9);
        assert.equal(after.gain.value,volume);
    }
    v.volume = 0;
    v.dispatchEvent(new w.Event('volumechange'));
    assert.ok(Number.isFinite(before.gain.value));
    w.AgAudioSkip.balance(v,false);
    assert.deepEqual([...outputs],['direct']);
    assert.equal(created,1);
});

test('HLS master: только замеченные варианты, без зацикливания и выбора чужого потока',async t=>{
    require('../modules/audio/lookahead');
    require('../modules/player/clip-mp4');
    const base='https://media.test/';
    const urls=['main.m3u8','other.m3u8','used.m3u8','part1.m4s'];
    const seen=[];
    t.mock.method(performance,'getEntriesByType',()=>urls.map(s=>({name:base+s})));
    t.mock.method(globalThis,'fetch',async url=>{
        const name=url.slice(base.length);
        seen.push(name);
        if (name==='main.m3u8') return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=123\nmain.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=222\nused.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=333\nunused.m3u8');
        if (name==='used.m3u8') return new Response('#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:8,\npart1.m4s\n#EXT-X-ENDLIST');
        throw new Error('reached selected init');
    });
    await assert.rejects(globalThis.AgClipMp4.prepare({currentSrc:base+'main.m3u8',duration:8},1,5,new AbortController().signal,()=>{}),/reached selected init/);
    assert.deepEqual(seen,['main.m3u8','used.m3u8','init.mp4']);
});

test('Прямой MP4 не наследует m3u8 от предыдущей серии',async t=>{
    require('../modules/audio/lookahead');
    require('../modules/player/clip-remux');
    require('../modules/player/clip-mp4');
    t.mock.method(performance,'getEntriesByType',()=>[{name:'https://media.test/old.m3u8'}]);
    const spy=t.mock.method(globalThis,'fetch',async()=>{throw new Error('Network not expected');});
    await assert.rejects(globalThis.AgClipMp4.prepare({currentSrc:'https://media.test/new.mp4',duration:120},1,6,new AbortController().signal,()=>{}));
    assert.ok(spy.mock.calls.every(c=>c.arguments[0]==='https://media.test/new.mp4'));
});

for (const changed of [false,true]) test('Редактор в отдельной вкладке, смена серии '+changed,async t=>{
    const {w,v}=setup(t);
    let connect,request,reply,done,episode='2';
    w.chrome={runtime:{
        getURL:s=>'chrome-extension://test/'+s,
        onConnect:{addListener:f=>{connect=f;},removeListener(){}},
        sendMessage:async m=>{request=m;return {success:true};}
    }};
    const sent=[];
    const port={sender:{url:'chrome-extension://test/moments/editor.html'},onDisconnect:{addListener(){}},
        onMessage:{addListener:f=>{reply=f;}},postMessage:m=>sent.push(m),disconnect(){}};
    w.AgClipMp4={prepare:async(video,start,end)=>{
        assert.equal(video,v);
        assert.deepEqual([start,end],[90,180]);
        if(changed)episode='3';
        return {file:new Blob(['abc']),start,end};
    }};
    w.AgClip.open(v,()=>({episode}),ok=>{done=ok;});
    assert.ok(v.paused && request.editor && w.AgClip.editing(v));
    port.name=request.token;
    await connect({...port,sender:{url:'https://example.org/'}});
    assert.equal(sent.length,0);
    await connect(port);
    if(changed)assert.equal(sent[0].error,'changed');
    else {
        assert.equal(sent[0].meta.at,150);
        await reply({next:true});
        assert.equal(sent[1].data,'YWJj');
        await reply({saved:true});
    }
    await new Promise(r=>setImmediate(r));
    assert.equal(done,!changed);
    assert.equal(w.AgClip.editing(v),false);
});
test('Редактор отклоняет испорченный файл и недопустимую длину',async()=>{
    require('../moments/trim');
    assert.throws(()=>globalThis.ClipTrim.parse(new ArrayBuffer(12)));
    for(const end of [0.2,61])await assert.rejects(globalThis.ClipTrim.trim({},0,end),/Unsupported/);
});
test('AniBoom DASH: активное качество, отдельный звук, запрет старой серии и защищённого потока',async t=>{
    require('../modules/player/clip-mp4');
    const w=new JSDOM('').window;
    const original=globalThis.DOMParser;
    globalThis.DOMParser=w.DOMParser;
    t.after(()=>{globalThis.DOMParser=original;w.close();});
    const base='https://media.test/';
    const rep=id=>'<Representation id="'+id+'"><SegmentTemplate timescale="24000" initialization="x_init_$RepresentationID$.m4s" media="x_chunk_$RepresentationID$_$Number%05d$.m4s" startNumber="1"><SegmentTimeline><S t="0" d="96000" r="3"/></SegmentTimeline></SegmentTemplate></Representation>';
    const xml='<MPD><Period><AdaptationSet contentType="video">'+rep(0)+rep(2)+'</AdaptationSet><AdaptationSet contentType="audio">'+rep(1)+'</AdaptationSet></Period></MPD>';
    const urls=['old.mpd','new.mpd?x=2','x_chunk_0_00001.m4s','x_chunk_2_00002.m4s'];
    t.mock.method(performance,'getEntriesByType',()=>urls.map(s=>({name:base+s})));
    let body=xml;
    const seen=[];
    t.mock.method(globalThis,'fetch',async url=>{
        seen.push(url.slice(base.length));
        if(url===base+'new.mpd?x=2')return new Response(body);
        throw new Error('selected init');
    });
    const run=()=>globalThis.AgClipMp4.prepare({currentSrc:'blob:episode',duration:16},4,10,new AbortController().signal,()=>{});
    await assert.rejects(run(),/tracks/);
    urls.push('x_chunk_1_00002.m4s');
    await assert.rejects(run(),/selected init/);
    assert.equal(seen.at(-1),'x_init_2.m4s');
    body=xml.replace('<Period>','<Period><ContentProtection/>');
    await assert.rejects(run(),/protected/);
    body=xml.replace('r="3"','r="50000000"');
    await assert.rejects(run(),/Unsupported/);
    assert.ok(!seen.includes('old.mpd'));
});
