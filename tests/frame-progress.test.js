// Ход просмотра из кадра плеера (modules/player/frame/progress.js): страница получает время серии, а не рекламы
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { read } = require('./helpers');

function mount({ start = 400, readyState = 4, adDuration = 75, finished } = {}) {
    const dom = new JSDOM('<!doctype html><html><body><video id="main"></video><video id="ad"></video></body></html>', { url: 'https://kodikplayer.com/serial/1/a/720p', runScripts: 'outside-only' });
    const w = dom.window;
    w.eval(read('modules/player/frame/progress.js'));
    const main = w.document.getElementById('main');
    const ad = w.document.getElementById('ad');
    const set = (v, currentTime, duration) => {
        Object.defineProperty(v, 'currentTime', { value: currentTime, configurable: true, writable: true });
        Object.defineProperty(v, 'duration', { value: duration, configurable: true });
    };
    set(main, start, 1400);
    Object.defineProperty(main, 'readyState', { value: readyState, configurable: true, writable: true });
    set(ad, 70, adDuration);
    const sent = [];
    w.AgFrameProgress.start({
        player: { video: () => main, videos: () => [main, ad] },
        isKodik: true,
        link: { toTop: (m) => sent.push(m), isParentSiteOrigin: () => true },
        sound: { keepSound() {} },
        getEpisode: () => ({ current: '3' }),
        takePendingSeek: () => null,
        audioSkip: null,
        finished
    });
    const progress = () => sent.filter(m => m.type === 'AG_VIDEO_PROGRESS');
    return { w, main, ad, sent, progress };
}

test('время серии уходит странице', () => {
    const { w, main, progress } = mount();
    main.dispatchEvent(new w.Event('timeupdate'));
    assert.deepEqual(progress().map(m => ({ episode: m.episode, t: m.currentTime, d: m.duration, end: m.isEnded })), [{ episode: '3', t: 400, d: 1400, end: false }]);
});

test('реклама длиннее минуты не сообщает ни своё время, ни свой конец', () => {
    const { w, ad, progress } = mount();
    ad.dispatchEvent(new w.Event('timeupdate'));
    ad.dispatchEvent(new w.Event('ended'));
    assert.deepEqual(progress(), []);
});

const resumeTo = (w, time) => w.dispatchEvent(new w.MessageEvent('message', { data: { type: 'AG_RESUME', time }, origin: 'https://animego.online' }));
const tick = (w) => new Promise(r => w.setTimeout(r, 10));

test('место остановки ставится сразу, если у видео уже есть кадр', async () => {
    const { w, main, sent } = mount({ start: 0, adDuration: 20 });
    assert.equal(sent.find(m => m.type === 'AG_GET_RESUME').episode, '3');
    resumeTo(w, 411);
    await tick(w);
    assert.equal(main.currentTime, 411);
});

// Kodik сам запускает серию по первым данным видео: перемотка до них оставляла видео на паузе с вечной загрузкой
test('место остановки ждёт первых данных видео, чтобы плеер успел запустить серию сам', async () => {
    const { w, main } = mount({ start: 0, readyState: 1, adDuration: 20 });
    resumeTo(w, 411);
    await tick(w);
    assert.equal(main.currentTime, 0, 'до первых данных видео не перематываем');
    main.readyState = 4;
    main.dispatchEvent(new w.Event('loadeddata'));
    main.dispatchEvent(new w.Event('canplay'));
    await tick(w);
    assert.equal(main.currentTime, 411);
});

test('зритель ушёл дальше, пока видео грузилось: место остановки не перематывает', async () => {
    const { w, main } = mount({ start: 0, readyState: 1, adDuration: 20 });
    resumeTo(w, 411);
    main.currentTime = 30;
    main.readyState = 4;
    main.dispatchEvent(new w.Event('canplay'));
    await tick(w);
    assert.equal(main.currentTime, 30);
});

test('Старые метки больше не перематывают уже запущенную серию',()=>{
    for(const [episode,time,expected] of [['3',0,400],['3',111,400],['4',111,400],['3',1500,400]]){
        const {w,main,ad,sent}=mount();
        assert.equal(sent.filter(m=>m.type==='AG_GET_RESUME'&&m.mainVideo).length,1);
        w.dispatchEvent(new w.MessageEvent('message',{data:{type:'AG_RESUME',time,moment:true,episode},origin:'https://animego.me'}));
        assert.equal(main.currentTime,expected);
        assert.equal(ad.currentTime,70);
        w.close();
    }
});

test('досмотренная серия просит следующую и не трогает серию, которую уже смотрят', async () => {
    for (const [start, expected] of [[1, 1], [40, 0]]) {
        let next = 0;
        const { w } = mount({ start, adDuration: 20, finished: () => { next++; } });
        w.dispatchEvent(new w.MessageEvent('message', { data: { type: 'AG_RESUME', time: 0, finished: true }, origin: 'https://animego.online' }));
        await tick(w);
        assert.equal(next, expected);
    }
});
