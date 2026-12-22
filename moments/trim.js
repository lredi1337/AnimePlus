// Demux the bounded, clear fMP4 produced by AgClipMp4. Work in seconds on the preview clock.
(() => {
    'use strict';
    function ensure(ok) { if (!ok) throw new Error('Unsupported MP4'); }
    const str = s=>Uint8Array.from(s,c=>c.charCodeAt(0));
    function words(...values) {
        const out = new Uint8Array(values.length*4), view = new DataView(out.buffer);
        values.forEach((x,i)=>view.setUint32(i*4,x));
        return out;
    }
    function join(...parts) {
        const out = new Uint8Array(parts.reduce((n,p)=>n+p.length,0));
        let at = 0;
        for (const p of parts) { out.set(p,at); at+=p.length; }
        return out;
    }
    const box = (kind,...parts)=>join(words(8+parts.reduce((n,p)=>n+p.length,0)),str(kind),...parts);
    function parse(buffer) {
        const data = new Uint8Array(buffer), v = new DataView(buffer);
        const u = p=>v.getUint32(p);
        const name = p=>String.fromCharCode(...data.subarray(p,p+4));
        function children(p,end) {
            const list = [];
            while (p<end) {
                const n = u(p);
                ensure(n>=8 && p+n<=end);
                list.push({at:p,end:p+n,type:name(p+4)});
                p+=n;
            }
            return list;
        }
        const all = (parent,type)=>children(parent.at+8,parent.end).filter(b=>b.type===type);
        const child = (p,type)=>{const b=all(p,type);ensure(b.length===1);return b[0];};
        const raw = b=>data.subarray(b.at,b.end);
        const top = {at:-8,end:data.length}, movie=child(top,'moov');
        const tracks = new Map();
        const movieTime=child(movie,'mvhd').at;
        const rate=u(movieTime+(data[movieTime+8]?28:20));
        for (const trak of all(movie,'trak')) {
            const tk=child(trak,'tkhd'), media=child(trak,'mdia'), md=child(media,'mdhd');
            ensure(!data[tk.at+8] && !data[md.at+8]);
            const id=u(tk.at+20),scale=u(md.at+20);
            const stbl=child(child(media,'minf'),'stbl');
            const desc=child(stbl,'stsd');
            const entry=children(desc.at+16,desc.end)[0];
            ensure(scale && ['avc1','mp4a'].includes(entry.type));
            let shift=0;
            const edit=all(trak,'edts')[0];
            if (edit) {
                const el=child(edit,'elst').at;
                ensure(!data[el+8] && u(el+12)<=2);
                for(let i=0;i<u(el+12);i++) {
                    const pos=el+16+i*12, t=v.getInt32(pos+4);
                    shift+=t===-1?u(pos)/rate:-t/scale;
                }
            }
            tracks.set(id,{id,scale,entry:raw(entry),video:entry.type==='avc1',samples:[],shift});
        }
        // Общие для всех фрагментов длительность, размер и признаки кадра: фрагмент указывает только отличия (CVH)
        for (const extra of all(movie,'mvex')) for (const x of all(extra,'trex')) {
            const t=tracks.get(u(x.at+12));
            if(t)t.defaults={dur:u(x.at+20),size:u(x.at+24),flags:u(x.at+28)};
        }
        for (const moof of all(top,'moof')) {
            for (const traf of all(moof,'traf')) {
                const h=child(traf,'tfhd').at, f=u(h+8), t=tracks.get(u(h+12));
                ensure(t && (f&0x20000) && !(f&1));
                let p=h+16+((f&2)?4:0);
                const field=()=>{const val=u(p);p+=4;return val;};
                const base=t.defaults||{dur:0,size:0,flags:0};
                const dur=f&8?field():base.dur,size=f&16?field():base.size,flags=f&32?field():base.flags;
                const tf=child(traf,'tfdt').at;
                let dts=data[tf+8]?Number(v.getBigUint64(tf+12)):u(tf+12);
                let offset=0;
                for (const run of all(traf,'trun')) {
                    const mask=u(run.at+8),count=u(run.at+12);
                    ensure(count<50000);
                    p=run.at+16;
                    if (mask&1) offset=moof.at+field();
                    const first=mask&4?field():flags;
                    for (let i=0;i<count;i++) {
                        const duration=mask&256?field():dur,n=mask&512?field():size;
                        const bits=mask&1024?field():i===0?first:flags;
                        const cts=mask&2048?field()|0:0;
                        ensure(p<=run.end && duration && n && offset>=moof.end && offset+n<=data.length);
                        t.samples.push({time:(dts+cts)/t.scale+t.shift,duration,key:!(bits&65536),bytes:data.subarray(offset,offset+n)});
                        offset+=n;
                        dts+=duration;
                    }
                }
            }
        }
        const video=[...tracks.values()].find(t=>t.video), audio=[...tracks.values()].find(t=>!t.video);
        ensure(video?.samples.length && audio?.samples.length);
        const avcc=children(video.entry.byteOffset+86,video.entry.byteOffset+video.entry.length).find(b=>b.type==='avcC');
        ensure(avcc);
        video.description=raw(avcc).subarray(8);
        return {video,audio};
    }
    // Write a standalone MP4. Only frames in the selection and original AAC packets are included.
    function movie(video,audio,width,height) {
        const matrix=words(65536,0,0,0,65536,0,0,0,1073741824);
        const zeros=n=>new Uint8Array(n);
        const ftyp=box('ftyp',str('isom'),words(512),str('isomiso2avc1mp41'));
        const duration=t=>t.samples.reduce((n,s)=>n+s.duration,0);
        const millis=t=>Math.round(duration(t)*1000/t.scale);
        const mvhd=box('mvhd',words(0,0,0,1000,Math.max(millis(video),millis(audio)),65536,0x1000000,0,0),matrix,zeros(24),words(3));
        function track(t,offset) {
            const visual=t===video, n=t.samples.length, id=visual?1:2;
            const tkhd=box('tkhd',words(7,0,0,id,0,millis(t),0,0,0,visual?0:0x1000000),matrix,words(visual?width*65536:0,visual?height*65536:0));
            const mdhd=box('mdhd',words(0,0,0,t.scale,duration(t),0x55c40000));
            const hdlr=box('hdlr',words(0,0),str(visual?'vide':'soun'),zeros(13));
            const media=visual?box('vmhd',words(1,0,0)):box('smhd',words(0,0));
            const dinf=box('dinf',box('dref',words(0,1),box('url ',words(1))));
            const runs=[],keys=[];
            t.samples.forEach((s,i)=>{
                if(s.key) keys.push(i+1);
                if(runs.at(-1)===s.duration) runs[runs.length-2]++;
                else runs.push(1,s.duration);
            });
            const table=box('stbl',box('stsd',words(0,1),t.entry),box('stts',words(0,runs.length/2,...runs)),
                box('stsc',words(0,1,1,n,1)),box('stsz',words(0,0,n,...t.samples.map(s=>s.bytes.length))),
                box('stco',words(0,1,offset)),visual?box('stss',words(0,keys.length,...keys)):zeros(0));
            return box('trak',tkhd,box('mdia',mdhd,hdlr,box('minf',media,dinf,table)));
        }
        const bytes=t=>t.samples.reduce((n,s)=>n+s.bytes.length,0);
        const offset=ftyp.length+8;
        const moov=box('moov',mvhd,track(video,offset),track(audio,offset+bytes(video)));
        return new Blob([ftyp,words(8+bytes(video)+bytes(audio)),str('mdat'),...video.samples.map(s=>s.bytes),...audio.samples.map(s=>s.bytes),moov],{type:'video/mp4'});
    }
    async function trim(source,a,b,progress,signal) {
        ensure(a>=0 && b-a>=0.999 && b-a<=60.001);
        const {video,audio}=source, desc=video.description;
        const codec='avc1.'+[...desc.slice(1,4)].map(n=>n.toString(16).padStart(2,'0')).join('');
        const width=video.entry[32]*256+video.entry[33],height=video.entry[34]*256+video.entry[35];
        const frames = video.samples.slice().sort((x,y)=>x.time-y.time);
        const first=frames.findLast(s=>s.time<=a+0.00001)||frames[0];
        let start=video.samples.indexOf(first);
        while(start>0 && !video.samples[start].key) start--;
        let last=start;
        video.samples.forEach((s,i)=>{if(s.time<b-0.00001) last=i;});
        const encoded={samples:[],scale:1000000};
        const us=t=>Math.round(t*1000000);
        let problem, config, submitted=0;
        const error=e=>{problem=e;};
        const check=()=>{signal.throwIfAborted();if(problem)throw problem;};
        const encoder=new VideoEncoder({error,output:(chunk,meta)=>{
            if(meta?.decoderConfig?.description) config=new Uint8Array(meta.decoderConfig.description);
            const bytes=new Uint8Array(chunk.byteLength);
            chunk.copyTo(bytes);
            encoded.samples.push({bytes,key:chunk.type==='key',time:chunk.timestamp});
        }});
        const decoder=new VideoDecoder({error,output:frame=>{
            try {
                if(frame.timestamp<us(first.time) || frame.timestamp>=us(b) || problem || signal.aborted)return;
                const adjusted=new VideoFrame(frame,{timestamp:submitted?Math.max(1,frame.timestamp-us(a)):0});
                try {encoder.encode(adjusted,{keyFrame:submitted++%90===0});} finally {adjusted.close();}
            } catch(e){error(e);} finally {frame.close();}
        }});
        try {
            const opts={codec:'avc1.420034',width,height,bitrate:Math.min(20000000,Math.max(2000000,width*height*6)),
                latencyMode:'realtime',avc:{format:'avc'},framerate:Math.min(60,Math.round(video.scale/first.duration))};
            encoder.configure(opts);
            decoder.configure({codec,description:desc});
            for(let i=start;i<=last;i++){
                check();
                while(decoder.decodeQueueSize>12 || encoder.encodeQueueSize>12) {
                    await new Promise(r=>setTimeout(r,8));check();
                }
                const s=video.samples[i];
                decoder.decode(new EncodedVideoChunk({type:s.key?'key':'delta',timestamp:us(s.time),data:s.bytes}));
                if(i%10===0) progress(Math.floor(98*(i-start)/(last-start+1)));
            }
            await decoder.flush();check();
            await encoder.flush();check();
            ensure(config && encoded.samples[0]?.key);
            encoded.samples.forEach((s,i)=>{
                s.duration=(encoded.samples[i+1]?.time??us(b-a))-s.time;
                ensure(s.duration>0);
            });
            encoded.entry=box('avc1',video.entry.subarray(8,86),box('avcC',config));
            const samples=audio.samples.filter(s=>s.time+s.duration/(2*audio.scale)>=a && s.time+s.duration/(2*audio.scale)<b);
            ensure(samples.length);
            return movie(encoded,{...audio,samples},width,height);
        } finally {
            if(decoder.state!=='closed')decoder.close();
            if(encoder.state!=='closed')encoder.close();
        }
    }
    globalThis.ClipTrim={parse,trim};
})();
