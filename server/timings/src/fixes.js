// Древо исправлений: зрители видят, что стало с их письмами в поддержку, и голосуют, помогло ли исправление.
// Запись — письмо зрителя (скриншот и короткий пересказ) и шаги по нему: «в работе», «исправлено в 16.6.1»,
// после дизлайков «снова исправлено». Голосуют за последний шаг со статусом «исправлено», из расширения:
// одна установка — один голос. К дизлайку можно приложить короткий комментарий, его видит только разработчик.
// Записи ведёт разработчик на странице pages/admin.html, пароль в секрете ADMIN_PASSWORD.
// Скриншоты разработчик закрашивает сам до загрузки: сервер их не проверяет и отдаёт всем.

export const AREAS = ['player', 'site', 'shiki', 'ext', 'idea'];
export const STATUSES = ['fixed', 'working', 'open', 'declined'];

const MAX_TITLE = 120;
const MAX_TEXT = 1500;
const MAX_COMMENT = 300;
export const MAX_IMAGE = 1500 * 1024;
const MAX_JSON = 8000;
const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;
export const VOTES_PER_IP_DAY = 60;
export const ADMIN_FAILS_PER_HOUR = 10;
const LIST_CACHE_SEC = 60;
const IMAGE_CACHE_SEC = 7 * 24 * 3600;

const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f]/g;
const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const VOTER = /^[A-Za-z0-9-]{16,64}$/;

const clean = (value, max, { multiline = true } = {}) => {
    if (typeof value !== 'string') return null;
    let text = value.replace(/\r\n?/g, '\n').replace(CONTROL_CHARS, '');
    if (!multiline) text = text.replace(/\s+/g, ' ');
    text = text.trim();
    return text.length <= max ? text : null;
};

/** Запись: область, заголовок и пересказ письма. Возвращает чистые поля или null */
export function validateFix(body) {
    if (!body || typeof body !== 'object') return null;
    if (!AREAS.includes(body.area)) return null;
    const title = clean(body.title, MAX_TITLE, { multiline: false });
    const report = body.report == null ? '' : clean(body.report, MAX_TEXT);
    if (!title || report === null) return null;
    return { area: body.area, title, report };
}

/** Шаг по записи: статус, что сделано и версия, где исправлено */
export function validateUpdate(body) {
    if (!body || typeof body !== 'object') return null;
    if (!STATUSES.includes(body.status)) return null;
    const text = body.text == null ? '' : clean(body.text, MAX_TEXT);
    if (text === null) return null;
    const version = body.version == null || body.version === '' ? '' : (VERSION.test(body.version) ? body.version : null);
    if (version === null) return null;
    return { status: body.status, text, version };
}

/** Голос из расширения: 1 — помогло, -1 — ошибка осталась, 0 — снять голос */
export function validateVote(body) {
    if (!body || typeof body !== 'object') return null;
    if (!Number.isInteger(body.update) || body.update < 1) return null;
    if (typeof body.voter !== 'string' || !VOTER.test(body.voter)) return null;
    if (![1, -1, 0].includes(body.vote)) return null;
    const comment = body.vote === -1 && body.comment != null ? clean(body.comment, MAX_COMMENT) : '';
    if (comment === null) return null;
    const version = VERSION.test(body.version) ? body.version : '';
    return { update: body.update, voter: body.voter, vote: body.vote, comment, version };
}

/** Тип картинки по первым байтам: на слово загрузчика не полагаемся */
export function imageType(bytes) {
    const b = bytes;
    if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
    if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
    if (b.length > 12 && String.fromCharCode(b[0], b[1], b[2], b[3]) === 'RIFF' && String.fromCharCode(b[8], b[9], b[10], b[11]) === 'WEBP') return 'image/webp';
    return null;
}

const sha256 = async (text) => {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
};
const short = async (text) => (await sha256(text)).slice(0, 24);

/** Сравнение без утечки по времени: длина хэшей одинаковая всегда */
const sameSecret = async (a, b) => {
    const x = await sha256(`pw|${a}`);
    const y = await sha256(`pw|${b}`);
    let diff = 0;
    for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
    return diff === 0;
};

const readJson = async (request) => {
    const raw = await request.text();
    if (raw.length > MAX_JSON) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
};

