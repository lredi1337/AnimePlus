// Сервер Anime+: принимает сообщения в поддержку и пересылает их на почту (feedback.js),
// находит ролик опенинга на YouTube для окна расширения (youtube.js)
// и ведёт древо исправлений с голосами зрителей (fixes.js).
// Здесь же жила общая база таймингов опенингов и эндингов. Расширение с 11.4.1 её не использует,
// а за неделю работы она не подтвердила ни одной метки, поэтому в 2026-11 её закрыли.
// Старые версии ещё обращаются к её адресам: они получают пустой ответ, и база при этом не трогается.

import { handleFeedback, feedbackCleanup } from './feedback.js';
import { findVideo } from './youtube.js';
import * as fixes from './fixes.js';

// id расширения Chrome: 32 буквы от a до p. Любого, а не только версии из магазина: многие ставят Anime+ из папки с GitHub
const EXTENSION_ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;
// Ответ на чтение таймингов один и тот же: пусть его держит кэш браузера и Cloudflare
const CLOSED_CACHE_SEC = 7 * 24 * 3600;
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
const writeCors = (origin) => ({ ...CORS, 'Access-Control-Allow-Origin': origin, Vary: 'Origin' });

const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...CORS, ...extra } });

/** Писать могут только расширения: страница любого сайта иначе отправляла бы письма с адресов своих посетителей */
function extensionOrigin(request) {
    const origin = request.headers.get('Origin') || '';
    return EXTENSION_ORIGIN.test(origin) ? origin : null;
}

// Страница поддержки на GitHub Pages: с неё можно только написать в поддержку
const SUPPORT_SITE_ORIGIN = 'https://lredi1337.github.io';

/** Кто может писать по этому адресу: адрес отправителя, который вернётся в CORS, или null */
function allowedOrigin(request, env, pathname) {
    // Страница разработчика лежит на том же сайте, что поддержка; пускает её пароль, а не адрес
    if (pathname.startsWith('/v1/admin/')) return request.headers.get('Origin') === SUPPORT_SITE_ORIGIN ? SUPPORT_SITE_ORIGIN : null;
    const extension = extensionOrigin(request);
    if (extension) return extension;
    return pathname === '/v1/feedback' && request.headers.get('Origin') === SUPPORT_SITE_ORIGIN ? SUPPORT_SITE_ORIGIN : null;
}

const ADMIN_CORS = (origin) => ({
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin'
});

export default {
    async scheduled(_event, env) {
        await feedbackCleanup(env).run();
    },
    async fetch(request, env, ctx) {
        const url = new URL(request.url);
        try {
            const origin = allowedOrigin(request, env, url.pathname);
            if (request.method === 'OPTIONS') {
                if (origin && url.pathname.startsWith('/v1/admin/')) return new Response(null, { status: 204, headers: ADMIN_CORS(origin) });
                return new Response(null, { status: 204, headers: origin ? writeCors(origin) : { Vary: 'Origin' } });
            }
            // Древо исправлений: читать могут все (расширение и страница поддержки), голосовать только расширение
            if (url.pathname === '/v1/fixes' && request.method === 'GET') {
                return json({ fixes: await fixes.listFixes(env) }, 200, { 'Cache-Control': fixes.LIST_CACHE });
            }
            const imageMatch = url.pathname.match(/^\/v1\/fixes\/(\d+)\/image$/);
            if (imageMatch && request.method === 'GET') return (await fixes.image(env, Number(imageMatch[1]))) || json({ error: 'not found' }, 404);
            if (url.pathname === '/v1/fixes/vote' && request.method === 'POST') {
                const ext = extensionOrigin(request);
                if (!ext) return json({ error: 'forbidden' }, 403);
                const { status, body } = await fixes.vote(request, env);
                return json(body, status, writeCors(ext));
            }
            if (url.pathname.startsWith('/v1/admin/')) {
                if (!origin) return json({ error: 'forbidden' }, 403);
                const cors = ADMIN_CORS(origin);
                const denied = await fixes.checkAdmin(request, env);
                if (denied) return json(denied.body, denied.status, cors);
                const done = await fixes.admin(request, env, url.pathname);
                if (!done) return json({ error: 'not found' }, 404, cors);
                if (done.response !== undefined) {
                    if (!done.response) return json({ error: 'not found' }, 404, cors);
                    const headers = new Headers(done.response.headers);
                    for (const [k, v] of Object.entries(cors)) headers.set(k, v);
                    headers.set('Cache-Control', 'no-store');
                    return new Response(done.response.body, { status: 200, headers });
                }
                return json(done.body, done.status, { ...cors, 'Cache-Control': 'no-store' });
            }
            // Закрытая база: меток нет ни у одного тайтла
            if (url.pathname === '/v1/timings' && request.method === 'GET') return json({}, 200, { 'Cache-Control': `public, max-age=${CLOSED_CACHE_SEC}` });
            // Первый ролик поиска YouTube: только для расширения, иначе это был бы открытый посредник к YouTube
            if (url.pathname === '/v1/yt' && request.method === 'GET') {
                const ext = extensionOrigin(request);
                if (!ext) return json({ error: 'forbidden' }, 403);
                const cors = writeCors(ext);
                const q = (url.searchParams.get('q') || '').trim();
                if (!q || q.length > 200) return json({ error: 'bad query' }, 400, cors);
                return json(await findVideo(q, { cache: globalThis.caches && caches.default }), 200, cors);
            }
            if (request.method === 'POST' && (url.pathname === '/v1/report' || url.pathname === '/v1/feedback')) {
                if (!origin) return json({ error: 'forbidden' }, 403);
                const cors = writeCors(origin);
                // Старая версия запоминает отправленный отчёт только после успешного ответа: без него повторяла бы его при каждом просмотре
                if (url.pathname === '/v1/report') return json({ ok: true }, 200, cors);
                const { status, body } = await handleFeedback(request, env, { fromSite: origin === SUPPORT_SITE_ORIGIN });
                return json(body, status, cors);
            }
            return json({ error: 'not found' }, 404);
        } catch (e) {
            return json({ error: 'server' }, 500);
        }
    }
};
