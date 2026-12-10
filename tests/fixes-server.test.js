// Древо исправлений на сервере: записи, голоса зрителей, пароль страницы разработчика.
// База — настоящий SQLite со схемой server/timings/schema.sql, обёрнутый в интерфейс D1
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const load = () => import('../server/timings/src/index.js');
const loadFixes = () => import('../server/timings/src/fixes.js');

const EXT = 'chrome-extension://mgcaideibpbdddnbedoefmabladoaajg';
const SITE = 'https://lredi1337.github.io';
const PASSWORD = 'секрет-разработчика';
const VOTER = 'a1b2c3d4-e5f6-4711-8899-aabbccddeeff';

/** D1 поверх SQLite: prepare/bind/first/all/run и batch */
function makeD1() {
    const db = new DatabaseSync(':memory:');
    db.exec(fs.readFileSync(path.join(__dirname, '../server/timings/schema.sql'), 'utf8'));
    const statement = (sql, args = []) => ({
        bind: (...next) => statement(sql, next),
        first: async () => db.prepare(sql).get(...args) || null,
        all: async () => ({ results: db.prepare(sql).all(...args) }),
        run: async () => { db.prepare(sql).run(...args); return { success: true }; },
        _exec: () => db.prepare(sql).run(...args)
    });
    return { db, prepare: (sql) => statement(sql), batch: async (list) => { for (const s of list) s._exec(); } };
}

function makeEnv(extra = {}) {
    return { DB: makeD1(), REPORT_SALT: 'salt', ADMIN_PASSWORD: PASSWORD, ...extra };
}