const asBytes = (blob) => (blob == null ? null : new Uint8Array(blob));

/**
 * Записи с шагами и счётом голосов. admin — со скрытыми записями и комментариями к дизлайкам.
 * Порядок: сначала записи, где последний шаг новее
 */
export async function listFixes(env, { admin = false } = {}) {
    const fixesSql = `SELECT id, area, title, report, image_at, hidden, created FROM fixes${admin ? '' : ' WHERE hidden = 0'}`;
    const { results: fixes } = await env.DB.prepare(fixesSql).all();
    const { results: updates } = await env.DB.prepare(
        `SELECT u.id, u.fix_id, u.status, u.text, u.version, u.ts,
                COALESCE(SUM(CASE WHEN v.vote = 1 THEN 1 ELSE 0 END), 0) AS likes,
                COALESCE(SUM(CASE WHEN v.vote = -1 THEN 1 ELSE 0 END), 0) AS dislikes
         FROM fix_updates u LEFT JOIN fix_votes v ON v.update_id = u.id
         GROUP BY u.id ORDER BY u.ts, u.id`
    ).all();
    let comments = [];
    if (admin) {
        ({ results: comments } = await env.DB.prepare(
            "SELECT update_id, comment, version, ts FROM fix_votes WHERE vote = -1 AND comment != '' ORDER BY ts DESC"
        ).all());
    }
    const byFix = new Map(fixes.map(f => [f.id, {
        id: f.id, area: f.area, title: f.title, report: f.report,
        image: f.image_at || null, created: f.created,
        ...(admin ? { hidden: !!f.hidden } : {}),
        updates: []
    }]));
    for (const u of updates) {
        const fix = byFix.get(u.fix_id);
        if (!fix) continue;
        const step = { id: u.id, status: u.status, text: u.text, version: u.version, ts: u.ts, likes: Number(u.likes), dislikes: Number(u.dislikes) };
        if (admin) step.comments = comments.filter(c => c.update_id === u.id).map(c => ({ comment: c.comment, version: c.version, ts: c.ts }));
        fix.updates.push(step);
    }
    const last = (f) => (f.updates.length ? f.updates[f.updates.length - 1].ts : f.created);
    return [...byFix.values()].filter(f => admin || f.updates.length).sort((a, b) => last(b) - last(a) || b.id - a.id);
}

/** Голос зрителя. Возвращает { status, body } */
export async function vote(request, env, now = Date.now()) {
    const data = validateVote(await readJson(request));
    if (!data) return { status: 400, body: { error: 'bad vote' } };
    const row = await env.DB.prepare(
        `SELECT u.id, u.status, u.fix_id, f.hidden,
                (SELECT MAX(id) FROM fix_updates WHERE fix_id = u.fix_id) AS latest
         FROM fix_updates u JOIN fixes f ON f.id = u.fix_id WHERE u.id = ?`
    ).bind(data.update).first();
    if (!row || row.hidden) return { status: 404, body: { error: 'not found' } };
    // Голос за прежний шаг ничего не скажет о новом исправлении
    if (row.latest !== row.id || row.status !== 'fixed') return { status: 409, body: { error: 'stale' } };

    const voter = await short(`${env.REPORT_SALT}|voter|${data.voter}`);
    const ip = await short(`${env.REPORT_SALT}|vote-ip|${request.headers.get('CF-Connecting-IP') || ''}`);
    const own = await env.DB.prepare('SELECT vote FROM fix_votes WHERE update_id = ? AND voter = ?').bind(data.update, voter).first();
    if (!own && data.vote !== 0) {
        const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM fix_votes WHERE ip = ? AND ts > ?').bind(ip, now - DAY_MS).first();
        if (n >= VOTES_PER_IP_DAY) return { status: 429, body: { error: 'limit' } };
    }
    if (data.vote === 0) {
        await env.DB.prepare('DELETE FROM fix_votes WHERE update_id = ? AND voter = ?').bind(data.update, voter).run();
    } else {
        await env.DB.prepare(
            `INSERT INTO fix_votes (update_id, voter, ip, vote, comment, version, ts) VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (update_id, voter) DO UPDATE SET ip = excluded.ip, vote = excluded.vote, comment = excluded.comment, version = excluded.version, ts = excluded.ts`
        ).bind(data.update, voter, ip, data.vote, data.comment, data.version, now).run();
    }
    const counts = await env.DB.prepare(
        'SELECT COALESCE(SUM(CASE WHEN vote = 1 THEN 1 ELSE 0 END), 0) AS likes, COALESCE(SUM(CASE WHEN vote = -1 THEN 1 ELSE 0 END), 0) AS dislikes FROM fix_votes WHERE update_id = ?'
    ).bind(data.update).first();
    return { status: 200, body: { ok: true, likes: Number(counts.likes), dislikes: Number(counts.dislikes) } };
}

