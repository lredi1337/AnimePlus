// Offline compatibility tests. Requires Node, ffmpeg and ffprobe. No browser profile or network.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const assert = require('node:assert/strict');
require('../../modules/audio/lookahead');
require('../../modules/player/clip-remux');
require('../../modules/player/clip-mp4');
const api = globalThis.AgClipMp4;

function probe(file) {
    return JSON.parse(execFileSync('ffprobe',['-v','error','-show_packets','-show_data_hash','sha256',
        '-show_entries','packet=stream_index,pts_time,data_hash:stream=codec_type,duration','-of','json',file],
    {encoding:'utf8',maxBuffer:8*1024*1024}));
}
async function run(root,fps,rate,bframes) {
    const dir = fs.mkdtempSync(path.join(root,'case-'));
    const ffmpeg = args=>execFileSync('ffmpeg',['-v','error','-nostdin','-xerror',...args],{cwd:dir});
    ffmpeg(['-f','lavfi','-i','testsrc2=s=320x180:r='+fps,'-f','lavfi','-i','sine=frequency=440:sample_rate='+rate,
        '-t','12','-c:v','libx264','-preset','veryfast','-g',String(Math.round(fps*2)),'-sc_threshold','0',
        '-bf',String(bframes),'-c:a','aac','-f','hls','-hls_time','2','-hls_list_size','0','-hls_segment_type','fmp4','stream.m3u8']);
    const base = 'https://fixture.invalid/';
    const read = url=>fs.readFileSync(path.join(dir,path.basename(new URL(url).pathname)));
    const playlist = read(base+'stream.m3u8').toString();
    const expected = api.plan(playlist,base+'stream.m3u8',12,4.3,9.5);
    const media = Buffer.concat([read(expected.init),...expected.chosen.map(s=>read(s.url))]);
    fs.writeFileSync(path.join(dir,'input.mp4'),media);
    const before = probe(path.join(dir,'input.mp4'));
    for (const mode of ['master.m3u8','stream.m3u8','blob:fixture']) {
        const observed = [base+'stream.m3u8',expected.chosen[0].url];
        const requests = [];
        globalThis.performance.getEntriesByType = ()=>observed.map(name=>({name}));
        globalThis.fetch = async url=>{
            requests.push(url);
            if (url===base+'master.m3u8') return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100000\nother.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=300000\nstream.m3u8');
            return new Response(read(url));
        };
        const result = await api.prepare({currentSrc:mode.startsWith('blob:')?mode:base+mode,duration:12},
            4.3,9.5,new AbortController().signal,()=>{});
        assert.deepEqual(requests.filter(x=>x.endsWith('.m4s')),expected.chosen.map(s=>s.url));
        assert.ok(!requests.includes(base+'other.m3u8'));
        const output = path.join(dir,'output.mp4');
        fs.writeFileSync(output,Buffer.from(await result.file.arrayBuffer()));
        ffmpeg(['-i',output,'-map','0:v','-map','0:a','-f','null','-']);
        const after = probe(output);
        assert.deepEqual(after.streams.map(s=>s.codec_type),['video','audio']);
        const delay = [];
        for (let i=0;i<2;i++) {
            const track = doc=>doc.packets.filter(p=>p.stream_index===i);
            const a = track(before), b = track(after);
            assert.ok(a.length);
            assert.deepEqual(a.map(p=>p.data_hash),b.map(p=>p.data_hash));
            delay.push(a[0].pts_time-b[0].pts_time);
            assert.ok(Math.abs(+after.streams[i].duration-(result.end-result.start))<0.2);
        }
        assert.ok(Math.abs(delay[0]-delay[1])<0.001);
        console.log('OK',mode,fps,rate,bframes,after.packets.length,'packets');
    }
}
async function dash(root,fps,rate,bframes){
    const dir=fs.mkdtempSync(path.join(root,'dash-'));
    const ffmpeg=args=>execFileSync('ffmpeg',['-v','error','-nostdin','-xerror',...args],{cwd:dir});
    ffmpeg(['-f','lavfi','-i','testsrc2=s=320x180:r='+fps,'-f','lavfi','-i','sine=frequency=440:sample_rate='+rate,
        '-t','24','-c:v','libx264','-preset','veryfast','-g',String(fps*4),'-sc_threshold','0',
        '-bf',String(bframes),'-c:a','aac','-f','dash','-seg_duration','4','test.mpd']);
    const base='https://fixture.invalid/';
    globalThis.performance.getEntriesByType=()=>['test.mpd','chunk-stream0-00002.m4s','chunk-stream1-00002.m4s'].map(f=>({name:base+f}));
    const chunks=[[],[]];
    globalThis.fetch=async url=>{
        const name=path.basename(new URL(url).pathname);
        const data=fs.readFileSync(path.join(dir,name));
        if(name.endsWith('.m4s'))chunks[Number(name.match(/stream(\d)/)[1])].push(data);
        return new Response(data);
    };
    const result=await api.prepare({currentSrc:'blob:episode',duration:24},8.2,19.3,new AbortController().signal,()=>{});
    const bytes=await result.file.arrayBuffer();
    const out=path.join(dir,'clip.mp4');
    fs.writeFileSync(out,Buffer.from(bytes));
    ffmpeg(['-i',out,'-map','0:v','-map','0:a','-f','null','-']);
    const after=probe(out);
    const parsed=globalThis.ClipTrim.parse(bytes);
    for(const [i,track] of [parsed.video,parsed.audio].entries()){
        const raw=path.join(dir,i+'.mp4');
        fs.writeFileSync(raw,Buffer.concat(chunks[i]));
        const before=probe(raw).packets;
        const packets=after.packets.filter(p=>p.stream_index===i);
        assert.deepEqual(packets.map(p=>p.data_hash),before.map(p=>p.data_hash));
        assert.equal(track.samples.length,packets.length);
        for(let j=0;j<packets.length;j++){
            assert.ok(Math.abs(+before[j].pts_time-result.start-track.samples[j].time)<0.001);
        }
    }
    console.log('OK DASH',fps,rate,bframes,after.packets.length,'packets');
}
// Отпечаток каждого декодированного кадра и его время: контейнер меняется, картинка и звук обязаны остаться теми же
function frames(file,kind) {
    return execFileSync('ffmpeg',['-v','error','-i',file,'-map','0:'+kind,'-fps_mode','passthrough','-enc_time_base','1:90000','-f','framemd5','-'],{encoding:'utf8',maxBuffer:64*1024*1024})
        .split('\n').filter(l=>l && !l.startsWith('#')).map(l=>l.split(',').map(s=>s.trim())).map(f=>({time:f[2]/90000,hash:f[5]}));
}
async function remux(root,kind,fps,rate,bframes){
    const dir=fs.mkdtempSync(path.join(root,kind+'-'));
    const ffmpeg=args=>execFileSync('ffmpeg',['-v','error','-nostdin','-xerror',...args],{cwd:dir});
    const source=path.join(dir,'source.mp4');
    ffmpeg(['-f','lavfi','-i','testsrc2=s=322x182:r='+fps,'-f','lavfi','-i','sine=frequency=440:sample_rate='+rate,
        '-t','40','-c:v','libx264','-preset','veryfast','-g',String(fps*2),'-sc_threshold','0','-bf',String(bframes),
        '-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart','source.mp4']);
    const base='https://cdn1.invalid/s/0123456789abcdefTOKEN1/77/';
    const other='https://cdn2.invalid/s/0123456789abcdefTOKEN2/77/';
    let seen,src='blob:episode';
    if(kind==='ts'){
        ffmpeg(['-i','source.mp4','-c','copy','-f','hls','-hls_time','4','-hls_list_size','0','-hls_segment_type','mpegts','list.m3u8']);
        seen=['list.m3u8','list3.ts'];
    }else if(kind==='sidx'){
        for(const [i,map] of ['0:v','0:a'].entries())ffmpeg(['-i','source.mp4','-map',map,'-c','copy','-movflags','+dash+global_sidx+frag_keyframe+delay_moov','-frag_duration','4000000','-f','mp4','t'+i+'.mp4']);
        const rep=i=>{
            const bytes=fs.readFileSync(path.join(dir,'t'+i+'.mp4')), at=bytes.indexOf('sidx')-4;
            return '<AdaptationSet><Representation id="'+i+'" mimeType="'+['video','audio'][i]+'/mp4" codecs="'+['avc1.64001f','mp4a.40.2'][i]+'"><BaseURL>t'+i+'.mp4</BaseURL>'+
                '<SegmentBase indexRange="'+at+'-'+(at+bytes.readUInt32BE(at)-1)+'"><Initialization range="0-'+(at-1)+'"/></SegmentBase></Representation></AdaptationSet>';
        };
        fs.writeFileSync(path.join(dir,'one.mpd'),'<MPD type="static"><Period>'+rep(0)+rep(1)+'</Period></MPD>');
        seen=['one.mpd','t0.mp4?bytes=1-2','t1.mp4?bytes=1-2'];
    }else{
        seen=['source.mp4'];
        if(kind==='direct')src=base+'source.mp4';
    }
    globalThis.performance.getEntriesByType=()=>seen.map(f=>({name:base+f,initiatorType:'xmlhttprequest'}));
    let loaded=0;
    globalThis.fetch=async (url,{headers}={})=>{
        let data=fs.readFileSync(path.join(dir,path.basename(new URL(url).pathname)));
        const range=headers?.Range?.match(/(\d+)-(\d+)/);
        if(range)data=data.subarray(+range[1],+range[2]+1);
        loaded+=data.length;
        const res=new Response(data,{status:range?206:200});
        // Плейлист отвечает с другого сервера и с новым токеном, как у Kodik и Parlorate
        if(url.endsWith('.m3u8'))Object.defineProperty(res,'url',{value:other+'list.m3u8'});
        return res;
    };
    const result=await api.prepare({currentSrc:src,duration:40},9.3,21.7,new AbortController().signal,()=>{},60);
    const out=path.join(dir,'clip.mp4'), bytes=await result.file.arrayBuffer();
    fs.writeFileSync(out,Buffer.from(bytes));
    ffmpeg(['-i',out,'-map','0:v','-map','0:a','-f','null','-']);
    assert.ok(result.start<=9.3 && result.end>=21.69 && result.end-result.start<21,kind+' '+result.start+'-'+result.end);
    const before=frames(source,'v'), after=frames(out,'v');
    const first=before.findIndex(f=>f.hash===after[0].hash);
    assert.ok(first>=0 && after.length>12*fps);
    after.forEach((f,i)=>{
        assert.equal(f.hash,before[first+i].hash,kind+': кадр '+i);
        assert.ok(Math.abs(f.time-after[0].time-(before[first+i].time-before[first].time))<0.002,kind+': время кадра '+i);
    });
    // Время кадра в редакторе должно совпадать с временем в серии, звук — идти вместе с картинкой
    const parsed=globalThis.ClipTrim.parse(bytes);
    const at=parsed.video.samples.map(s=>s.time).sort((x,y)=>x-y);
    assert.ok(Math.abs(result.start+at[0]-before[first].time)<0.05,kind+': начало '+(result.start+at[0])+' вместо '+before[first].time);
    const sound=probe(source).packets.filter(p=>p.stream_index===1);
    const heard=probe(out).packets.filter(p=>p.stream_index===1);
    const match=sound.findIndex(p=>p.data_hash===heard[1].data_hash);
    assert.ok(match>=0,kind+': звук');
    heard.slice(1).forEach((p,i)=>assert.equal(p.data_hash,sound[match+i].data_hash));
    const shown=file=>probe(file).packets.filter(p=>p.stream_index===0).map(p=>+p.pts_time).sort((x,y)=>x-y);
    const drift=(heard[1].pts_time-shown(out)[0])-(sound[match].pts_time-shown(source)[first]);
    assert.ok(Math.abs(drift)<0.003,kind+': звук разошёлся с картинкой на '+drift);
    if(kind!=='ts')assert.ok(loaded<fs.statSync(source).size*0.8,kind+': скачано лишнее');
    console.log('OK',kind,fps,rate,bframes,after.length,'frames');
}
(async()=>{
    const root = fs.mkdtempSync(path.join(os.tmpdir(),'animeplus-hls-'));
    try {
        await run(root,25,48000,0);
        await run(root,24,44100,2);
        await run(root,30,48000,3);
        require('../../moments/trim');
        globalThis.DOMParser=new (require('jsdom').JSDOM)('').window.DOMParser;
        await dash(root,25,48000,0);
        await dash(root,24,44100,2);
        await dash(root,30,48000,3);
        for(const kind of ['ts','file','direct','sidx']){
            await remux(root,kind,25,48000,0);
            await remux(root,kind,24,44100,2);
            await remux(root,kind,30,48000,3);
        }
    } finally { fs.rmSync(root,{recursive:true,force:true}); }
})().catch(err=>{ console.error(err); process.exitCode=1; });