const call = async (env, method, url, { origin, body, password, ip = '1.1.1.1', raw } = {}) => {
    const { default: worker } = await load();
    const headers = { 'CF-Connecting-IP': ip };
    if (origin) headers.Origin = origin;
    if (password) headers.Authorization = `Bearer ${encodeURIComponent(password)}`;
    const init = { method, headers };
    if (raw) init.body = raw;
    else if (body !== undefined) { init.body = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
    const res = await worker.fetch(new Request(`https://x.test${url}`, init), env, { waitUntil() {} });
    const type = res.headers.get('Content-Type') || '';
    return { res, status: res.status, data: type.includes('json') ? await res.json() : null };
};
const admin = (env, method, url, body, options = {}) => call(env, method, url, { origin: SITE, password: PASSWORD, body, ...options });

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

async function addFix(env, status = 'fixed', extra = {}) {
    const { data } = await admin(env, 'POST', '/v1/admin/fixes', {
        area: 'player', title: 'Серия перематывается на две', report: 'AnimeGO, Kodik: переключает через одну',
        update: { status, text: 'Переход теперь ровно на одну серию', version: '16.6.1' }, ...extra
    });
    return data.id;
}
const list = async (env) => (await call(env, 'GET', '/v1/fixes')).data.fixes;
const voteFor = (env, update, vote, more = {}) => call(env, 'POST', '/v1/fixes/vote', { origin: EXT, body: { update, voter: VOTER, vote, version: '16.6.1', ...more }, ...more.options });

test('запись с шагом видна всем, скрытая — только разработчику', async () => {
    const env = makeEnv();
    const id = await addFix(env);
    await addFix(env, 'working', { title: 'Черновик', hidden: true });
    const fixes = await list(env);
    assert.equal(fixes.length, 1);
    assert.equal(fixes[0].id, id);
    assert.equal(fixes[0].area, 'player');
    assert.equal(fixes[0].updates[0].status, 'fixed');
    assert.equal(fixes[0].updates[0].version, '16.6.1');
    assert.equal(fixes[0].hidden, undefined, 'зрителям признак скрытия не нужен');
    const own = (await admin(env, 'GET', '/v1/admin/fixes')).data.fixes;
    assert.equal(own.length, 2);
    assert.ok(own.some(f => f.hidden));
});

test('страница разработчика: без пароля, с неверным паролем и не с того сайта не пускает', async () => {
    const env = makeEnv();
    assert.equal((await call(env, 'GET', '/v1/admin/fixes', { origin: SITE })).status, 401);
    assert.equal((await call(env, 'GET', '/v1/admin/fixes', { origin: SITE, password: 'не тот' })).status, 401);
    assert.equal((await call(env, 'GET', '/v1/admin/fixes', { origin: EXT, password: PASSWORD })).status, 403, 'расширение не страница разработчика');
    assert.equal((await call(env, 'GET', '/v1/admin/fixes', { password: PASSWORD })).status, 403);
    assert.equal((await admin(env, 'POST', '/v1/admin/login')).status, 200);
    assert.equal((await admin(makeEnv({ ADMIN_PASSWORD: '' }), 'POST', '/v1/admin/login')).status, 503, 'без секрета страница выключена');
});

test('перебор пароля упирается в лимит, даже верный пароль потом ждёт', async () => {
    const env = makeEnv();
    const { ADMIN_FAILS_PER_HOUR } = await loadFixes();
    for (let i = 0; i < ADMIN_FAILS_PER_HOUR; i++) assert.equal((await call(env, 'POST', '/v1/admin/login', { origin: SITE, password: `x${i}` })).status, 401);
    assert.equal((await admin(env, 'POST', '/v1/admin/login')).status, 429);
    assert.equal((await admin(env, 'POST', '/v1/admin/login', undefined, { ip: '2.2.2.2' })).status, 200, 'лимит у адреса, а не у всех');
});

test('предзапрос страницы разработчика разрешает пароль в заголовке только её сайту', async () => {
    const env = makeEnv();
    const ok = await call(env, 'OPTIONS', '/v1/admin/fixes', { origin: SITE });
    assert.equal(ok.res.headers.get('Access-Control-Allow-Origin'), SITE);
    assert.match(ok.res.headers.get('Access-Control-Allow-Headers'), /Authorization/);
    const other = await call(env, 'OPTIONS', '/v1/admin/fixes', { origin: 'https://evil.test' });
    assert.equal(other.res.headers.get('Access-Control-Allow-Origin'), null);
});

test('лайк и дизлайк: один голос с установки, его можно сменить и снять', async () => {
    const env = makeEnv();
    await addFix(env);
    const step = (await list(env))[0].updates[0].id;
    let r = await voteFor(env, step, 1);
    assert.deepEqual(r.data, { ok: true, likes: 1, dislikes: 0 });
    assert.equal(r.res.headers.get('Access-Control-Allow-Origin'), EXT);
    r = await voteFor(env, step, 1);
    assert.equal(r.data.likes, 1, 'повтор не добавляет голос');
    r = await voteFor(env, step, -1, { comment: 'Снова через одну на Kodik, серия 3' });
    assert.deepEqual([r.data.likes, r.data.dislikes], [0, 1]);
    r = await voteFor(env, step, 0);
    assert.deepEqual([r.data.likes, r.data.dislikes], [0, 0]);
    const [fix] = await list(env);
    assert.deepEqual([fix.updates[0].likes, fix.updates[0].dislikes], [0, 0]);
});

test('комментарий к дизлайку видит только разработчик', async () => {
    const env = makeEnv();
    await addFix(env);
    const step = (await list(env))[0].updates[0].id;
    await voteFor(env, step, -1, { comment: '  Снова через одну\u0007 ' });
    assert.equal(JSON.stringify(await list(env)).includes('Снова'), false);
    const [own] = (await admin(env, 'GET', '/v1/admin/fixes')).data.fixes;
    assert.deepEqual(own.updates[0].comments.map(c => [c.comment, c.version]), [['Снова через одну', '16.6.1']]);
    // К лайку комментарий не сохраняется
    await voteFor(env, step, 1, { comment: 'спасибо' });
    const [after] = (await admin(env, 'GET', '/v1/admin/fixes')).data.fixes;
    assert.equal(after.updates[0].comments.length, 0);
});

test('голосовать можно только из расширения и только за последний шаг «исправлено»', async () => {
    const env = makeEnv();
    const id = await addFix(env);
    const first = (await list(env))[0].updates[0].id;
    assert.equal((await call(env, 'POST', '/v1/fixes/vote', { origin: SITE, body: { update: first, voter: VOTER, vote: 1 } })).status, 403);
    assert.equal((await call(env, 'POST', '/v1/fixes/vote', { body: { update: first, voter: VOTER, vote: 1 } })).status, 403);
    // После дизлайков разработчик добавил новый шаг: старый голос ничего не говорит о новом исправлении
    await admin(env, 'POST', `/v1/admin/fixes/${id}/updates`, { status: 'working', text: 'Ищу, где ещё перескакивает' });
    assert.equal((await voteFor(env, first, 1)).status, 409);
    const working = (await list(env))[0].updates[1].id;
    assert.equal((await voteFor(env, working, 1)).status, 409, 'за «в работе» не голосуют');
    await admin(env, 'POST', `/v1/admin/fixes/${id}/updates`, { status: 'fixed', text: 'Исправлено ещё раз', version: '16.6.2' });
    const second = (await list(env))[0].updates[2].id;
    assert.equal((await voteFor(env, second, 1)).status, 200);
    assert.equal((await voteFor(env, 999, 1)).status, 404);
});

test('неверный голос отклоняется', async () => {
    const env = makeEnv();
    await addFix(env);
    const step = (await list(env))[0].updates[0].id;
    for (const bad of [{ vote: 2 }, { vote: '1' }, { voter: 'коротко' }, { voter: 'x'.repeat(65) }, { update: 'abc' }, { comment: 'я'.repeat(301), vote: -1 }]) {
        const body = { update: step, voter: VOTER, vote: 1, ...bad };
        assert.equal((await call(env, 'POST', '/v1/fixes/vote', { origin: EXT, body })).status, 400, JSON.stringify(bad));
    }
    assert.equal((await call(env, 'POST', '/v1/fixes/vote', { origin: EXT, raw: 'не json' })).status, 400);
});

test('с одного адреса не больше лимита новых голосов за сутки', async () => {
    const env = makeEnv();
    const { VOTES_PER_IP_DAY } = await loadFixes();
    for (let i = 0; i < 3; i++) await addFix(env, 'fixed', { title: `Запись ${i}` });
    const steps = (await list(env)).map(f => f.updates[0].id);
    let count = 0;
    let last = null;
    for (let i = 0; count < VOTES_PER_IP_DAY + 1; i++) {
        for (const step of steps) {
            if (count >= VOTES_PER_IP_DAY + 1) break;
            last = await call(env, 'POST', '/v1/fixes/vote', { origin: EXT, body: { update: step, voter: `voter-${String(i).padStart(12, '0')}`, vote: 1 } });
            count++;
        }
    }
    assert.equal(last.status, 429);
    const other = await call(env, 'POST', '/v1/fixes/vote', { origin: EXT, ip: '9.9.9.9', body: { update: steps[0], voter: VOTER, vote: 1 } });
    assert.equal(other.status, 200);
});

test('скриншот: только картинки, не больше лимита, отдаётся как картинка', async () => {
    const env = makeEnv();
    const id = await addFix(env);
    const { MAX_IMAGE } = await loadFixes();
    assert.equal((await admin(env, 'PUT', `/v1/admin/fixes/${id}/image`, undefined, { raw: new TextEncoder().encode('<script>alert(1)</script>') })).status, 415);
    assert.equal((await admin(env, 'PUT', `/v1/admin/fixes/${id}/image`, undefined, { raw: new Uint8Array(MAX_IMAGE + 1) })).status, 413);
    assert.equal((await call(env, 'PUT', `/v1/admin/fixes/${id}/image`, { origin: SITE, raw: PNG })).status, 401);
    const put = await admin(env, 'PUT', `/v1/admin/fixes/${id}/image`, undefined, { raw: PNG });
    assert.equal(put.status, 200);
    const [fix] = await list(env);
    assert.equal(fix.image, put.data.image);
    const img = await call(env, 'GET', `/v1/fixes/${id}/image`);
    assert.equal(img.status, 200);
    assert.equal(img.res.headers.get('Content-Type'), 'image/png');
    assert.equal(img.res.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.deepEqual(new Uint8Array(await img.res.arrayBuffer()), PNG);
    await admin(env, 'DELETE', `/v1/admin/fixes/${id}/image`);
    assert.equal((await call(env, 'GET', `/v1/fixes/${id}/image`)).status, 404);
});

test('скриншот скрытой записи видит только разработчик', async () => {
    const env = makeEnv();
    const id = await addFix(env, 'working', { hidden: true });
    await admin(env, 'PUT', `/v1/admin/fixes/${id}/image`, undefined, { raw: PNG });
    assert.equal((await call(env, 'GET', `/v1/fixes/${id}/image`)).status, 404);
    const own = await admin(env, 'GET', `/v1/admin/fixes/${id}/image`);
    assert.equal(own.status, 200);
    assert.equal(own.res.headers.get('Access-Control-Allow-Origin'), SITE);
});

test('правка, удаление шага и записи', async () => {
    const env = makeEnv();
    const id = await addFix(env);
    assert.equal((await admin(env, 'PATCH', `/v1/admin/fixes/${id}`, { area: 'site', title: 'Новое название', report: '' })).status, 200);
    let [fix] = await list(env);
    assert.deepEqual([fix.area, fix.title], ['site', 'Новое название']);
    const step = fix.updates[0].id;
    assert.equal((await admin(env, 'DELETE', `/v1/admin/updates/${step}`)).status, 409, 'последний шаг не удаляется');
    await admin(env, 'POST', `/v1/admin/fixes/${id}/updates`, { status: 'open', text: '' });
    assert.equal((await admin(env, 'PATCH', `/v1/admin/updates/${step}`, { status: 'declined', text: 'Не ошибка', version: '' })).status, 200);
    assert.equal((await admin(env, 'DELETE', `/v1/admin/updates/${step}`)).status, 200);
    [fix] = await list(env);
    assert.deepEqual(fix.updates.map(u => u.status), ['open']);
    await voteFor(env, fix.updates[0].id, 1);
    assert.equal((await admin(env, 'DELETE', `/v1/admin/fixes/${id}`)).status, 200);
    assert.deepEqual(await list(env), []);
    assert.equal(env.DB.db.prepare('SELECT COUNT(*) AS n FROM fix_votes').get().n, 0, 'голоса удалены вместе с записью');
});

test('неверная запись отклоняется', async () => {
    const env = makeEnv();
    const good = { area: 'player', title: 'Заголовок', update: { status: 'fixed', text: '', version: '16.6.1' } };
    for (const bad of [{ area: 'constructor' }, { title: '' }, { title: 'я'.repeat(121) }, { update: { status: 'done' } }, { update: { status: 'fixed', version: '16.6' } }, { report: 'я'.repeat(1501) }]) {
        assert.equal((await admin(env, 'POST', '/v1/admin/fixes', { ...good, ...bad })).status, 400, JSON.stringify(bad));
    }
    assert.equal((await admin(env, 'POST', '/v1/admin/fixes', good)).status, 200);
    assert.equal((await admin(env, 'GET', '/v1/admin/nothing')).status, 404);
});

test('свежие шаги поднимают запись наверх', async () => {
    const env = makeEnv();
    const realNow = Date.now;
    let t = 1_000_000;
    Date.now = () => t;
    try {
        const old = await addFix(env, 'fixed', { title: 'Старая' });
        t += 1000;
        await addFix(env, 'fixed', { title: 'Новая' });
        assert.deepEqual((await list(env)).map(f => f.title), ['Новая', 'Старая']);
        t += 1000;
        await admin(env, 'POST', `/v1/admin/fixes/${old}/updates`, { status: 'fixed', text: 'Ещё раз', version: '16.6.2' });
        assert.deepEqual((await list(env)).map(f => f.title), ['Старая', 'Новая']);
    } finally {
        Date.now = realNow;
    }
});
