// Сторож: соседнюю серию переключают только через общий замок (modules/shared/episode-switch.js).
// Зритель жаловался на переход через серию; обход замка в любом новом месте вернул бы эту ошибку незаметно
const test = require('node:test');
const assert = require('node:assert/strict');
const { ROOT, read } = require('./helpers');
const { storeFiles } = require('../tools/build-store-zip');

const files = storeFiles(ROOT).filter(f => f.endsWith('.js'));
const sources = new Map(files.map(f => [f.replace(/\\/g, '/'), read(f)]));
const where = (re) => [...sources].filter(([, code]) => re.test(code)).map(([file]) => file).sort();

/** Каждый вызов call в файле стоит не дальше нескольких строк после обращения к замку */
function afterGate(file, call, gateCall) {
    const lines = sources.get(file).split('\n');
    const bad = [];
    lines.forEach((line, i) => {
        if (!call.test(line) || /^\s*\/\//.test(line)) return;
        const before = lines.slice(Math.max(0, i - 8), i + 1).join('\n');
        if (!gateCall.test(before)) bad.push(`${file}:${i + 1}: ${line.trim()}`);
    });
    return bad;
}

test('команду «соседняя серия» странице отправляет только кадр через замок', () => {
    assert.deepEqual(where(/type:\s*'AG_NAV'/), ['modules/player/frame/episodes.js']);
    assert.deepEqual(afterGate('modules/player/frame/episodes.js', /type:\s*'AG_NAV'/, /gate\.request\(/), []);
});

test('команду «переключи у себя» кадру отправляет только мост страницы, и только кадру, который её прислал', () => {
    assert.deepEqual(where(/type:\s*'AG_SWITCH_KODIK_EPISODE'/), ['features/player-bridge.js']);
    const bridge = sources.get('features/player-bridge.js');
    assert.ok(!/broadcast\(\{\s*type:\s*'AG_SWITCH_KODIK_EPISODE'/.test(bridge), 'рассылка всем кадрам переключала бы серию в каждом');
    assert.match(bridge, /post\(source,\s*\{\s*type:\s*'AG_SWITCH_KODIK_EPISODE'/);
    // Кадр исполняет её через замок
    assert.match(sources.get('content-player.js'), /AG_SWITCH_KODIK_EPISODE[\s\S]{0,200}episodes\.fromPage\(/);
});

test('провайдеры сайтов не переключают серии сами и не шлют команды кадрам', () => {
    const own = [...sources.keys()].filter(f => f.startsWith('providers/'));
    for (const file of own) assert.ok(!/AG_SWITCH_KODIK_EPISODE|AG_NAV/.test(sources.get(file)), file);
    // Переключение кнопками сайта зовёт только мост страницы, и только после замка
    assert.deepEqual(where(/(provider|this)\.(navigate|openEpisode)\(/), ['features/player-bridge.js']);
    assert.deepEqual(afterGate('features/player-bridge.js', /provider\.(navigate|openEpisode)\(/, /nav\.(request|check)\(/), []);
});

test('серию в списке плеера по соседству выбирает только кадр через замок; по номеру — выбор зрителя и смена плеера', () => {
    assert.deepEqual(where(/choose\('episodes'/), ['content-player.js', 'modules/player/frame/episodes.js', 'modules/player/frame/takeover.js']);
    // В content-player.js это продолжение с места остановки: серия выбирается по номеру из учёта просмотра
    assert.match(sources.get('content-player.js'), /list\.findIndex\(o => o\.label === String\(last\.episode\)\)[\s\S]{0,300}choose\('episodes'/);
    const episodes = sources.get('modules/player/frame/episodes.js');
    // Нажатия в списке серий Kodik и выбор в адаптере живут только в open(), а open() зовут только после замка
    assert.deepEqual(afterGate('modules/player/frame/episodes.js', /[^.\w]open\((plan\.to|back)/, /gate\.(request|check)\(/), []);
    assert.equal((episodes.match(/[^.\w]open\(/g) || []).length, 2, 'open() вызывается только в двух местах, оба после замка');
});

test('обхода замка нет: ни force, ни старого switchEpisode', () => {
    for (const [file, code] of sources) {
        assert.ok(!/switchEpisode|switchKodikEpisode|markSwitched/.test(code), file);
    }
    assert.ok(!/\bforce\b/.test(sources.get('modules/player/frame/episodes.js')));
    // Все пути кадра идут в episodes.request(): кнопка оболочки, клавиши, медиаклавиши, конец серии, досмотренная в прошлый раз серия
    const player = sources.get('content-player.js');
    for (const source of ['button', 'media', 'end', 'page-key', 'resume']) assert.match(player, new RegExp(`'${source}'`), source);
    assert.equal((player.match(/episodes\.request\(/g) || []).length, 6);
});

test('замок подключён раньше тех, кто им пользуется', () => {
    const manifest = JSON.parse(read('manifest.json'));
    for (const block of manifest.content_scripts) {
        const js = block.js || [];
        for (const user of ['features/player-bridge.js', 'modules/player/frame/episodes.js']) {
            if (!js.includes(user)) continue;
            const at = js.indexOf('modules/shared/episode-switch.js');
            assert.ok(at !== -1 && at < js.indexOf(user), `${user}: ${block.matches[0]}`);
        }
    }
});
