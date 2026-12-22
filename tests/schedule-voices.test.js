const {test} = require('node:test');
const assert = require('node:assert/strict');
const {makeContentWindow} = require('./dom-helpers');
const {read} = require('./helpers');

function fixture(t, data, enabled = true) {
    const {window:w} = makeContentWindow('<div></div>','https://ext.test/schedule/schedule.html');
    t.after(() => w.close());
    w.chrome.storage.local.get = async () => ({ag_settings:{sites_enabled:{yummy_ru:enabled}}});
    const calls = [];
    w.fetch = async url => {
        calls.push(url);
        return {ok:true,json:async()=>({response:url.includes('/api/search') ?
            [{anime_url:'wrong',remote_ids:{shikimori_id:2}},{anime_url:'right',remote_ids:{shikimori_id:1}}] : data})};
    };
    w.eval(read('schedule/voices.js'));
    return {check:w.AgScheduleVoices.check,calls};
}

test('Озвучка: сверяем ID, номер серии и название студии, повторно используем ответ',async t => {
    const {check,calls} = fixture(t,{remote_ids:{shikimori_id:1},videos:[
        {number:5,data:{dubbing:'Studio Band'}},{number:'6',data:{dubbing:'Studio Band Extra'}}]});
    const entry = {id:1,ep:5,russian:'Тайтл'};
    const result = await check(entry,'studio band');
    assert.equal(result.state,'ready');
    assert.match(result.url,/item\/right$/);
    assert.equal((await check({...entry,ep:6},'Studio Band')).state,'unlisted');
    assert.equal((await check({...entry,ep:7},'Studio Band')).state,'unlisted');
    assert.equal(calls.length,2);
});

test('Озвучка: другой ID, недоступный API и отключённый сайт не дают ложного подтверждения',async t => {
    const entry = {id:1,ep:1,name:'Series'};
    const other = fixture(t,{remote_ids:{shikimori_id:2},videos:[{number:1,data:{dubbing:'A'}}]});
    assert.equal((await other.check(entry,'A')).state,'unknown');
    const missing = fixture(t,null);
    assert.equal((await missing.check(entry,'A')).state,'unknown');
    assert.equal((await missing.check({...entry,id:88},'A')).state,'missing');
    const off = fixture(t,null,false);
    assert.equal((await off.check(entry,'A')).state,'disabled');
    assert.equal(off.calls.length,0);
});

test('Озвучка: реальный формат YummyAnime, псевдонимы и повтор без старого ответа',async t=>{
    const anime=JSON.parse(read('tests/fixtures/yani-api-anime.json')).response;
    const {check,calls}=fixture(t,{...anime,remote_ids:{shikimori_id:1}});
    const entry={id:1,ep:1,name:'Series'};
    for(const name of ['AniLibria.TV','AniLibria']) {
        assert.equal((await check(entry,name)).state,'ready');
    }
    assert.equal((await check(entry,'AniLibria Extra')).state,'unlisted');
    const liberty = await check(entry,'aniliberty');
    assert.equal(liberty.state,'unlisted');
    assert.ok(liberty.available.includes('AniLibria'));
    assert.equal(calls.length,2);
    await check(entry,'AniLibria',true);
    assert.equal(calls.length,4);
});
