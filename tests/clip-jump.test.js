const test=require('node:test');
const assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');
const {read}=require('./helpers');

test('Из клипа с отметки 15.125 с открывается 10:15.125, без преждевременной смены вкладки',async t=>{
    const {window:w}=new JSDOM(read('moments/index.html'),{runScripts:'outside-only'});
    t.after(()=>w.close());
    const video=w.document.querySelector('video');
    const calls=[];
    video.pause=()=>calls.push('pause');
    video.currentTime=15.125;
    w.AgSites={byUrl:()=>({id:'yani'}),isEnabled:()=>true};
    w.chrome={storage:{local:{get:async()=>({})}},tabs:{
        getCurrent:async()=>({id:2}),get:async()=>({active:true}),
        create:async o=>{calls.push(o.active);return {id:3};},
        sendMessage:async(id,m)=>{calls.push(m.time,m.episode);return {ready:true};},
        update:async(id,o)=>calls.push(id,o.active)
    }};
    const code=read('moments/page.js').split('    function release()')[0];
    w.eval(code+'window.setClip=m=>{current=m;};})();');
    const clip={source:'https://old.yummy-ani.me/anime/test',site:'yani',episode:'4',start:600,end:630};
    const jump=w.document.getElementById('jump');
    w.setClip(clip);
    await jump.onclick();
    assert.deepEqual(calls,['pause',false,615.125,'4',3,true]);
    w.setClip({...clip,source:'javascript:alert(0)'});
    await jump.onclick();
    assert.equal(calls.length,7);
});
test('Закрытие редактора отсоединяет видео, прерывает передачу и освобождает URL один раз',t=>{
    const {window:w}=new JSDOM(read('moments/editor.html'),{runScripts:'outside-only',pretendToBeVisual:true});
    t.after(()=>w.close());
    const events=[];
    w.URL.revokeObjectURL=url=>events.push(url);
    const v=w.document.querySelector('video');
    v.pause=()=>{};
    v.load=()=>{};
    v.src='blob:source';
    w.eval(read('moments/editor.js').split('    init().catch')[0]+
        "sourceUrl='blob:source';downloads.add('blob:file');transfer={disconnect:()=>window.count++};parsed={};frames=[1];cache={};window.freed=()=>!cache&&!frames&&!parsed;})();");
    w.count=0;
    w.dispatchEvent(new w.Event('pagehide'));
    w.dispatchEvent(new w.Event('pagehide'));
    assert.equal(w.freed(),true);
    assert.equal(w.count,1);
    assert.equal(v.hasAttribute('src'),false);
    assert.deepEqual(events,['blob:source','blob:file']);
});

test('Переход из клипа на четвёртую серию блокирует дубликат и проверяет список',()=>{
    const {loadInContext}=require('./helpers');
    const {AgEpisodeSwitch}=loadInContext(['modules/shared/episode-switch.js']);
    const nav=AgEpisodeSwitch.create({place:'page'});
    const req={current:'1',dir:'next',source:'clip',list:['1','2','3','4'],target:'4'};
    assert.equal(nav.request({...req,target:'5'}),null);
    assert.equal(nav.request(req).to,'4');
    assert.equal(nav.request(req),null);
    assert.equal(nav.check('2',req.list),null);
    assert.equal(nav.done({episode:'4',fresh:true}),true);
});

test('Зритель сам перешёл на новую вкладку раньше: момент всё равно готовится, фокус не трогаем',async t=>{
    const {window:w}=new JSDOM(read('moments/index.html'),{runScripts:'outside-only'});
    t.after(()=>w.close());
    w.document.querySelector('video').pause=()=>{};
    let asked=0;
    const updates=[];
    w.AgSites={byUrl:()=>({id:'yani'}),isEnabled:()=>true};
    w.chrome={storage:{local:{get:async()=>({})}},tabs:{
        getCurrent:async()=>({id:2}),get:async()=>({active:false}),create:async()=>({id:3}),
        sendMessage:async()=>{if(++asked<2)throw new Error('loading');return {ready:true};},
        update:async(...a)=>updates.push(a)
    }};
    w.eval(read('moments/page.js').split('    function release()')[0]+'window.setClip=m=>{current=m;};})();');
    w.setClip({source:'https://old.yummy-ani.me/anime/test',site:'yani',episode:'4',start:600,end:630});
    await w.document.getElementById('jump').onclick();
    assert.equal(asked,2);
    assert.deepEqual(updates,[]);
});