/** Пароль страницы разработчика. Возвращает null, если пустить, иначе { status, body } */
export async function checkAdmin(request, env, now = Date.now()) {
    if (!env.ADMIN_PASSWORD) return { status: 503, body: { error: 'off' } };
    const ip = await short(`${env.REPORT_SALT}|admin|${request.headers.get('CF-Connecting-IP') || ''}`);
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM admin_fail WHERE ip = ? AND ts > ?').bind(ip, now - HOUR_MS).first();
    if (n >= ADMIN_FAILS_PER_HOUR) return { status: 429, body: { error: 'limit' } };
    // В заголовке только латиница: страница кодирует пароль (encodeURIComponent), и он может быть русским
    let given = '';
    try { given = decodeURIComponent((request.headers.get('Authorization') || '').replace(/^Bearer /, '')); } catch (e) {}
    if (given && await sameSecret(given, env.ADMIN_PASSWORD)) return null;
    await env.DB.batch([
        env.DB.prepare('INSERT INTO admin_fail (ip, ts) VALUES (?, ?)').bind(ip, now),
        env.DB.prepare('DELETE FROM admin_fail WHERE ts < ?').bind(now - DAY_MS)
    ]);
    return { status: 401, body: { error: 'password' } };
}

const fixExists = async (env, id) => !!(await env.DB.prepare('SELECT id FROM fixes WHERE id = ?').bind(id).first());

/** Действия страницы разработчика (пароль уже проверен). Возвращает { status, body } или null, если адрес не тот */
export async function admin(request, env, pathname, now = Date.now()) {
    const method = request.method;
    let m;
    if (pathname === '/v1/admin/login' && method === 'POST') return { status: 200, body: { ok: true } };
    if (pathname === '/v1/admin/fixes' && method === 'GET') return { status: 200, body: { fixes: await listFixes(env, { admin: true }) } };
    if (pathname === '/v1/admin/fixes' && method === 'POST') {
        const body = await readJson(request);
        const fix = validateFix(body);
        const step = body && validateUpdate(body.update || {});
        if (!fix || !step) return { status: 400, body: { error: 'bad fix' } };
        const created = await env.DB.prepare('INSERT INTO fixes (area, title, report, hidden, created) VALUES (?, ?, ?, ?, ?) RETURNING id')
            .bind(fix.area, fix.title, fix.report, body.hidden ? 1 : 0, now).first();
        await env.DB.prepare('INSERT INTO fix_updates (fix_id, status, text, version, ts) VALUES (?, ?, ?, ?, ?)')
            .bind(created.id, step.status, step.text, step.version, now).run();
        return { status: 200, body: { ok: true, id: created.id } };
    }
    if ((m = pathname.match(/^\/v1\/admin\/fixes\/(\d+)$/))) {
        const id = Number(m[1]);
        if (!await fixExists(env, id)) return { status: 404, body: { error: 'not found' } };
        if (method === 'PATCH') {
            const body = await readJson(request);
            const fix = validateFix(body);
            if (!fix) return { status: 400, body: { error: 'bad fix' } };
            await env.DB.prepare('UPDATE fixes SET area = ?, title = ?, report = ?, hidden = ? WHERE id = ?')
                .bind(fix.area, fix.title, fix.report, body.hidden ? 1 : 0, id).run();
            return { status: 200, body: { ok: true } };
        }
        if (method === 'DELETE') {
            await env.DB.batch([
                env.DB.prepare('DELETE FROM fix_votes WHERE update_id IN (SELECT id FROM fix_updates WHERE fix_id = ?)').bind(id),
                env.DB.prepare('DELETE FROM fix_updates WHERE fix_id = ?').bind(id),
                env.DB.prepare('DELETE FROM fixes WHERE id = ?').bind(id)
            ]);
            return { status: 200, body: { ok: true } };
        }
    }
    if ((m = pathname.match(/^\/v1\/admin\/fixes\/(\d+)\/image$/))) {
        const id = Number(m[1]);
        if (!await fixExists(env, id)) return { status: 404, body: { error: 'not found' } };
        if (method === 'PUT') {
            const bytes = new Uint8Array(await request.arrayBuffer());
            if (!bytes.length || bytes.length > MAX_IMAGE) return { status: 413, body: { error: 'too big' } };
            const type = imageType(bytes);
            if (!type) return { status: 415, body: { error: 'not image' } };
            await env.DB.prepare('UPDATE fixes SET image = ?, image_type = ?, image_at = ? WHERE id = ?').bind(bytes, type, now, id).run();
            return { status: 200, body: { ok: true, image: now } };
        }
        // Скрытые записи зрителям не отдаются, а странице разработчика нужен их скриншот
        if (method === 'GET') return { status: 200, response: await image(env, id, { admin: true }) };
        if (method === 'DELETE') {
            await env.DB.prepare('UPDATE fixes SET image = NULL, image_type = NULL, image_at = NULL WHERE id = ?').bind(id).run();
            return { status: 200, body: { ok: true } };
        }
    }
    if ((m = pathname.match(/^\/v1\/admin\/fixes\/(\d+)\/updates$/)) && method === 'POST') {
        const id = Number(m[1]);
        if (!await fixExists(env, id)) return { status: 404, body: { error: 'not found' } };
        const step = validateUpdate(await readJson(request));
        if (!step) return { status: 400, body: { error: 'bad update' } };
        const row = await env.DB.prepare('INSERT INTO fix_updates (fix_id, status, text, version, ts) VALUES (?, ?, ?, ?, ?) RETURNING id')
            .bind(id, step.status, step.text, step.version, now).first();
        return { status: 200, body: { ok: true, id: row.id } };
    }
    if ((m = pathname.match(/^\/v1\/admin\/updates\/(\d+)$/))) {
        const id = Number(m[1]);
        const row = await env.DB.prepare('SELECT fix_id FROM fix_updates WHERE id = ?').bind(id).first();
        if (!row) return { status: 404, body: { error: 'not found' } };
        if (method === 'PATCH') {
            const step = validateUpdate(await readJson(request));
            if (!step) return { status: 400, body: { error: 'bad update' } };
            await env.DB.prepare('UPDATE fix_updates SET status = ?, text = ?, version = ? WHERE id = ?').bind(step.status, step.text, step.version, id).run();
            return { status: 200, body: { ok: true } };
        }
        if (method === 'DELETE') {
            // У записи остаётся хотя бы один шаг: без него её не видно зрителям
            const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM fix_updates WHERE fix_id = ?').bind(row.fix_id).first();
            if (n <= 1) return { status: 409, body: { error: 'last update' } };
            await env.DB.batch([
                env.DB.prepare('DELETE FROM fix_votes WHERE update_id = ?').bind(id),
                env.DB.prepare('DELETE FROM fix_updates WHERE id = ?').bind(id)
            ]);
            return { status: 200, body: { ok: true } };
        }
    }
    return null;
}

/** Скриншот записи: только картинка, без возможности стать страницей */
export async function image(env, id, { admin = false } = {}) {
    const row = await env.DB.prepare(`SELECT image, image_type FROM fixes WHERE id = ?${admin ? '' : ' AND hidden = 0'} AND image IS NOT NULL`).bind(id).first();
    if (!row) return null;
    return new Response(asBytes(row.image), {
        headers: {
            'Content-Type': row.image_type,
            'Cache-Control': `public, max-age=${IMAGE_CACHE_SEC}, immutable`,
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'",
            'Access-Control-Allow-Origin': '*',
            'Cross-Origin-Resource-Policy': 'cross-origin'
        }
    });
}

export const LIST_CACHE = `public, max-age=${LIST_CACHE_SEC}`;
