// Живые проверки расширения в настоящем Chrome. Запуск и условия: tools/stand/README.md
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, wait, prepareExtension, launch, reporter } = require('./lib');

const CVH_TITLES = {
    jutsu: 'https://jut-su.net/9173-kiberpank-beguschie-po-kraju-2-sezon.html',
    club: 'https://yammyanime.club/catalog/item/kiberpank-beguschie-po-krayu-2',
    online: 'https://animego.online/9230-kiberpank-beguschie-po-krayu-2.html',
    tv: 'https://yummyanime.tv/1231-kiberpank-beguschie-po-kraju-p1.html'
};
const KODIK_TAB_TITLES = {
    jutsu: 'https://jut-su.net/3552-monolog-farmacevta-h2.html',
    club: 'https://yammyanime.club/catalog/item/monolog-farmacevta-3-sezon-e1',
    online: 'https://animego.online/6003-monolog-farmacevta-3-sezon-r1.html',
    tv: 'https://yummyanime.tv/8522-monolog-farmacevta-3-sezon-u1.html'
};
const SHELL = "document.getElementById('ag-shell').shadowRoot";
const CVH = "document.querySelector('.shadow-root-container').shadowRoot";
const GUIDE_DONE = "chrome.storage.local.set({ ag_guide: { tourDone: true, tour: 17, tipsDone: true, switchTipDone: true, clipTipDone: true, dockTipDone: true, questHidden: true } })";

function parseArgs(argv) {
    const [scenario, ...rest] = argv;
    const opts = { scenario, sites: Object.keys(CVH_TITLES) };
    for (let i = 0; i < rest.length; i += 2) {
        const value = rest[i + 1];
        if (rest[i] === '--proxy') opts.proxy = value;
        else if (rest[i] === '--adblock') opts.adblock = value;
        else if (rest[i] === '--sites') { opts.sites = value.split(','); opts.sitesGiven = true; }
        else if (rest[i] === '--url') opts.url = value;
        else if (rest[i] === '--count') opts.count = Number(value);
        else if (rest[i] === '--out') opts.out = value;
        else if (rest[i] === '--speed') opts.speed = Number(value);
        else if (rest[i] === '--no-extension') { opts.noExtension = true; i -= 1; }
        else throw new Error(`неизвестный параметр ${rest[i]}`);
    }
    return opts;
}

/** Расширение с настройками обычного зрителя, по желанию рядом с блокировщиком */
async function startBrowser(opts) {
    const b = launch({ proxy: opts.proxy });
    const extId = await b.loadExtension(prepareExtension());
    if (opts.adblock) {
        const blockId = await b.loadExtension(opts.adblock);
        await wait(4000);
        const sw = await b.serviceWorker(blockId);
        // Русский набор правил в копии AdGuard выключен: без него реклама Яндекса не режется
        await b.ev(sw, "chrome.declarativeNetRequest.updateEnabledRulesets({ enableRulesetIds: ['ruleset_1', 'ruleset_2'] })");
    }
    const worker = await b.serviceWorker(extId);
    await b.ev(worker, GUIDE_DONE);
    return { b, extId, worker };
}

const country = (b, worker) => b.ev(worker, "fetch('https://ipinfo.io/json').then(r => r.json()).then(j => j.country).catch(() => null)");

/** Открывает тайтл и листает до плеера: сайт грузит его, только когда до него долистали */
async function openTitle(b, url) {
    const page = await b.openPage(url);
    await wait(14000);
    await b.ev(page.session, "(() => { const box = document.querySelector('[data-player-anime-id], #video-player, .player-video'); if (box) box.scrollIntoView({ block: 'center' }); })()");
    await wait(14000);
    return page;
}

const frameOf = async (b, pattern) => (await b.targets('iframe')).find(t => pattern.test(t.url));
const rectOf = (b, session, selector) => b.ev(session, `(() => { const el = ${SHELL}.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`);
const wake = async (b, session) => {
    await b.mouse(session, 'mouseMoved', 300, 300);
    await b.mouse(session, 'mouseMoved', 320, 320);
    await wait(400);
};
const pressShell = async (b, session, selector) => {
    await wake(b, session);
    const at = await rectOf(b, session, selector);
    if (at) await b.clickAt(session, at);
    return !!at;
};
const cvhVideo = (b, session) => b.ev(session, `(() => { const v = ${CVH}.querySelector('video.player-media'); return v ? { t: Math.round(v.currentTime), d: Math.round(v.duration || 0), h: v.videoHeight, paused: v.paused } : null; })()`);

/** Кадр CVH с оболочкой и запущенной серией (реклама может идти до полутора минут) */
async function startCvh(b, url, r) {
    const page = await openTitle(b, url);
    // Расширение открывает Kodik по умолчанию: CVH выбираем его вкладкой на странице
    await b.ev(page.session, "(() => { const slots = [...document.querySelectorAll('[data-player-slot]')]; const i = slots.findIndex(s => /cvh/i.test(s.dataset.playerTitle || '')); const tab = document.querySelectorAll('.tabs-block__select > *')[i]; if (tab) tab.click(); })()");
    await wait(4000);
    const target = await frameOf(b, /cdnvideohub\.com/);
    if (!target) {
        r.check('кадр CVH есть', false);
        return { page };
    }
    const frame = await b.attach(target.targetId);
    let up = false;
    for (let i = 0; i < 25 && !up; i++) {
        await wait(1000);
        up = await b.ev(frame, "!!document.getElementById('ag-shell')");
    }
    r.check('оболочка в кадре', up);
    if (!up) return { page };
    await pressShell(b, frame, '.big');
    let v = null;
    for (let i = 0; i < 45; i++) {
        await wait(2000);
        v = await cvhVideo(b, frame);
        if (v && !v.paused && v.t > 2 && v.d > 120) break;
        if (i === 12 || i === 25) await pressShell(b, frame, '.big');
    }
    r.check('серия запущена', !!v && !v.paused && v.t > 0, v);
    return { page, frame, started: !!v && !v.paused };
}

// ---------- Сценарии ----------

/** Без VPN: разрешения, защита входа, окно расширения, сайт и оболочка */
async function smoke(opts) {
    const r = reporter();
    const { b, extId, worker } = await startBrowser(opts);
    try {
        const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
        r.check('разрешения как в манифесте', JSON.stringify(await b.ev(worker, 'chrome.runtime.getManifest().permissions')) === JSON.stringify(manifest.permissions), manifest.permissions);
        r.check('chrome.windows работает', (await b.ev(worker, 'chrome.windows.getLastFocused().then(w => typeof w.id)')) === 'number');
        const code = await b.openPage('https://shikimori.io/oauth/authorize/AAAAAAAAAAAAAAAAAAAAAAAAAAAA');
        await wait(5000);
        r.check('чужой код не принят', await b.ev(worker, 'readShikiSecrets().then(s => s.shiki_access_token === undefined)'));
        // Хранилище секретов в настоящем браузере — IndexedDB: в тестах её нет, поэтому запись и чтение проверяются здесь
        r.check('секреты входа пишутся в хранилище фона и не попадают в chrome.storage.local', await b.ev(worker, "saveShikiAuth({ shiki_client_secret: 'stand-probe' }).then(() => Promise.all([readShikiSecrets(), chrome.storage.local.get(['shiki_client_secret'])])).then(([vault, local]) => shikiVault().then(v => v.remove(['shiki_client_secret'])).then(() => readShikiSecrets()).then(after => vault.shiki_client_secret === 'stand-probe' && local.shiki_client_secret === undefined && after.shiki_client_secret === undefined))"));
        await b.closePage(code);

        const popup = await b.openPage(`chrome-extension://${extId}/popup/popup.html`);
        await wait(2500);
        r.check('окно расширения показывает сайты', (await b.ev(popup.session, "document.querySelectorAll('.site-tile').length")) > 0);
        // Музыка: номер песни из базы через фон, ID ролика с сервера Anime+ из настоящей страницы расширения (CORS и Origin)
        const songs = await b.ev(popup.session, "chrome.runtime.sendMessage({ action: 'audio_song_list', id: 5114 })");
        const op = await b.ev(popup.session, "AgMusic.pickSong(" + JSON.stringify(songs || []) + ", 'OP', 20)");
        r.check('окно получает песни тайтла из базы', !!op && op.slug === 'OP2', op && op.slug);
        const video = await b.ev(popup.session, "AgMusic.videoId(AgMusic.songQuery('Fullmetal Alchemist: Brotherhood', 'OP', 20, " + JSON.stringify(op) + "), { storage: null })");
        r.check('сервер находит ролик опенинга', /^[\w-]{11}$/.test(String(video)), video);
        const clientId = fs.readFileSync(path.join(ROOT, 'credentials.js'), 'utf8').match(/client_id: "([^"]+)"/)[1];
        r.check('кнопка входа разрешена окну расширения', (await b.ev(popup.session, `chrome.runtime.sendMessage({ action: 'shiki_auth_begin', clientId: ${JSON.stringify(clientId)} })`)).success === true);
        await wait(4000);
        r.check('вкладка входа открылась', (await b.targets('page')).some(t => /shikimori\.io/.test(t.url)));

        // «Рандом»: настоящее нажатие в окне расширения открывает свою вкладку, в ней карточка и кнопки сайтов, где тайтл нашёлся
        await b.ev(popup.session, "document.querySelector('[data-page=\"1\"]').click()");
        const randomBtn = await b.ev(popup.session, "(() => { const r = document.getElementById('btnRandom').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
        if (opts.out) {
            fs.mkdirSync(opts.out, { recursive: true });
            const { data } = await b.send('Page.captureScreenshot', { format: 'png' }, popup.session);
            fs.writeFileSync(path.join(opts.out, 'popup.png'), Buffer.from(data, 'base64'));
        }
        await b.clickAt(popup.session, randomBtn);
        let randomTarget = null;
        for (let i = 0; i < 10 && !randomTarget; i++) {
            await wait(500);
            randomTarget = (await b.targets('page')).find(t => t.url.endsWith('/random/random.html'));
        }
        r.check('«Рандом» открыл вкладку', !!randomTarget);
        if (randomTarget) {
            const randomPage = { targetId: randomTarget.targetId, session: await b.attach(randomTarget.targetId) };
            const cardState = "(() => { const c = document.querySelector('.rnd__card:not(.is-loading)'); const note = c && c.querySelector('.rnd__note'); return c ? { title: (c.querySelector('.rnd__title') || {}).textContent || '', sites: [...c.querySelectorAll('.rnd__site')].map(x => x.dataset.site), searching: !!note && !note.hidden && /Ищем/.test(note.textContent), poster: (c.querySelector('.rnd__poster') || {}).naturalWidth || 0 } : { empty: (document.querySelector('.rnd__empty') || {}).textContent || null }; })()";
            const waitCard = async (prev) => {
                let card = null;
                for (let i = 0; i < 45; i++) {
                    await wait(1000);
                    card = await b.ev(randomPage.session, cardState);
                    if (card && card.title && card.title !== prev && !card.searching) break;
                }
                return card;
            };
            const card = await waitCard();
            r.check('«Рандом»: карточка с названием и постером', !!card && !!card.title && card.poster > 0, card);
            r.check('«Рандом»: поиск на сайтах завершился', !!card && card.title && !card.searching, card && card.sites);
            // Превью грузятся лениво: прокручиваем к кадрам, как зритель
            await b.ev(randomPage.session, "(document.querySelector('.rnd__screens') || document.body).scrollIntoView()");
            await wait(3000);
            const shots = await b.ev(randomPage.session, "[...document.querySelectorAll('.rnd__shot img')].map(i => i.complete && i.naturalWidth > 0)");
            r.check('«Рандом»: кадры тайтла загрузились', shots.length > 0 && shots.every(Boolean), shots);
            // Кадры на весь экран: настоящие нажатия на превью и на стрелку, затем стрелка клавиатуры
            const centerOf = (sel) => b.ev(randomPage.session, `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
            const viewerState = "(() => { const v = document.querySelector('.rnd__viewer'); const img = v.querySelector('img'); return { open: !v.hidden, count: v.querySelector('.rnd__viewer-count').textContent, src: img.currentSrc || img.src, loaded: img.complete && img.naturalWidth > 0, full: !img.classList.contains('is-preview') }; })()";
            const firstShot = await centerOf('.rnd__shot');
            if (firstShot) {
                await b.clickAt(randomPage.session, firstShot);
                await wait(1500);
                const opened = await b.ev(randomPage.session, viewerState);
                const nextArrow = await centerOf('.rnd__viewer-nav.is-next');
                if (nextArrow) await b.clickAt(randomPage.session, nextArrow);
                await wait(2500);
                const flipped = await b.ev(randomPage.session, viewerState);
                await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 }, randomPage.session);
                await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 }, randomPage.session);
                await wait(2500);
                const byKey = await b.ev(randomPage.session, viewerState);
                if (opts.out) {
                    const { data } = await b.send('Page.captureScreenshot', { format: 'png' }, randomPage.session);
                    fs.writeFileSync(path.join(opts.out, 'random-viewer.png'), Buffer.from(data, 'base64'));
                }
                r.check('«Рандом»: кадр открылся на весь экран', opened.open && opened.loaded, opened);
                r.check('«Рандом»: стрелка листает кадры', flipped.open && flipped.count !== opened.count && flipped.src !== opened.src && flipped.loaded, flipped);
                r.check('«Рандом»: клавиша листает кадры', byKey.open && byKey.count !== flipped.count && byKey.loaded, byKey);
                let full = byKey;
                for (let i = 0; i < 20 && !full.full; i++) { await wait(1000); full = await b.ev(randomPage.session, viewerState); }
                r.check('«Рандом»: полный кадр подставляется после загрузки', full.full && full.loaded && /\/original\//.test(full.src), full);
                await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, randomPage.session);
                await wait(300);
            }
            if (opts.out) {
                fs.mkdirSync(opts.out, { recursive: true });
                const { data } = await b.send('Page.captureScreenshot', { format: 'png' }, randomPage.session);
                fs.writeFileSync(path.join(opts.out, 'random-page.png'), Buffer.from(data, 'base64'));
            }
            const next = await b.ev(randomPage.session, "(() => { const r = document.querySelector('.rnd__next').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
            await b.clickAt(randomPage.session, next);
            const second = await waitCard(card && card.title);
            r.check('«Рандом»: «Другое аниме» показывает другой тайтл', !!second && !!second.title && second.title !== (card && card.title), second && second.title);
            await b.closePage(randomPage);
        }
        await b.closePage(popup).catch(() => {});

        r.check('Shikimori отвечает через очередь', (await b.ev(worker, "fetchShikimoriApi('/api/animes/5114').then(a => a && a.id)")) === 5114);

        // База песен и журнал сбоев. Письмо не отправляется: форма проверяется только до кнопки
        r.check('база песен отвечает', !!(await b.ev(worker, 'getAudioFingerprints(5114)')));
        r.check('сайт базы песен читается из расширения', (await b.ev(worker, "fetch('https://anime-plus-db.ruscadred.workers.dev/v1/5114.json').then(x => x.ok && x.json()).then(j => !!j).catch(() => false)")) === true);
        const page = await b.openPage(`chrome-extension://${extId}/options/options.html`);
        await wait(1500);
        await b.ev(page.session, "chrome.runtime.sendMessage({ action: 'diag_note', where: 'stand_probe', detail: 'проверка https://example.test/secret?access_token=SECRET' })");
        await wait(500);
        const shown = await b.ev(page.session, "chrome.runtime.sendMessage({ action: 'diag_summary' }).then(x => x.text)");
        r.check('сбой попал в журнал без адреса и токена', shown.includes('stand_probe') && shown.includes('example.test') && !shown.includes('SECRET') && !shown.includes('/secret'), shown);
        await b.ev(page.session, "document.querySelector('.feedback-diag-text').open = true");
        await wait(500);
        const preview = await b.ev(page.session, "document.getElementById('feedbackDiagText').textContent");
        r.check('форма показывает, что будет отправлено', preview.includes('stand_probe') && /Chrome \d+/.test(preview), preview.split('\n')[0]);
        r.check('отметка стоит по умолчанию', await b.ev(page.session, "document.getElementById('feedbackDiag').checked"));
        await b.closePage(page);

        const site = await b.openPage('https://animego.me/');
        await wait(7000);
        r.check('на сайте есть значок Anime+', await b.ev(site.session, "!!document.querySelector('ag-fox-dock')"));
        await b.closePage(site);

        const title = await openTitle(b, 'https://jut-su.net/47-ataka-titanov-p7.html');
        // Сайт держит часть плееров скрытыми вкладками: в скрытом кадре оболочка не запускается, проверяем видимый
        let frame = null;
        let session = null;
        for (const t of (await b.targets('iframe')).filter(x => /kodik|thealloha|aksor|cdnvideohub|ceramet|aniboom/.test(x.url))) {
            const s = await b.attach(t.targetId);
            if (await b.ev(s, 'innerWidth > 0').catch(() => false)) { frame = t; session = s; break; }
        }
        if (frame) {
            let shell = false;
            for (let i = 0; i < 15 && !shell; i++) {
                await wait(1000);
                shell = await b.ev(session, "!!document.getElementById('ag-shell')");
            }
            r.check('оболочка плеера появилась', shell, new URL(frame.url).hostname);
        } else {
            r.check('кадр плеера есть', false);
        }
        await b.closePage(title);
    } finally {
        await b.close();
    }
    return r.failed;
}

/** С VPN: плеер сайта уходит на Kodik, в оболочке его нет */
async function kodik(opts) {
    const r = reporter();
    const { b, worker } = await startBrowser(opts);
    try {
        r.info('страна', await country(b, worker));
        for (const site of opts.sites) {
            for (const [kind, url] of [['нет вкладки Kodik', CVH_TITLES[site]], ['есть вкладка Kodik', KODIK_TAB_TITLES[site]]]) {
                const name = `${site}, ${kind}`;
                const page = await openTitle(b, url);
                const shown = await b.ev(page.session, "(() => { const s = [...document.querySelectorAll('[data-player-slot]')].find(x => getComputedStyle(x).display !== 'none'); if (!s) return null; try { const f = s.querySelector('iframe'); const inner = f && f.contentDocument && f.contentDocument.querySelector('#root iframe'); return inner ? new URL(inner.src).hostname : null; } catch (e) { return null; } })()");
                r.check(`${name}: на экране Kodik`, /kodik/.test(shown || ''), shown);
                const target = (await b.targets('iframe')).find(t => /kodik/.test(t.url) && !/kodikres/.test(t.url));
                if (target) {
                    const frame = await b.attach(target.targetId);
                    await wait(1500);
                    const list = await b.ev(frame, `(() => { const h = document.getElementById('ag-shell'); if (!h) return null; const s = h.shadowRoot; s.querySelector('[data-act="players"]').click(); const rows = [...s.querySelectorAll('.panel .row')].map(x => x.textContent.trim()); s.querySelector('[data-act="players"]').click(); return rows; })()`);
                    r.check(`${name}: плеера сайта нет в списке`, !!list && list.every(t => /^(cvh|kodik)$/i.test(t)), list);
                }
                await b.closePage(page);
            }
        }
    } finally {
        await b.close();
    }
    return r.failed;
}

/** С VPN: смена серии в CVH настоящими нажатиями. Выбранная зрителем серия ждёт его запуска */
async function episodes(opts) {
    const r = reporter();
    const { b, worker } = await startBrowser(opts);
    try {
        r.info('страна', await country(b, worker));
        for (const site of opts.sites) {
            const local = reporter(`${site}: `);
            const { page, frame, started } = await startCvh(b, CVH_TITLES[site], local);
            if (started) {
                await pressShell(b, frame, '[data-act="episodes"]');
                await wait(700);
                const list = await b.ev(frame, `(() => { const s = ${SHELL}; const eps = [...s.querySelectorAll('.panel .ep')]; return { count: eps.length, now: (s.querySelector('.panel .ep.now') || {}).textContent, labels: eps.map(e => e.textContent) }; })()`);
                local.check('список серий', list.count > 1, list.count);
                const target = list.labels[list.labels.indexOf(list.now) + 1] || list.labels[0];
                const at = await b.ev(frame, `(() => { const e = [...${SHELL}.querySelectorAll('.panel .ep')].find(x => x.textContent === ${JSON.stringify(target)}); const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
                await b.clickAt(frame, at);
                await wait(15000);
                const v = await cvhVideo(b, frame);
                const now = await b.ev(frame, `(${SHELL}.querySelector('.panel .ep.now') || {}).textContent || null`);
                local.check('серия сменилась', now === target, { target, now });
                local.check('новая серия на паузе', !!v && v.paused && v.t === 0, v);
            }
            r.failed.push(...local.failed);
            if (page) await b.closePage(page);
        }
    } finally {
        await b.close();
    }
    return r.failed;
}

/** С VPN: качество CVH готово при открытии настроек, не мигает и применяется */
async function quality(opts) {
    const r = reporter();
    const { b, worker } = await startBrowser(opts);
    try {
        r.info('страна', await country(b, worker));
        for (const site of opts.sites) {
            const local = reporter(`${site}: `);
            const { page, frame, started } = await startCvh(b, CVH_TITLES[site], local);
            if (started) {
                const rows = `[...${SHELL}.querySelectorAll('.panel .row')].map(x => ({ t: x.textContent.trim(), on: x.classList.contains('on') })).filter(x => /^(Авто|\\d+p)$/.test(x.t))`;
                const open = `${CVH}.querySelectorAll('[data-testid="settings-menu"], .sub-menu').length`;
                await wait(3000);
                // Строки считаются на каждом кадре: мигание не спрячется между опросами
                await b.ev(frame, `(() => { window.__rows = []; const tick = () => { if (${SHELL}.querySelector('.panel.on')) window.__rows.push(${rows}.length); requestAnimationFrame(tick); }; tick(); })()`);
                await pressShell(b, frame, '[data-act="settings"]');
                await wait(1000);
                const least = await b.ev(frame, 'Math.min(...window.__rows)');
                local.check('список есть в момент открытия', least > 1, least);
                local.check('родное меню закрыто', (await b.ev(frame, open)) === 0);
                await b.ev(frame, 'window.__rows.length = 0');
                const at = await b.ev(frame, `(() => { const x = [...${SHELL}.querySelectorAll('.panel .row')].find(e => e.textContent.trim() === '480p'); if (!x) return null; x.scrollIntoView({ block: 'center' }); const q = x.getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; })()`);
                if (!at) {
                    local.check('есть пункт 480p', false);
                } else {
                    await b.clickAt(frame, at);
                    await wait(3000);
                    local.check('список не мигнул после выбора', (await b.ev(frame, 'Math.min(...window.__rows)')) === least);
                    local.check('галочка на 480p', JSON.stringify(await b.ev(frame, `${rows}.filter(x => x.on).map(x => x.t)`)) === '["480p"]');
                    await b.ev(frame, `${CVH}.querySelector('[data-testid="settings-btn"]').click()`);
                    await wait(700);
                    const label = await b.ev(frame, `(${CVH}.querySelector('[data-testid="quality-settings"]') || { getAttribute() { return null; } }).getAttribute('aria-label')`);
                    local.check('плеер принял 480p', /480p/.test(label || ''), label);
                }
            }
            r.failed.push(...local.failed);
            if (page) await b.closePage(page);
        }
    } finally {
        await b.close();
    }
    return r.failed;
}

/** Сколько времени код страницы и кадра плеера занимает процессор при просмотре и на паузе. Сравните с --no-extension */
async function perf(opts) {
    const r = reporter();
    const b = launch({ proxy: opts.proxy });
    try {
        if (!opts.noExtension) {
            const extId = await b.loadExtension(prepareExtension());
            if (opts.adblock) await b.loadExtension(opts.adblock);
            await b.ev(await b.serviceWorker(extId), GUIDE_DONE);
        } else if (opts.adblock) {
            await b.loadExtension(opts.adblock);
        }
        const page = await openTitle(b, opts.url || 'https://jut-su.net/47-ataka-titanov-p7.html');
        // Плеер на экране: у скрытых вкладок свои кадры, и видео в них не идёт
        let target = null;
        let frame = null;
        for (const candidate of (await b.targets('iframe')).filter(t => /kodikplayer|kodik\.|thealloha|cdnvideohub|aksor|ceramet|aniboom/.test(t.url) && !/kodikres/.test(t.url))) {
            const session = await b.attach(candidate.targetId);
            if (await b.ev(session, 'innerWidth > 0')) {
                target = candidate;
                frame = session;
                break;
            }
        }
        if (!target) {
            r.check('кадр плеера на экране есть', false);
            return r.failed;
        }
        r.info('плеер', new URL(target.url).hostname);
        await b.send('Performance.enable', {}, frame);
        await b.send('Performance.enable', {}, page.session);
        const VIDEO = "(() => { const list = [...document.querySelectorAll('video')]; const h = document.querySelector('.shadow-root-container'); if (h && h.shadowRoot) list.push(...h.shadowRoot.querySelectorAll('video')); return list.sort((a, c) => (c.duration || 0) - (a.duration || 0))[0] || null; })()";
        // Запуск настоящим нажатием по центру: кнопка оболочки или родная кнопка плеера
        const size = await b.ev(frame, '[innerWidth, innerHeight]');
        for (let i = 0; i < 30; i++) {
            const v = await b.ev(frame, `(() => { const v = ${VIDEO}; return v ? { t: v.currentTime, d: v.duration || 0, paused: v.paused } : null; })()`);
            if (v && !v.paused && v.d > 120 && v.t > 2) break;
            if (i % 8 === 0) {
                const shell = await b.ev(frame, "!!document.getElementById('ag-shell')");
                const native = shell ? null : await b.ev(frame, "(() => { const e = document.querySelector('.play_button, .allplay__control--overlaid, .playButton'); if (!e) return null; const q = e.getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; })()");
                if (shell) await pressShell(b, frame, '.big');
                else await b.clickAt(frame, native || { x: size[0] / 2, y: size[1] / 2 });
            }
            await wait(2500);
        }
        const metrics = async (session) => Object.fromEntries((await b.send('Performance.getMetrics', {}, session)).metrics.map(m => [m.name, m.value]));
        const measure = async (name, ms) => {
            const [f0, p0] = [await metrics(frame), await metrics(page.session)];
            const started = Date.now();
            await wait(ms);
            const seconds = (Date.now() - started) / 1000;
            const [f1, p1] = [await metrics(frame), await metrics(page.session)];
            const share = (a, c, key) => +((100 * (c[key] - a[key])) / seconds).toFixed(2);
            r.info(name, { кадр: { скрипты: share(f0, f1, 'ScriptDuration'), задачи: share(f0, f1, 'TaskDuration'), стили: share(f0, f1, 'RecalcStyleDuration'), узлы: f1.Nodes, слушатели: f1.JSEventListeners, память_МБ: Math.round(f1.JSHeapUsedSize / 1048576) }, страница: { скрипты: share(p0, p1, 'ScriptDuration'), задачи: share(p0, p1, 'TaskDuration'), память_МБ: Math.round(p1.JSHeapUsedSize / 1048576) } });
        };
        const state = await b.ev(frame, `(() => { const v = ${VIDEO}; return v ? { t: Math.round(v.currentTime), d: Math.round(v.duration || 0), paused: v.paused, h: v.videoHeight } : null; })()`);
        r.check('видео идёт', !!state && !state.paused, state);
        await measure('просмотр, % времени за 30 с', 30000);
        await b.ev(frame, `(() => { const v = ${VIDEO}; if (v) v.pause(); })()`);
        await wait(1000);
        await measure('пауза, % времени за 20 с', 20000);
    } finally {
        await b.close();
    }
    return r.failed;
}

/**
 * Точность сравнения серий на настоящем звуке: подряд идут серии одного тайтла, эталон это метки Kodik.
 * Работает в копии расширения: анализ заранее не останавливается на готовых метках, иначе при метках Kodik его бы не было.
 * Отчёты в общую базу копия не отправит: сервер принимает их только от расширения из магазина.
 */
async function accuracy(opts) {
    const r = reporter();
    const dir = prepareExtension();
    const skipFile = path.join(dir, 'modules/audio/audio-skip.js');
    const code = fs.readFileSync(skipFile, 'utf8');
    const WANTED = 'wanted: (part) => !found[part] && !repeat[part] && !resolved(part, video),';
    const PATCHES = [
        [WANTED, 'wanted: (part) => !repeat[part],'],
        // Метки Kodik остаются эталоном, но выбор времени их не видит: замер того, что видит зритель там, где их нет
        ['        const nativeFor = (part, video) => {\n', '        const nativeFor = (part, video) => {\n            if (part) return null;\n'],
        // Варианты для замера: без метки сайта, без сравнения серий, без песни из базы (новый тайтл)
        ['        const timingsFor = (part, video) => {', '        const timingsFor = (part, video, off = {}) => {'],
        ['            const site = siteFor(part, video);', '            const site = off.site ? null : siteFor(part, video);'],
        ['                hit: found[part],', '                hit: off.song ? null : found[part],'],
        ['                repeat: repeat[part]\n', '                repeat: off.repeat ? null : repeat[part]\n'],
        ['                    timings\n                });', '                    timings,\n                    variants: Object.fromEntries(Object.entries(VARIANTS).map(([k, off]) => [k, { op: timingsFor(\'op\', video, off), ed: timingsFor(\'ed\', video, off) }]))\n                });'],
        ['    function create(options) {', 'const VARIANTS = { полный: {}, без_повтора: { repeat: true }, песня: { site: true, repeat: true }, новый: { site: true, song: true } };\n    function create(options) {']
    ];
    let patched = code.replace(/\r\n/g, '\n');
    for (const [from, to] of PATCHES) {
        if (!patched.includes(from)) throw new Error(`в audio-skip.js изменилось: ${from.trim().slice(0, 50)}`);
        patched = patched.replace(from, to);
    }
    fs.writeFileSync(skipFile, patched);
    const b = launch({ proxy: opts.proxy });
    const summary = [];
    try {
        const extId = await b.loadExtension(dir);
        const worker = await b.serviceWorker(extId);
        await b.ev(worker, "chrome.storage.local.set({ ag_guide: { tourDone: true, tour: 17, tipsDone: true, switchTipDone: true, clipTipDone: true, questHidden: true }, ag_settings: { audioDebug: true, autoSkip: false, autoPlay: false } })");
        const titles = opts.url ? opts.url.split(',') : ['https://jut-su.net/3552-monolog-farmacevta-h2.html'];
        for (const url of titles) {
            r.info('тайтл', url);
            const page = await openTitle(b, url);
            let target = null;
            let frame = null;
            for (const t of (await b.targets('iframe')).filter(x => /kodikplayer|kodik\./.test(x.url))) {
                const session = await b.attach(t.targetId);
                if (await b.ev(session, 'innerWidth > 0')) {
                    target = t;
                    frame = session;
                    break;
                }
            }
            if (!target) {
                r.check('кадр Kodik на экране', false);
                continue;
            }
            const STATE = "(() => { const v = [...document.querySelectorAll('video')].sort((a, c) => (c.duration || 0) - (a.duration || 0))[0]; if (!v) return null; let audio = null; try { audio = JSON.parse(v.dataset.agAudio || 'null'); } catch (e) {} return { t: v.currentTime, d: v.duration || 0, paused: v.paused, audio }; })()";
            const waitFor = async (test, tries, ms = 2000) => {
                for (let i = 0; i < tries; i++) {
                    const s = await b.ev(frame, STATE);
                    if (s && test(s)) return s;
                    await wait(ms);
                }
                return b.ev(frame, STATE);
            };
            for (let episode = 0; episode < (opts.count || 3); episode++) {
                await wake(b, frame);
                await pressShell(b, frame, '.big');
                let s = await waitFor(x => x.d > 120 && !x.paused && x.t > 1, 45);
                if (!s || s.paused || !(s.d > 120)) {
                    r.check(`серия ${episode + 1} запустилась`, false, s && { t: s.t, d: s.d });
                    break;
                }
                s = await waitFor(x => x.audio && (/^op: готово|^op: ждёт|^ed|^сбой|^поток не найден/.test((x.audio.ahead && x.audio.ahead.status) || '') || (x.audio.repeat && x.audio.repeat.op)), 75);
                const head = s && s.audio && s.audio.ahead ? s.audio.ahead.status : null;
                await b.ev(frame, "(() => { const v = [...document.querySelectorAll('video')].sort((a, c) => (c.duration || 0) - (a.duration || 0))[0]; v.currentTime = v.duration - 410; })()");
                s = await waitFor(x => x.audio && (/^ed: готово|^сбой|^лимит/.test((x.audio.ahead && x.audio.ahead.status) || '') || (x.audio.repeat && x.audio.repeat.ed)), 75);
                await wait(1500);
                const a = (s && s.audio) || {};
                const line = { серия: episode + 1, длина: Math.round(s ? s.d : 0), анализ: [head, a.ahead && a.ahead.status], мб: a.ahead ? Math.round(a.ahead.bytes / 1048576) : 0 };
                // Метки Kodik той же серии: фон сам читает их со страницы плеера, как для других плееров
                const pageUrl = await b.ev(frame, 'location.href');
                const label = await b.ev(frame, `(${SHELL}.querySelector('.sub') || {}).textContent || ''`);
                const number = (label.match(/Серия (\d+)/) || [])[1] || String(episode + 1);
                const marks = await b.ev(worker, `AgKodikMarks.find({ url: ${JSON.stringify(pageUrl)}, episode: ${JSON.stringify(number)}, voice: '', season: null }, (u) => fetch(u, { credentials: 'omit' }).then(r => (r.ok ? r.text() : ''))).then(x => AgKodikMarks.splitMarks(x, ${Math.round(s ? s.d : 0)})).catch(() => null)`).catch(() => null);
                line.метки = marks;
                for (const part of ['op', 'ed']) {
                    const mark = marks && marks[part] && marks[part].end > 0 ? marks[part] : null;
                    const truth = mark;
                    const found = a.repeat && a.repeat[part];
                    const judge = (t) => {
                        if (!t || !(t.end > 0)) return 'нет';
                        const out = { источник: t.source, время: [Math.round(t.start), Math.round(t.end)], кнопка: !!t.manual };
                        if (!truth) return `${t.source}${t.manual ? ' кнопка' : ''} ${out.время.join('-')}`;
                        out.ошибка = [+(t.start - truth.start).toFixed(1), +(t.end - truth.end).toFixed(1)];
                        // Эндинг у самого конца серии тянется до конца: так задумано, хвост после него не нужен
                        const toEnd = part === 'ed' && t.end >= line.длина - 1 && line.длина - truth.end <= 20;
                        const close = Math.abs(out.ошибка[0]) <= 3 && (Math.abs(out.ошибка[1]) <= 5 || toEnd);
                        return `${!close ? 'неверно' : t.manual ? 'кнопка' : 'сам'} ${t.source} ${out.ошибка.join('/')}`;
                    };
                    line[part] = {
                        эталон: truth ? [Math.round(truth.start), Math.round(truth.end)] : null,
                        найдено: found ? [Math.round(found.start), Math.round(found.end), found.manual ? 'кнопка' : 'авто'] : null,
                        ошибка: truth && found ? [+(found.start - truth.start).toFixed(1), +(found.end - truth.end).toFixed(1)] : null,
                        ...Object.fromEntries(Object.entries(a.variants || {}).map(([k, v]) => [k, judge(v[part])]))
                    };
                }
                summary.push(line);
                r.info('итог серии', line);
                if (episode + 1 >= (opts.count || 3)) break;
                // Следующая серия настоящим нажатием в панели
                if (!await b.ev(frame, `!!${SHELL}.querySelector('.panel.on')`)) await pressShell(b, frame, '[data-act="episodes"]');
                await wait(700);
                const next = await b.ev(frame, `(() => { const eps = [...${SHELL}.querySelectorAll('.panel .ep')]; const i = eps.findIndex(e => e.classList.contains('now')); const e = eps[i + 1]; if (!e) return null; const q = e.getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2, label: e.textContent }; })()`);
                if (!next) break;
                await b.clickAt(frame, next);
                await wait(5000);
                if (await b.ev(frame, `!!${SHELL}.querySelector('.panel.on')`)) await pressShell(b, frame, '[data-act="episodes"]');
                await wait(1000);
            }
            await b.closePage(page);
        }
        const compared = summary.filter(x => x.серия > 1).flatMap(x => [x.op, x.ed]).filter(p => p.эталон);
        const hits = compared.filter(p => p.найдено);
        r.info('сводка', { 'со второй серии с эталоном': compared.length, найдено: hits.length, 'ошибка начала': hits.map(p => p.ошибка[0]), 'ошибка конца': hits.map(p => p.ошибка[1]) });
        const tally = {};
        for (const p of summary.flatMap(x => [x.op, x.ed]).filter(p => p.эталон)) {
            for (const k of Object.keys(p).filter(k => k.includes('_'))) {
                const t = tally[k] || (tally[k] = { сам: 0, кнопка: 0, неверно: 0, нет: 0 });
                t[String(p[k]).split(' ')[0]]++;
            }
        }
        r.info('варианты', tally);
        r.check('в первой серии сравнивать не с чем', summary.length > 0 && summary.filter(x => x.серия === 1).every(x => !x.op.найдено && !x.ed.найдено));
    } finally {
        await b.close();
    }
    return r.failed;
}

/**
 * Опенинг позже первых 5 минут: анализ заранее ищет его впереди просмотра. Обычный просмотр с автопропуском, без звука.
 * Метки Kodik выбор не видит, иначе прыгала бы метка. По умолчанию 2 серия «Магической битвы», опенинг на 345 с
 */
async function follow(opts) {
    const r = reporter();
    const dir = prepareExtension();
    const skipFile = path.join(dir, 'modules/audio/audio-skip.js');
    const from = '        const nativeFor = (part, video) => {\n';
    const code = fs.readFileSync(skipFile, 'utf8').replace(/\r\n/g, '\n');
    if (!code.includes(from)) throw new Error('в audio-skip.js изменилось: nativeFor');
    let patched = code.replace(from, from + '            if (part) return null;\n');
    // --speed: песню может найти только прослушивание на этой скорости, анализ заранее выключен
    const ahead = '        const startAhead = async (video) => {\n';
    if (opts.speed) {
        if (!patched.includes(ahead)) throw new Error('в audio-skip.js изменилось: startAhead');
        patched = patched.replace(ahead, ahead + '            if (video) return;\n');
    }
    fs.writeFileSync(skipFile, patched);
    // STAND_DEBUG: журнал запросов анализа заранее в атрибуте страницы кадра.
    // STAND_STALL: первый запрос куска 4 зависает, а вторая минута (куски 11-20) не приходит совсем
    if (process.env.STAND_DEBUG || process.env.STAND_STALL) {
        const aheadFile = path.join(dir, 'modules/audio/lookahead.js');
        const fetchFrom = '    async function fetchWith(url, ms, type, range) {\n';
        const aheadCode = fs.readFileSync(aheadFile, 'utf8').replace(/\r\n/g, '\n');
        if (!aheadCode.includes(fetchFrom)) throw new Error('в lookahead.js изменилось: fetchWith');
        const logged = [
            '    async function fetchWith(url, ms, type, range) {',
            '        const t0 = performance.now();',
            "        const log = (res) => { const all = JSON.parse(document.documentElement.dataset.agFetch || '[]'); all.push({ u: String(url).split('?')[0].slice(-30), at: Math.round(t0), ms: Math.round(performance.now() - t0), res }); document.documentElement.dataset.agFetch = JSON.stringify(all); };",
            '        const seg = Number((/seg-(\\d+)-/.exec(String(url)) || [])[1]);',
            `        const stall = ${process.env.STAND_STALL ? 'true' : 'false'} && ((seg === 4 && !(globalThis.agStalled = globalThis.agStalled || new Set()).has(4) && globalThis.agStalled.add(4)) || (seg >= 11 && seg <= 20));`,
            "        const run = stall ? new Promise((_, no) => setTimeout(() => no(Object.assign(new Error('signal timed out'), { name: 'TimeoutError' })), ms)) : fetchWithReal(url, ms, type, range);",
            '        try { const out = await run; log(out.byteLength || out.length); return out; } catch (e) { log(String(e.message).slice(0, 30)); throw e; }',
            '    }',
            '    async function fetchWithReal(url, ms, type, range) {',
            ''
        ].join('\n');
        fs.writeFileSync(aheadFile, aheadCode.replace(fetchFrom, logged));
    }
    const b = launch({ proxy: opts.proxy });
    try {
        const extId = await b.loadExtension(dir);
        const worker = await b.serviceWorker(extId);
        const startSettings = { audioDebug: true, evenSound: !!process.env.STAND_EVEN, ...(opts.speed ? { playbackRate: opts.speed } : {}) };
        await b.ev(worker, `chrome.storage.local.set({ ag_guide: { tourDone: true, tour: 17, tipsDone: true, switchTipDone: true, clipTipDone: true, questHidden: true }, ag_settings: ${JSON.stringify(startSettings)} })`);
        const page = await openTitle(b, opts.url || 'https://jut-su.net/67-magicheskaja-bitva-r1.html');
        let frame = null;
        for (const t of (await b.targets('iframe')).filter(x => /kodikplayer|kodik./.test(x.url))) {
            const session = await b.attach(t.targetId);
            if (await b.ev(session, 'innerWidth > 0')) { frame = session; break; }
        }
        r.check('кадр Kodik на экране', !!frame);
        if (!frame) return r.failed;
        const STATE = "(() => { const v = [...document.querySelectorAll('video')].sort((a, c) => (c.duration || 0) - (a.duration || 0))[0]; if (!v) return null; let a = null; try { a = JSON.parse(v.dataset.agAudio || 'null'); } catch (e) {} return { t: v.currentTime, d: v.duration || 0, paused: v.paused, rate: v.playbackRate, a }; })()";
        const waitFor = async (test, tries, ms = 2000) => {
            for (let i = 0; i < tries; i++) {
                const st = await b.ev(frame, STATE);
                if (st && test(st)) return st;
                await wait(ms);
            }
            return b.ev(frame, STATE);
        };
        // Нужная серия настоящими нажатиями в панели
        for (let i = 1; i < (opts.count || 2); i++) {
            await pressShell(b, frame, '[data-act="episodes"]');
            await wait(700);
            const next = await b.ev(frame, `(() => { const eps = [...${SHELL}.querySelectorAll('.panel .ep')]; const k = eps.findIndex(e => e.classList.contains('now')); const e = eps[k + 1]; if (!e) return null; const q = e.getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; })()`);
            if (next) await b.clickAt(frame, next);
            await wait(5000);
            if (await b.ev(frame, `!!${SHELL}.querySelector('.panel.on')`)) await pressShell(b, frame, '[data-act="episodes"]');
            await wait(1000);
        }
        await pressShell(b, frame, '.big');
        let st = await waitFor(x => x.d > 120 && !x.paused && x.t > 1, 45);
        const started = !!st && !st.paused && st.d > 120;
        r.check('серия запустилась', started, st && { t: st.t, d: st.d });
        if (!started) return r.failed;
        if (process.env.STAND_DEBUG) r.info('Kodik о пропуске', await b.ev(frame, "(() => ({ ls: Object.keys(localStorage).map(k => k + '=' + String(localStorage.getItem(k)).slice(0, 80)), scripts: [...document.scripts].map(s => (s.textContent.match(/.{0,120}(skip|Skip).{0,160}/g) || []).join(' | ')).filter(Boolean).map(x => x.slice(0, 600)) }))()"));
        // Зритель начинает с 4-й минуты: первые 5 минут проверены сразу, дальше поиск идёт впереди просмотра
        await b.ev(frame, "(() => { const v = [...document.querySelectorAll('video')].sort((a, c) => (c.duration || 0) - (a.duration || 0))[0]; v.currentTime = 240; })()");
        const log = [];
        let prev = null;
        let jump = null;
        let kodikJump = null;
        for (let i = 0; i < 400 && !jump; i++) {
            st = await b.ev(frame, STATE);
            if (!st) { await wait(500); continue; }
            const a = st.a || {};
            const line = { t: +st.t.toFixed(1), скорость: st.rate, анализ: a.ahead && a.ahead.status, найдено: a.found && a.found.op, когда: a.foundAt && a.foundAt.op, источник: a.timings && a.timings.op && a.timings.op.source };
            if (!prev || line.анализ !== prev.анализ || line.найдено !== prev.найдено) log.push(line);
            if (process.env.STAND_DEBUG && i % 20 === 0) r.info(`состояние ${line.t}`, { songs: a.songs, listening: a.listening, passive: a.passive, feed: a.feed, blocked: a.blocked, analysisOff: a.analysisOff, timings: a.timings });
            if (prev && st.t - prev.t > 20) jump = { из: prev.t, в: line.t, источник: prev.источник, найдено: prev.найдено, когда: prev.когда };
            // Kodik сам перескакивает песню по своей метке, даже когда мы её не берём: возвращаемся в начало песни один раз
            if (jump && opts.speed && !jump.найдено && !kodikJump) {
                kodikJump = jump;
                jump = null;
                await b.ev(frame, `(() => { const v = [...document.querySelectorAll('video')].sort((a, c) => (c.duration || 0) - (a.duration || 0))[0]; v.currentTime = ${kodikJump.из + 0.5}; })()`);
                await wait(1000);
                prev = null;
                continue;
            }
            prev = line;
            if (st.t > 600) break;
            await wait(500);
        }
        r.info('ход анализа', log);
        if (process.env.STAND_DEBUG) r.info('запросы анализа', await b.ev(frame, "JSON.parse(document.documentElement.dataset.agFetch || '[]')"));
        r.info('прыжок', jump);
        if (opts.speed) {
            r.info('прыжок самого Kodik по его метке', kodikJump);
            r.check(`видео шло на скорости ${opts.speed}x`, !!prev && prev.скорость === opts.speed, prev && prev.скорость);
            r.check('песню узнало прослушивание на этой скорости', !!jump && jump.найдено > 0 && jump.когда >= jump.найдено && /^audio/.test(jump.источник || ''), jump);
            r.check('прыжок вскоре после начала песни', !!jump && jump.из - jump.найдено < 30, jump && { слушали: +(jump.из - jump.найдено).toFixed(1) });
        } else {
            r.check('песню нашёл анализ заранее до её начала', !!jump && jump.найдено > 0 && jump.когда < jump.найдено, jump);
            r.check('прыжок по узнанной песне в первые 2 с', !!jump && /^audio/.test(jump.источник || '') && jump.из - jump.найдено < 2, jump);
        }
        await b.closePage(page);
    } finally {
        await b.close();
    }
    return r.failed;
}

// ---------- Значок Anime+ и вкладка Топа ----------
const DOCK = "document.querySelector('ag-fox-dock')";
const HOMES = {
    animego: 'https://animego.me/',
    jutsu: 'https://jut-su.net/',
    yummy_ru: 'https://ru.yummyani.me/',
    yummy_old: 'https://old.yummyani.me/',
    yummyanime_tv: 'https://yummyanime.tv/',
    animego_online: 'https://animego.online/',
    yammy_club: 'https://yammyanime.club/',
    animevost: 'https://v14.vost.pw/'
};
const DOCK_TITLE = 'https://jut-su.net/3325-provozhajuschaja-v-poslednij-put-friren-p1.html';

const dockRect = (b, session, selector) => b.ev(session, `(() => { const d = ${DOCK}; const el = d && d.shadowRoot.querySelector(${JSON.stringify(selector)}); if (!el || el.hidden) return null; const r = el.getBoundingClientRect(); return r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`);
const dockItem = (b, session, re) => b.ev(session, `(() => { const d = ${DOCK}; const el = d && [...d.shadowRoot.querySelectorAll('.item')].find(i => !i.hidden && ${re}.test(i.textContent)); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: el.textContent.trim() }; })()`);
const pressDock = async (b, session) => {
    const at = await dockRect(b, session, '.fab');
    if (at) await b.clickAt(session, at);
    await wait(600);
    return !!at;
};
const hrefOf = (b, session) => b.ev(session, 'location.href');

/** Без VPN: значок на всех сайтах, вёрстка сайта не тронута, Топ и случайный тайтл настоящими нажатиями */
async function dock(opts) {
    const r = reporter();
    const { b, extId } = await startBrowser(opts);
    try {
        for (const [id, url] of Object.entries(HOMES)) {
            const page = await b.openPage(url);
            await wait(9000);
            const state = await b.ev(page.session, `(() => { const d = ${DOCK}; if (!d) return { dock: false, title: document.title }; const r = d.shadowRoot.querySelector('.fab').getBoundingClientRect(); return { dock: true, visible: r.width > 0 && r.top >= 0 && r.bottom <= innerHeight, injected: document.querySelectorAll('.ag-top-nav-link, .ag-top-nav-wrapper, .ag-tw').length }; })()`);
            r.check(`${id}: значок на месте, в вёрстке сайта ничего нашего`, state.dock && state.visible && state.injected === 0, state);
            await b.closePage(page);
        }

        const page = await b.openPage(DOCK_TITLE);
        await wait(12000);
        r.check('нажатие открывает меню', await pressDock(b, page.session) && !!(await dockRect(b, page.session, '.menu')));
        let rating = null;
        for (let i = 0; i < 10 && !(rating && /Shikimori \d/.test(rating.text)); i++) {
            await wait(1000);
            rating = await dockItem(b, page.session, '/Shikimori/');
        }
        r.check('оценка Shikimori в меню', !!rating && /Shikimori \d/.test(rating.text), rating && rating.text);

        const top = await dockItem(b, page.session, '/Топ Shikimori/');
        if (top) await b.clickAt(page.session, top);
        await wait(6000);
        r.check('Топ открылся поверх сайта, страница та же', (await hrefOf(b, page.session)) === DOCK_TITLE && !!(await b.ev(page.session, `!!${DOCK}.shadowRoot.querySelector('.top-frame')`)));
        const frameTarget = (await b.targets('iframe')).find(t => t.url.includes('/top/frame.html'));
        const topFrame = frameTarget ? await b.attach(frameTarget.targetId) : null;
        r.check('Топ помнит сайт', !!frameTarget && frameTarget.url.includes('site=jutsu') && frameTarget.url.includes('embed=1'), frameTarget && frameTarget.url);
        const cards = topFrame ? await b.ev(topFrame, "document.querySelectorAll('.top__card').length") : 0;
        r.check('рейтинг загрузился', cards >= 50, cards);
        // Кадр на весь экран: координаты в нём совпадают с координатами страницы
        if (topFrame) {
            await b.ev(topFrame, "document.querySelector('.top__close').click()");
            await wait(800);
            r.check('крестик закрывает Топ', !(await b.ev(page.session, `!!${DOCK}.shadowRoot.querySelector('.top-frame')`)));
            await pressDock(b, page.session);
            await b.clickAt(page.session, await dockItem(b, page.session, '/Топ Shikimori/'));
            await wait(6000);
        }
        const again = (await b.targets('iframe')).find(t => t.url.includes('/top/frame.html'));
        const againSession = again ? await b.attach(again.targetId) : null;
        const card = againSession ? await b.ev(againSession, "(() => { const r = document.querySelectorAll('.top__card')[1].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 3 }; })()") : null;
        if (card) await b.clickAt(page.session, card);
        let opened = DOCK_TITLE;
        for (let i = 0; i < 20 && opened === DOCK_TITLE; i++) {
            await wait(1000);
            opened = await hrefOf(b, page.session).catch(() => DOCK_TITLE);
        }
        r.check('тайтл из Топа открылся на Jut-Su', /^https:\/\/jut-su\.net\/.+\.html/.test(opened) && opened !== DOCK_TITLE, opened);

        await wait(6000);
        await pressDock(b, page.session);
        const random = await dockItem(b, page.session, '/Случайное аниме/');
        const before = await hrefOf(b, page.session);
        if (random) await b.clickAt(page.session, random);
        let after = before;
        for (let i = 0; i < 25 && after === before; i++) {
            await wait(1000);
            after = await hrefOf(b, page.session).catch(() => before);
        }
        r.check('«Случайное аниме» открыло другой тайтл на Jut-Su', after !== before && /^https:\/\/jut-su\.net\//.test(after), after);

        // Перетаскивание в левый верхний угол настоящей мышью
        await wait(6000);
        const fab = await dockRect(b, page.session, '.fab');
        if (fab) {
            await b.mouse(page.session, 'mouseMoved', fab.x, fab.y);
            await b.mouse(page.session, 'mousePressed', fab.x, fab.y, { button: 'left', clickCount: 1 });
            for (const k of [0.3, 0.6, 1]) await b.mouse(page.session, 'mouseMoved', fab.x - (fab.x - 60) * k, fab.y - (fab.y - 60) * k, { button: 'left', buttons: 1 });
            await b.mouse(page.session, 'mouseReleased', 60, 60, { button: 'left', clickCount: 1 });
            await wait(800);
        }
        const corner = await b.ev(page.session, `${DOCK}.dataset.corner`);
        r.check('значок перетаскивается в угол', corner === 'tl', corner);
        r.check('меню при перетаскивании не открылось', !(await dockRect(b, page.session, '.menu')));
        await b.closePage(page);

        // AnimeVost: «Случайное аниме» через API приложений сайта
        const vost = await b.openPage(HOMES.animevost);
        await wait(9000);
        await pressDock(b, vost.session);
        const vostRandom = await dockItem(b, vost.session, '/Случайное аниме/');
        if (vostRandom) await b.clickAt(vost.session, vostRandom);
        let vostUrl = HOMES.animevost;
        for (let i = 0; i < 40 && !/\/tip\//.test(vostUrl); i++) {
            await wait(1000);
            vostUrl = await hrefOf(b, vost.session).catch(() => vostUrl);
        }
        r.check('«Случайное аниме» работает на AnimeVost', /^https:\/\/v14\.vost\.pw\/tip\//.test(vostUrl), vostUrl);
        await b.closePage(vost);

        // Окно расширения: Топ в новой вкладке с выбором сайта, выбор запоминается
        const popup = await b.openPage(`chrome-extension://${extId}/popup/popup.html`);
        await wait(2500);
        await b.ev(popup.session, "document.querySelector('[data-page=\"1\"]').click()");
        const btn = await b.ev(popup.session, "(() => { const r = document.getElementById('btnTop').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
        await b.clickAt(popup.session, btn);
        await wait(4000);
        const tabTarget = (await b.targets('page')).find(t => t.url.includes('/top/top.html'));
        r.check('кнопка «Топ» в окне расширения открывает вкладку с выбором сайта', !!tabTarget && tabTarget.url.includes('pick=1'), tabTarget && tabTarget.url);
        if (tabTarget) {
            const tab = await b.attach(tabTarget.targetId);
            for (let i = 0; i < 15 && !(await b.ev(tab, "!!document.querySelector('.top__site')")); i++) await wait(1000);
            // Список сайтов раскрывается настоящим нажатием на кнопку выбора
            const opener = await b.ev(tab, "(() => { const r = document.querySelector('.top__picker-btn').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
            await b.clickAt(tab, opener);
            await wait(400);
            const choose = await b.ev(tab, "(() => { const el = document.querySelector('.top__site[aria-selected=\"false\"]'); const r = el.getBoundingClientRect(); return { id: el.dataset.site, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
            await b.clickAt(tab, choose);
            await wait(800);
            const saved = await b.ev(tab, "chrome.storage.local.get(['ag_top_site']).then(s => s.ag_top_site)");
            await b.send('Page.reload', {}, tab);
            await wait(1500);
            for (let i = 0; i < 15 && !(await b.ev(tab, "!!document.querySelector('.top__site')").catch(() => false)); i++) await wait(1000);
            const pressedAfter = await b.ev(tab, "document.querySelector('.top__site[aria-selected=\"true\"]').dataset.site");
            r.check('выбор сайта запоминается', saved === choose.id && pressedAfter === choose.id, { chosen: choose.id, saved, pressedAfter });
        }
    } finally {
        await b.close();
    }
    return r.failed;
}

/**
 * Темы оформления: тема выбирается нажатием на странице настроек, открытый плеер перекрашивается без перезагрузки.
 * Для каждой темы снимок с закрытой и открытой панелью, кнопки панели управления не уходят под панель
 */
async function skins(opts) {
    const r = reporter();
    const { b, extId } = await startBrowser(opts);
    const out = opts.out || fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'anime-plus-skins-'));
    fs.mkdirSync(out, { recursive: true });
    try {
        const settingsPage = await b.openPage(`chrome-extension://${extId}/options/options.html#player`);
        await wait(1500);
        const ids = await b.ev(settingsPage.session, "[...document.querySelectorAll('#skinList [data-skin]')].map(x => x.dataset.skin)");
        r.check('на странице настроек пять тем', ids.length === 5, ids);

        const title = await openTitle(b, opts.url || 'https://jut-su.net/47-ataka-titanov-p7.html');
        let frame = null;
        for (const candidate of (await b.targets('iframe')).filter(t => /kodikplayer|kodik\.|thealloha|cdnvideohub|aksor|ceramet|aniboom/.test(t.url) && !/kodikres/.test(t.url))) {
            const session = await b.attach(candidate.targetId);
            if (await b.ev(session, "innerWidth > 0 && !!document.getElementById('ag-shell')")) {
                frame = session;
                r.info('плеер', new URL(candidate.url).hostname);
                break;
            }
        }
        if (!frame) {
            r.check('оболочка плеера на экране', false);
            return r.failed;
        }
        // Запуск серии: реклама может идти до полутора минут, оболочка в это время скрыта
        for (let i = 0; i < 40; i++) {
            const mode = await b.ev(frame, `(() => { const v = document.querySelector('video.fp-engine') || document.querySelector('video'); return { playing: !!v && !v.paused && v.currentTime > 2, shown: getComputedStyle(document.getElementById('ag-shell')).display !== 'none' }; })()`);
            if (mode.playing && mode.shown) break;
            if (i % 8 === 0) await pressShell(b, frame, '.big');
            await wait(2500);
        }

        // Песня, которую видит расширение: её отметка на шкале оболочки. Тайминги приходят не сразу
        // и потом уточняются (распознавание по звуку), поэтому границы читаются заново перед каждой перемоткой
        const songNow = () => b.ev(frame, `(() => { const z = ${SHELL}.querySelector('.zones .zone'); const v = document.querySelector('video.fp-engine') || document.querySelector('video'); if (!z || !v || !v.duration) return null; return { start: Math.round(parseFloat(z.style.left) / 100 * v.duration), end: Math.round((parseFloat(z.style.left) + parseFloat(z.style.width)) / 100 * v.duration) }; })()`);
        let song = null;
        for (let i = 0; i < 20 && !song; i++) {
            song = await songNow();
            if (!song) await wait(1000);
        }
        r.info('песня на шкале оболочки', song);
        const seekInto = (sec) => b.ev(frame, `(() => { const v = document.querySelector('video.fp-engine') || document.querySelector('video'); v.currentTime = ${sec}; if (v.paused) v.play(); })()`);
        const shot = async (name) => {
            const { data } = await b.send('Page.captureScreenshot', { format: 'jpeg', quality: 75 }, title.session);
            fs.writeFileSync(path.join(out, `${name}.jpg`), Buffer.from(data, 'base64'));
        };
        const BAR_VS_PANEL = `(() => { const s = ${SHELL}; const p = s.querySelector('.panel').getBoundingClientRect(); return [...s.querySelectorAll('.bar > button, .bar .vol')].filter(e => e.getBoundingClientRect().width > 0 && getComputedStyle(e).display !== 'none').filter(e => e.getBoundingClientRect().right > p.left + 1).map(e => e.dataset.act || e.className); })()`;
        for (const id of ids) {
            await b.send('Target.activateTarget', { targetId: settingsPage.targetId });
            const at = await b.ev(settingsPage.session, `(() => { const e = document.querySelector('#skinList [data-skin="${id}"]'); e.scrollIntoView({ block: 'center' }); const q = e.getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; })()`);
            await b.clickAt(settingsPage.session, at);
            await wait(600);
            const saved = await b.ev(settingsPage.session, "chrome.storage.local.get(['ag_settings']).then(s => s.ag_settings && s.ag_settings.playerSkin)");
            const marked = await b.ev(settingsPage.session, "document.querySelector('#skinList [aria-checked=\"true\"]').dataset.skin");
            // Нынешний вид отмечен и без сохранённой настройки: повторное нажатие ничего не пишет
            r.check(`${id}: выбрана на странице настроек`, (saved === id || (!saved && id === ids[0])) && marked === id, { saved, marked });
            await b.send('Page.captureScreenshot', { format: 'jpeg', quality: 75 }, settingsPage.session)
                .then(({ data }) => fs.writeFileSync(path.join(out, `${id}-0-settings.jpg`), Buffer.from(data, 'base64')));
            await b.send('Target.activateTarget', { targetId: title.targetId });
            let applied = null;
            for (let i = 0; i < 10 && applied !== id; i++) {
                await wait(300);
                applied = await b.ev(frame, `${SHELL}.querySelector('.root').dataset.skin`);
            }
            r.check(`${id}: плеер перекрасился без перезагрузки`, applied === id, applied);
            // Перемотка в опенинг: «Пропустить» или «Вернуться» появляется внутри оболочки, на странице плеера кнопок нет
            if (song) {
                // Границы песни могут уточниться прямо во время ожидания: тогда перематываем ещё раз по новым
                let shown = null;
                for (let attempt = 0; attempt < 2 && !shown; attempt++) {
                    song = (await songNow()) || song;
                    await seekInto(song.start + 2);
                    for (let i = 0; i < 20 && !shown; i++) {
                        await wait(500);
                        shown = await b.ev(frame, `(() => { const s = ${SHELL}; const e = [s.getElementById('ag-smart-skip'), s.getElementById('ag-skip-undo')].find(x => x && x.style.display === 'block'); if (!e) return null; const q = e.getBoundingClientRect(); return q.width ? { text: e.textContent, bg: getComputedStyle(e).backgroundColor } : null; })()`);
                    }
                }
                const why = shown ? null : await b.ev(frame, `(() => { const s = ${SHELL}; const v = document.querySelector('video.fp-engine') || document.querySelector('video'); return { t: Math.round(v.currentTime), paused: v.paused, host: getComputedStyle(document.getElementById('ag-shell')).display, root: s.querySelector('.root').className, skip: s.getElementById('ag-smart-skip').style.display, undo: s.getElementById('ag-skip-undo').style.display, zones: [...s.querySelectorAll('.zones .zone')].map(z => [Math.round(parseFloat(z.style.left) / 100 * v.duration), Math.round((parseFloat(z.style.left) + parseFloat(z.style.width)) / 100 * v.duration)]) }; })()`);
                r.check(`${id}: кнопка пропуска в оболочке по теме`, !!shown, shown || why);
                r.check(`${id}: на странице плеера кнопок пропуска нет`, !(await b.ev(frame, "!!document.getElementById('ag-smart-skip') || !!document.getElementById('ag-skip-undo')")));
                await shot(`${id}-0-skip`);
            }
            await wake(b, frame);
            await shot(`${id}-1-panel-closed`);
            await pressShell(b, frame, '[data-act="settings"]');
            await wait(500);
            r.check(`${id}: кнопки не уходят под открытую панель`, (await b.ev(frame, BAR_VS_PANEL)).length === 0, await b.ev(frame, BAR_VS_PANEL));
            // Затемнение кадра не обрывается у панели: иначе в зазоре и скруглённых углах виден шов
            const scrims = await b.ev(frame, `(() => { const s = ${SHELL}; const w = s.querySelector('.root').getBoundingClientRect().right; return [...s.querySelectorAll('.scrim-top, .scrim-bottom')].filter(e => getComputedStyle(e).display !== 'none').map(e => Math.round(w - e.getBoundingClientRect().right)); })()`);
            r.check(`${id}: затемнение кадра до правого края под панелью`, scrims.every(gap => gap <= 0), scrims);
            await wake(b, frame);
            await shot(`${id}-2-panel-open`);
            await pressShell(b, frame, '[data-act="settings"]');
            await wait(400);
        }
        // Нажатие на «Пропустить» внутри оболочки перематывает за песню.
        // Автопропуск опенинга на время проверки выключен: иначе вместо кнопки сработает он сам
        if (song) {
            await b.ev(settingsPage.session, "chrome.storage.local.get(['ag_settings']).then(s => chrome.storage.local.set({ ag_settings: { ...s.ag_settings, autoSkipOp: false } }))");
            await b.send('Target.activateTarget', { targetId: title.targetId });
            await wait(800);
            let at = null;
            for (let attempt = 0; attempt < 2 && !at; attempt++) {
                song = (await songNow()) || song;
                await seekInto(song.start + 2);
                for (let i = 0; i < 20 && !at; i++) {
                    await wait(500);
                    at = await b.ev(frame, `(() => { const e = ${SHELL}.getElementById('ag-smart-skip'); if (e.style.display !== 'block') return null; const q = e.getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; })()`);
                }
            }
            const hit = at ? await b.ev(frame, `(() => { const e = ${SHELL}.elementFromPoint(${at.x}, ${at.y}); return e ? (e.id || e.className || e.tagName) : null; })()`) : null;
            if (at) await b.clickAt(frame, at);
            await wait(800);
            const t = await b.ev(frame, "Math.round((document.querySelector('video.fp-engine') || document.querySelector('video')).currentTime)");
            const state = await b.ev(frame, `(() => { const v = document.querySelector('video.fp-engine') || document.querySelector('video'); return { paused: v.paused, readyState: v.readyState, host: getComputedStyle(document.getElementById('ag-shell')).display, skip: ${SHELL}.getElementById('ag-smart-skip').style.display }; })()`);
            r.check('нажатие на «Пропустить» в оболочке перематывает за песню', !!at && t >= song.end - 2, { t, end: song.end, found: !!at, hit, ...state });
            await b.ev(settingsPage.session, "chrome.storage.local.get(['ag_settings']).then(s => { const { autoSkipOp, ...rest } = s.ag_settings; return chrome.storage.local.set({ ag_settings: rest }); })");
        }

        // Превью на странице настроек нажимается мышью и открывает те же панели, что в плеере
        await b.send('Target.activateTarget', { targetId: settingsPage.targetId });
        const PREVIEW = "document.querySelector('#skinPreview > div').shadowRoot";
        await b.ev(settingsPage.session, "document.getElementById('skinPreview').scrollIntoView({ block: 'center' })");
        await wait(300);
        for (const act of ['episodes', 'voices', 'players', 'settings']) {
            const at = await b.ev(settingsPage.session, `(() => { const q = ${PREVIEW}.querySelector('[data-act="${act}"]').getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; })()`);
            await b.clickAt(settingsPage.session, at);
            await wait(300);
            const shown = await b.ev(settingsPage.session, `(() => { const s = ${PREVIEW}; return s.querySelector('.panel.on h3') ? s.querySelector('.panel h3').firstChild.textContent : null; })()`);
            r.check(`превью: нажатие открывает панель ${act}`, !!shown, shown);
            await b.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 }, settingsPage.session)
                .then(({ data }) => fs.writeFileSync(path.join(out, `preview-${act}.jpg`), Buffer.from(data, 'base64')));
        }
        // Редактор: своя тема создаётся нажатиями, сохраняется отдельно, открытый плеер перекрашивается без перезагрузки.
        // Окно выбора цвета системное, поэтому цвет и ползунок стенд ставит скриптом с тем же событием input
        const press = async (sel) => {
            const at = await b.ev(settingsPage.session, `(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); const q = e.getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; })()`);
            await b.clickAt(settingsPage.session, at);
            await wait(400);
        };
        const setField = (sel, value) => b.ev(settingsPage.session, `(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        await press('#skinCreate');
        r.check('редактор открылся', await b.ev(settingsPage.session, "!document.getElementById('skinEditor').hidden"));
        await setField('#edName', 'Стенд');
        await setField('#edAccent', '#3b82f6');
        await setField('#edRadius', '0');
        const draftVar = await b.ev(settingsPage.session, "document.querySelector('#skinPreview > div').shadowRoot.querySelector('.root').style.getPropertyValue('--rail-done')");
        r.check('превью показывает правку до сохранения', draftVar === '#3b82f6', draftVar);
        await b.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 }, settingsPage.session).then(({ data }) => fs.writeFileSync(path.join(out, 'editor-open.jpg'), Buffer.from(data, 'base64')));
        await press('#edSave');
        const mine = await b.ev(settingsPage.session, "chrome.storage.local.get(['ag_settings']).then(s => ({ list: s.ag_settings.custom_skins, now: s.ag_settings.playerSkin }))");
        r.check('своя тема сохранена отдельно и выбрана', mine.list.length === 1 && mine.list[0].name === 'Стенд' && mine.now === mine.list[0].id, mine);
        await b.send('Target.activateTarget', { targetId: title.targetId });
        let painted = null;
        for (let i = 0; i < 10 && painted !== '#3b82f6'; i++) {
            await wait(300);
            painted = await b.ev(frame, `${SHELL}.querySelector('.root').style.getPropertyValue('--rail-done')`);
        }
        r.check('плеер перекрасился в свою тему без перезагрузки', painted === '#3b82f6', painted);
        await wake(b, frame);
        await shot('custom-1-player');
        await b.send('Target.activateTarget', { targetId: settingsPage.targetId });
        await press('#skinDelete');
        await press('#skinDelete');
        const left = await b.ev(settingsPage.session, "chrome.storage.local.get(['ag_settings']).then(s => ({ n: s.ag_settings.custom_skins.length, now: s.ag_settings.playerSkin }))");
        r.check('удаление в два нажатия возвращает нынешний вид', left.n === 0 && left.now === 'compact', left);
        r.info('снимки', out);
    } finally {
        await b.close();
    }
    return r.failed;
}

/** Синтетическая страница AnimeGO: тайтл из Shikimori в оформлении сайта, наведение, просмотр постера и кадров настоящими нажатиями */
async function synthetic(opts) {
    const r = reporter();
    const { b } = await startBrowser(opts);
    try {
        const page = await b.openPage('https://animego.me/anime/shiki-5114');
        let built = null;
        for (let i = 0; i < 20 && !(built && built.thumbs); i++) {
            await wait(1000);
            built = await b.ev(page.session, "(() => { const p = document.getElementById('ag-synthetic-page-container'); return p ? { h1: (p.querySelector('h1') || {}).textContent, thumbs: p.querySelectorAll('.ag-screenshot-thumb').length, info: !!p.querySelector('.entity-field') } : null; })()");
        }
        r.check('страница тайтла собрана из шаблона AnimeGO', !!built && /алхимик/i.test(built.h1 || '') && built.info, built);
        r.check('в сетке четыре кадра', !!built && built.thumbs === 4, built && built.thumbs);
        const inline = await b.ev(page.session, "[...document.querySelectorAll('#ag-synthetic-page-container *')].filter(el => [...el.attributes].some(a => /^on/i.test(a.name))).length");
        r.check('в разметке нет встроенных обработчиков', inline === 0, inline);

        const center = (selector) => b.ev(page.session, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const q = el.getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; })()`);
        const poster = await center('.entity__poster img');
        if (poster) {
            await b.mouse(page.session, 'mouseMoved', poster.x, poster.y);
            await wait(600);
        }
        const lifted = await b.ev(page.session, "getComputedStyle(document.querySelector('.entity__poster img')).transform");
        r.check('постер приподнимается при наведении', !!lifted && lifted !== 'none', lifted);
        if (poster) await b.clickAt(page.session, poster);
        await wait(800);
        r.check('постер открывается на весь экран', await b.ev(page.session, "(() => { const o = document.getElementById('ag-poster-lightbox'); return !!o && o.style.display === 'flex' && getComputedStyle(o).opacity === '1'; })()"));
        const close = await b.ev(page.session, "(() => { const q = document.querySelector('#ag-poster-lightbox .ag-poster-close').getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; })()");
        await b.clickAt(page.session, close);
        await wait(800);
        r.check('крестик закрывает постер', await b.ev(page.session, "document.getElementById('ag-poster-lightbox').style.display === 'none'"));

        const thumb = await center('.ag-screenshot-thumb:nth-child(2)');
        if (thumb) await b.clickAt(page.session, thumb);
        await wait(1500);
        const counter = () => b.ev(page.session, "(() => { const o = document.getElementById('ag-screenshot-lightbox'); return o && o.style.display === 'flex' ? document.getElementById('ag-lb-curr').textContent + '/' + document.getElementById('ag-lb-total').textContent : null; })()");
        const opened = await counter();
        r.check('кадр открывается в просмотрщике', !!opened && opened.startsWith('2/'), opened);
        const next = await b.ev(page.session, "(() => { const q = document.querySelector('.ag-lb-next').getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; })()");
        await b.clickAt(page.session, next);
        await wait(800);
        const moved = await counter();
        r.check('кнопка «дальше» листает кадры', !!moved && moved.startsWith('3/'), moved);
        await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, page.session);
        await wait(800);
        r.check('Esc закрывает просмотрщик', (await counter()) === null);

        let rows = 0;
        for (let i = 0; i < 15 && !rows; i++) {
            await wait(1000);
            rows = await b.ev(page.session, "document.querySelectorAll('#ag-watch-choice a.ag-wc__item').length");
        }
        r.check('выбор сайта для просмотра со ссылками', rows > 0, rows);
        r.check('связанные тайтлы из Shikimori', (await b.ev(page.session, "document.querySelectorAll('.ag-related-block a[href^=\"/anime/shiki-\"]').length")) > 0);
    } finally {
        await b.close();
    }
    return r.failed;
}

/**
 * Серия продолжается на другом сайте с той же секунды, а после последней серии плеер предлагает продолжение.
 * Вход в Shikimori на стенде не выполняется, поэтому оценка здесь не проверяется: её покрывают tests/title-finale.test.js
 */
async function resume(opts) {
    const r = reporter();
    const { b, worker } = await startBrowser(opts);
    const SEEK_TO = 400;
    const STATE = "(() => { const v = [...document.querySelectorAll('video')].sort((a, c) => (c.duration || 0) - (a.duration || 0))[0]; return v ? { t: Math.round(v.currentTime), d: Math.round(v.duration || 0), paused: v.paused, ended: v.ended } : null; })()";
    const SEEK = (to) => `(() => { const v = [...document.querySelectorAll('video')].sort((a, c) => (c.duration || 0) - (a.duration || 0))[0]; v.currentTime = ${to}; })()`;
    const shellText = (frame, selector) => b.ev(frame, `(() => { const h = document.getElementById('ag-shell'); const el = h && h.shadowRoot.querySelector(${JSON.stringify(selector)}); return el ? el.textContent : null; })()`);
    /** Видимый кадр плеера с оболочкой на открытой странице */
    const playerFrame = async () => {
        for (let i = 0; i < 20; i++) {
            for (const t of (await b.targets('iframe')).filter(x => /kodik|thealloha|aksor|cdnvideohub|ceramet|aniboom|vost/.test(x.url))) {
                const session = await b.attach(t.targetId);
                try {
                    if (await b.ev(session, "innerWidth > 0 && !!document.getElementById('ag-shell')")) return { session, host: new URL(t.url).hostname };
                } catch (e) { /* кадр уже заменён */ }
            }
            await wait(1500);
        }
        return null;
    };
    /** Запускает серию настоящим нажатием и ждёт, пока пройдёт реклама */
    const play = async (frame, test = (st) => !st.paused && st.t > 2 && st.d > 300) => {
        let st = null;
        for (let i = 0; i < 60; i++) {
            st = await b.ev(frame, STATE);
            if (process.env.STAND_DEBUG) r.info(`шаг ${i}`, st);
            if (st && test(st)) return st;
            if (i % 12 === 0 && (!st || st.paused)) await pressShell(b, frame, '.big');
            await wait(2000);
        }
        if (process.env.STAND_DEBUG) {
            r.info('серия не пошла', await b.ev(frame, `(() => { const h = document.getElementById('ag-shell'); return { body: document.body.className, root: h && h.shadowRoot.querySelector('.root').className, big: h && getComputedStyle(h.shadowRoot.querySelector('.big')).display, videos: [...document.querySelectorAll('video')].map(v => ({ c: v.className, t: Math.round(v.currentTime), d: Math.round(v.duration || 0), p: v.paused, rs: v.readyState, ns: v.networkState, err: v.error && v.error.code })), w: innerWidth, vis: document.visibilityState }; })()`).catch(e => String(e.message)));
            if (opts.out) {
                fs.mkdirSync(opts.out, { recursive: true });
                for (const t of await b.targets('page')) {
                    if (!/^https/.test(t.url)) continue;
                    const session = await b.attach(t.targetId);
                    const shot = await b.send('Page.captureScreenshot', { format: 'png' }, session);
                    fs.writeFileSync(path.join(opts.out, `stuck-${Date.now()}.png`), Buffer.from(shot.data, 'base64'));
                }
            }
        }
        return st;
    };
    try {
        // Сайт первый: смотрим серию и останавливаемся посреди неё
        const first = await openTitle(b, opts.url || 'https://jut-su.net/67-magicheskaja-bitva-r1.html');
        const one = await playerFrame();
        r.check('первый сайт: кадр плеера с оболочкой', !!one, one && one.host);
        if (!one) return r.failed;
        const started = await play(one.session);
        r.check('первый сайт: серия запущена', !!started && !started.paused, started);
        const episodeOne = await shellText(one.session, '.sub');
        await b.ev(one.session, SEEK(SEEK_TO));
        // Место сохраняется раз в 15 секунд, а после перемотки плеер может показать рекламу
        let saved = {};
        let key = null;
        let place = 0;
        // STAND_SAME: место остановки на том же сайте после повторного открытия (так работала и версия без общего места)
        if (process.env.STAND_SAME) {
            await wait(25000);
            const firstUrl = await b.ev(first.session, 'location.href');
            await b.closePage(first);
            await wait(1500);
            await openTitle(b, firstUrl);
            const again = await playerFrame();
            const st = again ? await play(again.session, (x) => !x.paused && x.d > 300 && x.t >= SEEK_TO) : null;
            r.check('тот же сайт: серия продолжилась и идёт', !!st && !st.paused && st.t >= SEEK_TO, st);
            return r.failed;
        }
        for (let i = 0; i < 30 && place < SEEK_TO; i++) {
            await wait(3000);
            saved = await b.ev(worker, "chrome.storage.local.get(['ag_shared_progress']).then(x => x.ag_shared_progress || {})");
            key = Object.keys(saved)[0] || null;
            place = key ? saved[key].position : 0;
            if (process.env.STAND_DEBUG) r.info(`запись ${i}`, { saved, video: await b.ev(one.session, STATE) });
        }
        r.check('место остановки ушло в общее хранилище', !!key && place >= SEEK_TO && place <= SEEK_TO + 60, saved);
        if (!key) return r.failed;
        const [id, episode] = key.split('#');
        await b.closePage(first);
        await wait(1500);

        // Сайт второй: тот же тайтл находит само расширение
        let second = null;
        for (const siteId of (opts.sitesGiven ? opts.sites : ['animego_online', 'yummyanime_tv', 'yammy_club', 'animego'])) {
            const url = await b.ev(worker, `resolveSiteUrl(${JSON.stringify(siteId)}, { shikimoriId: ${Number(id)} }).catch(() => null)`);
            r.info(`адрес на ${siteId}`, url);
            if (!url) continue;
            const page = await openTitle(b, url);
            const frame = await playerFrame();
            if (frame) { second = { page, frame, siteId }; break; }
            await b.closePage(page);
        }
        r.check('второй сайт: кадр плеера с оболочкой', !!second, second && { site: second.siteId, player: second.frame.host });
        if (!second) return r.failed;
        const two = second.frame.session;
        const resumed = await play(two, (st) => !st.paused && st.d > 300 && st.t >= place - 3);
        r.check('второй сайт: серия продолжилась с того же места и идёт', !!resumed && !resumed.paused && resumed.t >= place - 3 && resumed.t <= place + 90, { place, video: resumed });
        r.check('второй сайт: открыта та же серия', new RegExp(`Серия ${episode}(\\D|$)`).test(await shellText(two, '.sub') || ''), { first: episodeOne, second: await shellText(two, '.sub') });

        // Последняя серия: досматриваем до конца настоящего видео
        await pressShell(b, two, '[data-act="episodes"]');
        await wait(900);
        const last = await b.ev(two, `(() => { const eps = [...${SHELL}.querySelectorAll('.panel .ep')]; const e = eps[eps.length - 1]; if (!e) return null; e.scrollIntoView({ block: 'center' }); const q = e.getBoundingClientRect(); return { label: e.textContent, count: eps.length, x: q.left + q.width / 2, y: q.top + q.height / 2 }; })()`);
        if (!last) r.info('оболочка', await b.ev(two, `(() => { const h = document.getElementById('ag-shell'); if (!h) return 'нет оболочки'; const s = h.shadowRoot; return { url: location.href.slice(0, 80), root: s.querySelector('.root').className, shown: h.style.display, bar: [...s.querySelectorAll('.bar button')].map(x => x.dataset.act + ':' + getComputedStyle(x).display), panel: s.querySelector('.panel').className, panelText: s.querySelector('.panel').textContent.slice(0, 200), body: document.body.className, videos: [...document.querySelectorAll('video')].map(v => ({ c: v.className, t: Math.round(v.currentTime), d: Math.round(v.duration || 0), p: v.paused, rs: v.readyState })), ad: (() => { const c = document.querySelector('.creative-player'); return c ? { w: c.getBoundingClientRect().width, disp: getComputedStyle(c).display, vis: getComputedStyle(c).visibility, op: getComputedStyle(c).opacity } : null; })(), gate: !!document.querySelector('.preview-confirmation .pc-confirm') }; })()`).catch(e => String(e.message)));
        r.check('список серий открыт', !!last && last.count > 1, last && { count: last.count, last: last.label });
        if (!last) return r.failed;
        await b.clickAt(two, last);
        await wait(9000);
        // Сайт мог заменить кадр плеера при смене серии
        const end = (await playerFrame()) || second.frame;
        const lastPlaying = await play(end.session, (st) => !st.paused && st.d > 300 && st.t > 1 && st.t < st.d - 30);
        r.check('последняя серия запущена', !!lastPlaying && !lastPlaying.paused, { sub: await shellText(end.session, '.sub'), video: lastPlaying });
        r.info('ответ Shikimori о конце тайтла', await b.ev(worker, `getTitleFinale({ id: ${Number(id)}, episode: ${JSON.stringify(last.label)} })`));
        await b.ev(end.session, SEEK('v.duration - 5'));
        let card = null;
        for (let i = 0; i < 20 && !card; i++) {
            await wait(1500);
            if (process.env.STAND_DEBUG) r.info(`конец ${i}`, { video: await b.ev(end.session, STATE).catch(e => String(e.message)), videos: await b.ev(end.session, "document.querySelectorAll('video').length").catch(() => null), page: await b.ev(second.page.session, 'location.href').catch(() => null) });
            card = await b.ev(end.session, `(() => { const c = ${SHELL}.querySelector('.finale'); return c && !c.hidden ? { sequel: (c.querySelector('.sequel b') || {}).textContent, stars: !c.querySelector('.stars').hidden } : null; })()`);
        }
        r.check('после последней серии показана карточка с продолжением', !!card && !!card.sequel, card);
        if (!card) return r.failed;
        if (opts.out) {
            fs.mkdirSync(opts.out, { recursive: true });
            const shot = await b.send('Page.captureScreenshot', { format: 'png' }, second.page.session);
            fs.writeFileSync(path.join(opts.out, 'finale.png'), Buffer.from(shot.data, 'base64'));
        }
        r.check('без входа в аккаунт оценку не предлагаем', card.stars === false);
        const before = await b.ev(second.page.session, 'location.href');
        const go = await rectOf(b, end.session, '.finale .go');
        r.check('кнопка продолжения видна', !!go);
        if (go) await b.clickAt(end.session, go);
        let after = before;
        for (let i = 0; i < 20 && after === before; i++) {
            await wait(1500);
            after = await b.ev(second.page.session, 'location.href').catch(() => before);
        }
        r.check('продолжение открылось', after !== before, { before, after });
    } finally {
        await b.close();
    }
    return r.failed;
}

/** Клавиши плеера: звук, громкость, скорость, русская раскладка, нажатия на странице мимо плеера, скорость после смены серии */
async function keys(opts) {
    const r = reporter();
    const { b, worker } = await startBrowser(opts);
    const STATE = "(() => { const v = [...document.querySelectorAll('video')].sort((a, c) => (c.duration || 0) - (a.duration || 0))[0]; return v ? { t: Math.round(v.currentTime), d: Math.round(v.duration || 0), paused: v.paused, muted: v.muted, vol: Math.round(v.volume * 100), rate: v.playbackRate } : null; })()";
    const settings = () => b.ev(worker, "chrome.storage.local.get(['ag_settings']).then(x => x.ag_settings || {})");
    // Настоящее нажатие: браузер отдаёт его тому кадру, где фокус
    const VK = { KeyM: 77, KeyS: 83, KeyN: 78, KeyQ: 81, Period: 190, Comma: 188, ArrowUp: 38, ArrowDown: 40 };
    const press = async (session, key, code, shift = false) => {
        const base = { key, code, windowsVirtualKeyCode: VK[code], modifiers: shift ? 8 : 0 };
        const text = key.length === 1 ? { text: key } : {};
        await b.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, ...text }, session);
        await b.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, session);
        await wait(700);
    };
    const playerFrame = async () => {
        for (let i = 0; i < 20; i++) {
            for (const t of (await b.targets('iframe')).filter(x => /kodik|thealloha|aksor|cdnvideohub|ceramet|aniboom|vost/.test(x.url))) {
                const session = await b.attach(t.targetId);
                try {
                    if (await b.ev(session, "innerWidth > 0 && !!document.getElementById('ag-shell')")) return { session, host: new URL(t.url).hostname };
                } catch (e) { /* кадр уже заменён */ }
            }
            await wait(1500);
        }
        return null;
    };
    const play = async (frame) => {
        let st = null;
        for (let i = 0; i < 60; i++) {
            st = await b.ev(frame, STATE).catch(() => null);
            if (st && !st.paused && st.t > 2 && st.d > 300) return st;
            if (i % 12 === 0 && (!st || st.paused)) await pressShell(b, frame, '.big');
            await wait(2000);
        }
        return st;
    };
    try {
        const page = await openTitle(b, opts.url || DOCK_TITLE);
        const one = await playerFrame();
        r.check('кадр плеера с оболочкой', !!one, one && one.host);
        if (!one) return r.failed;
        const f = one.session;
        const started = await play(f);
        r.check('серия запущена нажатием в плеере', !!started && !started.paused, started);
        if (!started || started.paused) return r.failed;

        await press(page.session, 'm', 'KeyM');
        let st = await b.ev(f, STATE);
        r.check('M выключает звук', st.muted === true, st);
        r.check('выключенный звук запомнен как выбор зрителя', (await settings()).playerMuted === true);
        await press(page.session, 'm', 'KeyM');
        st = await b.ev(f, STATE);
        r.check('M возвращает звук', st.muted === false && st.vol > 0, st);

        await b.ev(f, "(() => { const v = [...document.querySelectorAll('video')].sort((a, c) => (c.duration || 0) - (a.duration || 0))[0]; v.volume = 0.5; })()");
        await press(page.session, 'ArrowUp', 'ArrowUp');
        st = await b.ev(f, STATE);
        r.check('стрелка вверх: громче на 5%', st.vol === 55, st);
        await press(page.session, 'ArrowDown', 'ArrowDown');
        await press(page.session, 'ArrowDown', 'ArrowDown');
        st = await b.ev(f, STATE);
        r.check('стрелка вниз: тише на 5%', st.vol === 45, st);

        await press(page.session, '>', 'Period', true);
        st = await b.ev(f, STATE);
        r.check('Shift+> ускоряет до 1.25x', st.rate === 1.25, st);
        r.check('скорость запомнена', (await settings()).playbackRate === 1.25);

        const before = (await b.ev(f, STATE)).t;
        await press(page.session, 'ы', 'KeyS');
        st = await b.ev(f, STATE);
        r.check('S в русской раскладке перематывает вперёд', st.t - before >= 60, { before, after: st.t });

        // Зритель нажал на страницу мимо плеера: фокус уходит из кадра
        await b.ev(page.session, "(() => { document.activeElement && document.activeElement.blur(); window.focus(); return document.activeElement && document.activeElement.tagName; })()");
        r.info('фокус на странице', await b.ev(page.session, "document.activeElement && document.activeElement.tagName"));
        const scrolled = await b.ev(page.session, 'scrollY');
        await press(page.session, 'ArrowDown', 'ArrowDown');
        st = await b.ev(f, STATE);
        r.check('стрелка на странице прокручивает её, громкость не трогает', st.vol === 45, { vol: st.vol, scrollBefore: scrolled, scrollAfter: await b.ev(page.session, 'scrollY') });
        await press(page.session, 'm', 'KeyM');
        st = await b.ev(f, STATE);
        r.check('M на странице выключает звук плеера', st.muted === true, st);
        await press(page.session, 'm', 'KeyM');
        await press(page.session, '<', 'Comma', true);
        st = await b.ev(f, STATE);
        r.check('Shift+< на странице замедляет до 1x', st.rate === 1, st);
        await press(page.session, '>', 'Period', true);
        await press(page.session, '>', 'Period', true);
        r.check('скорость 1.5x запомнена', (await settings()).playbackRate === 1.5);

        // Следующая серия: плеер начинает её с 1x, расширение ставит запомненную
        const sub = async (frame) => b.ev(frame, `(() => { const h = document.getElementById('ag-shell'); const el = h && h.shadowRoot.querySelector('.sub'); return el ? el.textContent : null; })()`).catch(() => null);
        const episodeBefore = await sub(f);
        await press(page.session, 'n', 'KeyN');
        await wait(9000);
        const next = (await playerFrame()) || one;
        const nextSt = await play(next.session);
        r.check('следующая серия открыта клавишей N на странице', (await sub(next.session)) !== episodeBefore, { before: episodeBefore, after: await sub(next.session) });
        r.check('следующая серия идёт с запомненной скоростью 1.5x', !!nextSt && nextSt.rate === 1.5, nextSt);
    } finally {
        await b.ev(worker, "chrome.storage.local.get(['ag_settings']).then(x => x.ag_settings)").then(x => r.info('настройки в конце', x && { playbackRate: x.playbackRate, playerMuted: x.playerMuted })).catch(() => {});
        await b.close();
    }
    return r.failed;
}

/**
 * Подбор аниме (pick/pick.js): значок в окне расширения, вопросы настоящими нажатиями, подборка с постерами,
 * «Не то» с причиной, поправка «Короче», «Смотреть» открывает карточку тайтла, прошлая подборка продолжается
 */
async function pick(opts) {
    const r = reporter();
    const { b, extId } = await startBrowser(opts);
    const shot = async (session, name) => {
        if (!opts.out) return;
        fs.mkdirSync(opts.out, { recursive: true });
        const { data } = await b.send('Page.captureScreenshot', { format: 'png' }, session);
        fs.writeFileSync(path.join(opts.out, name), Buffer.from(data, 'base64'));
    };
    const findTab = async (test) => {
        for (let i = 0; i < 20; i++) {
            const t = (await b.targets('page')).find(x => test(x.url));
            if (t) return { targetId: t.targetId, session: await b.attach(t.targetId) };
            await wait(500);
        }
        return null;
    };
    // Центр элемента: селектор и, по желанию, точный текст
    const center = (session, sel, text = null) => b.ev(session, `(() => {
        const list = [...document.querySelectorAll(${JSON.stringify(sel)})];
        const el = ${JSON.stringify(text)} === null ? list[0] : list.find(x => x.textContent.trim() === ${JSON.stringify(text)});
        if (!el) return null;
        el.scrollIntoView({ block: 'center' });
        const rect = el.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    const click = async (session, sel, text = null) => {
        const at = await center(session, sel, text);
        if (!at) return false;
        await wait(200);
        await b.clickAt(session, at);
        await wait(400);
        return true;
    };
    // Главный тайтл крупно и постеры: вместе — подборка по порядку
    const cardsState = "[...document.querySelectorAll('.pk__hero, .pk__card')].map(c => ({ id: Number(c.dataset.id), title: c.querySelector('h2, h3').textContent, role: c.querySelector('.pk__role').textContent, facts: c.querySelector('.pk__facts').textContent, score: (c.querySelector('.pk__score, .pk__score-inline') || {}).textContent || '', poster: c.querySelector('img').complete && c.querySelector('img').naturalWidth > 0 && !/icon128/.test(c.querySelector('img').src) }))";

    try {
        const popup = await b.openPage(`chrome-extension://${extId}/popup/popup.html`);
        await wait(2500);
        await b.ev(popup.session, "document.querySelector('[data-page=\"1\"]').click()");
        await click(popup.session, '#btnPick');
        const page = await findTab(url => url.endsWith('/pick/pick.html'));
        r.check('значок подбора открыл вкладку', !!page);
        if (!page) return r.failed;
        await wait(1500);
        r.check('начало: кнопка и подсказки', (await b.ev(page.session, "document.querySelectorAll('.pk__start .pk__chip').length")) === 4);

        await click(page.session, '.pk__btn', 'Начать подбор');
        const asked = [];
        // Зритель хочет фэнтези, лучше короткое; в «понравилось» отмечает первый постер, на остальное отвечает по очереди
        const pattern = ['Скорее да', 'Не важно', 'Нет', 'Да', 'Скорее нет', 'Не важно'];
        let liked = null;
        for (let i = 0; i < 16; i++) {
            const q = await b.ev(page.session, "(() => { const h = document.querySelector('.pk__bubble h2'); return h ? { text: h.textContent, options: [...document.querySelectorAll('.pk__options .pk__chip')].map(x => x.textContent), posters: [...document.querySelectorAll('.pk__liked-item')].map(x => Number(x.dataset.option)), buttons: [...document.querySelectorAll('.pk__answers .pk__btn')].map(x => x.textContent) } : null; })()");
            if (!q) break;
            asked.push(q.text);
            if (q.options.includes('Магия')) {
                await click(page.session, '.pk__options .pk__chip', 'Магия');
                await shot(page.session, 'pick-themes.png');
                await click(page.session, '.pk__next');
            } else if (q.options.length) {
                await click(page.session, '.pk__options .pk__chip', 'Короткий сериал, до 13 серий');
                await click(page.session, '.pk__next');
            } else if (q.posters.length) {
                liked = q.posters[0];
                await click(page.session, `.pk__liked-item[data-option="${liked}"]`);
                await shot(page.session, 'pick-liked.png');
                await click(page.session, '.pk__next');
            } else {
                await click(page.session, '.pk__answers .pk__btn', q.buttons.includes('Кое-что') ? 'Кое-что' : pattern[i % pattern.length]);
            }
        }
        console.log('  вопросы:', asked.join(' | '));
        r.check('первый вопрос — темы', asked[0] === 'Что-то из этого хочется?', asked[0]);
        // «Что из этого понравилось?» повторяется законно: каждый раз с другими постерами
        const plainAsked = asked.filter(x => x !== 'Что из этого вам понравилось?');
        r.check('вопросы не повторяются', new Set(plainAsked).size === plainAsked.length, asked);
        r.check('вопросы задавались, пока не нашлось', asked.length >= 3, asked.length);

        let cards = [];
        for (let i = 0; i < 20; i++) {
            await wait(500);
            cards = await b.ev(page.session, cardsState);
            if (cards.length && cards.every(c => c.poster)) break;
        }
        console.log('  подборка:', cards.map(c => `${c.role}: ${c.title} (${c.score} · ${c.facts})`).join(' | '));
        r.check('подборка из восьми разных тайтлов', cards.length === 8 && new Set(cards.map(c => c.id)).size === 8, cards.length);
        r.check('первое — крупно, лучшее попадание', cards[0] && cards[0].role === 'Лучше всего подходит' && await b.ev(page.session, "!!document.querySelector('.pk__hero')"), cards[0]);
        // Описание и сайты главного тайтла прямо на странице
        let heroState = null;
        for (let i = 0; i < 40; i++) {
            await wait(1000);
            heroState = await b.ev(page.session, "(() => { const hero = document.querySelector('.pk__hero'); return { desc: hero.querySelector('.pk__hero-desc').textContent, loading: hero.querySelector('.pk__hero-desc').classList.contains('is-loading'), note: hero.querySelector('.pk__site.is-pending') ? 'Ищем' : '', sites: [...hero.querySelectorAll('a.pk__site')].map(x => x.dataset.site) }; })()");
            if (!heroState.loading && !/Ищем/.test(heroState.note)) break;
        }
        r.check('главный тайтл: описание подгрузилось', !!heroState && !heroState.loading && heroState.desc.length > 20, heroState && heroState.desc.slice(0, 60));
        r.check('главный тайтл: поиск на сайтах завершился', !!heroState && !/Ищем/.test(heroState.note), heroState && heroState.sites);
        r.check('постеры загрузились', cards.length > 0 && cards.every(c => c.poster), cards.filter(c => !c.poster).map(c => c.title));
        r.check('нет тайтлов с оценкой ниже 7', cards.every(c => !/★ ([0-6]\.)/.test(c.score)), cards.map(c => c.score));
        r.check('отмеченное «понравилось» не предлагается', !liked || !cards.some(c => c.id === liked), liked);
        await b.ev(page.session, 'window.scrollTo(0, 0)');
        await shot(page.session, 'pick-results.png');
        // Наведение на постер показывает кнопки поверх него
        const coverAt = await center(page.session, '.pk__cover');
        if (coverAt) {
            await b.mouse(page.session, 'mouseMoved', coverAt.x, coverAt.y);
            await wait(500);
            const overlay = await b.ev(page.session, "Number(getComputedStyle(document.querySelector('.pk__overlay')).opacity)");
            r.check('наведение показывает кнопки на постере', overlay > 0.9, overlay);
            await shot(page.session, 'pick-hover.png');
        }

        // «Не то» → «Уже смотрел» у второй карточки
        const rejected = cards[1] && cards[1].id;
        await click(page.session, `[data-reject="${rejected}"]`);
        await click(page.session, '[data-reason="seen"]');
        await wait(800);
        const after = await b.ev(page.session, cardsState);
        r.check('«Не то»: карточку заменила другая', after.length === 8 && !after.some(c => c.id === rejected) && after[0].id === cards[0].id, after.map(c => c.title));

        // «Видел» у третьей карточки: одно нажатие
        const seenId = after[2] && after[2].id;
        await click(page.session, `[data-seen="${seenId}"]`);
        await wait(800);
        const afterSeen = await b.ev(page.session, cardsState);
        r.check('«Видел»: карточку заменила другая', afterSeen.length === 8 && !afterSeen.some(c => c.id === seenId), afterSeen.map(c => c.title));

        await click(page.session, '.pk__tweaks .pk__chip', 'Короче');
        await wait(800);
        const short = await b.ev(page.session, cardsState);
        r.check('«Короче»: первым короткое', !!short[0] && /фильм|(?:^|· )(?:1[0-3]|[1-9]) эп\./.test(short[0].facts), short[0]);

        // Нажатие на постер → панель тайтла поверх подборки, не новая вкладка
        const opened = short[1];
        const tabsBefore = (await b.targets('page')).length;
        // Нажатие на сам постер, мимо кнопок
        await click(page.session, `.pk__card[data-id="${opened.id}"] .pk__poster`);
        let panelState = null;
        for (let i = 0; i < 40; i++) {
            await wait(1000);
            panelState = await b.ev(page.session, "(() => { const p = document.querySelector('.pk__panel'); if (!p) return null; const note = p.querySelector('.pk__sites-note'); return { id: Number(p.dataset.id), title: p.querySelector('h2').textContent, loading: p.querySelector('.pk__panel-desc').classList.contains('is-loading'), searching: !!p.querySelector('.pk__site.is-pending'), sites: [...p.querySelectorAll('a.pk__site')].map(x => x.dataset.site), shots: [...p.querySelectorAll('.pk__shot img')].map(i => i.complete && i.naturalWidth > 0) }; })()");
            if (panelState && !panelState.loading && !panelState.searching && panelState.shots.every(Boolean)) break;
        }
        r.check('«Открыть»: панель того самого тайтла', !!panelState && panelState.id === opened.id && panelState.title === opened.title, panelState);
        r.check('«Открыть»: новой вкладки нет', (await b.targets('page')).length === tabsBefore);
        r.check('панель: описание, кадры и сайты', !!panelState && !panelState.loading && !panelState.searching && panelState.shots.every(Boolean), panelState);
        await shot(page.session, 'pick-panel.png');
        const key = async (k, code, vk) => {
            await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk }, page.session);
            await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }, page.session);
            await wait(400);
        };
        // Кадр открывается своим просмотром, а не страницей Shikimori: листается, Esc закрывает только просмотр
        const tabsBeforeShot = (await b.targets('page')).length;
        await click(page.session, '.pk__panel .pk__shot');
        const viewerCount = () => b.ev(page.session, "(() => { const v = document.querySelector('.pk__viewer'); return v && !v.hidden ? document.querySelector('.pk__viewer-count').textContent : null; })()");
        const firstCount = await viewerCount();
        r.check('кадр: открылся просмотр, новой вкладки нет', !!firstCount && (await b.targets('page')).length === tabsBeforeShot, firstCount);
        await shot(page.session, 'pick-viewer.png');
        await key('ArrowRight', 'ArrowRight', 39);
        r.check('кадр: стрелка листает', (await viewerCount()) !== firstCount, await viewerCount());
        await key('Escape', 'Escape', 27);
        r.check('кадр: Esc закрыл просмотр, панель осталась', (await viewerCount()) === null && await b.ev(page.session, "!!document.querySelector('.pk__panel')"));
        await key('Escape', 'Escape', 27);
        r.check('Esc закрыл панель, подборка на месте', await b.ev(page.session, "!document.querySelector('.pk__panel') && document.querySelectorAll('.pk__card').length === 7"));

        // «Показать ещё»: новые в конец, показанные карточки те же (не пропадают и не грузятся заново)
        await b.ev(page.session, "window.__firstCard = document.querySelector('.pk__card'); true");
        await click(page.session, '.pk__foot .pk__btn', 'Показать ещё');
        await wait(800);
        r.check('«Показать ещё»: карточки на месте, добавились новые', await b.ev(page.session, "document.querySelector('.pk__card') === window.__firstCard && document.querySelectorAll('.pk__card').length > 7"));
        // Продолжение прошлой подборки вернёт её вместе с дописанными
        const expanded = await b.ev(page.session, cardsState);

        // Прошлая подборка после перезагрузки
        await b.send('Page.reload', {}, page.session);
        await wait(2500);
        r.check('после перезагрузки есть «Продолжить»', await click(page.session, '.pk__btn', 'Продолжить'));
        await wait(800);
        const resumed = await b.ev(page.session, cardsState);
        r.check('прошлая подборка та же', JSON.stringify(resumed.map(c => c.id)) === JSON.stringify(expanded.map(c => c.id)), resumed.map(c => c.title));
        // Новый подбор помнит увиденное
        await click(page.session, '.pk__link', 'Начать заново');
        await wait(600);
        const memo = await b.ev(page.session, "(document.querySelector('.pk__memo') || {}).textContent || ''");
        r.check('новый подбор помнит отмеченное увиденным', /отметили увиденным: [1-9]/.test(memo), memo);
    } finally {
        await b.close();
    }
    return r.failed;
}

/** Визуал расширения: выбор стиля и темы настоящими нажатиями, затем все страницы расширения в каждом стиле и теме */
async function look(opts) {
    const r = reporter();
    const { b, extId, worker } = await startBrowser(opts);
    const shot = async (session, name) => {
        if (!opts.out) return;
        fs.mkdirSync(opts.out, { recursive: true });
        // Фоновая вкладка не доигрывает переходы цвета: перед снимком она становится активной
        await b.send('Target.activateTarget', { targetId: session.targetId });
        await wait(400);
        const { data } = await b.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 }, session.session);
        fs.writeFileSync(path.join(opts.out, name), Buffer.from(data, 'base64'));
    };
    const center = (session, sel) => b.ev(session, `(() => {
        const el = document.querySelector(${JSON.stringify(sel)});
        if (!el) return null;
        el.scrollIntoView({ block: 'center' });
        const rect = el.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    const click = async (session, sel) => {
        const at = await center(session, sel);
        if (!at) return false;
        await wait(200);
        await b.clickAt(session, at);
        await wait(500);
        return true;
    };
    // Что на деле видит зритель: атрибуты, цвет фона страницы и шрифт заголовка
    const state = (session) => b.ev(session, `(() => {
        const root = document.documentElement;
        const css = getComputedStyle(root);
        const h = document.querySelector('h1, h2');
        return {
            look: root.dataset.look, theme: root.dataset.theme,
            bg: css.getPropertyValue('--ap-bg').trim(),
            body: getComputedStyle(document.body).backgroundColor,
            scheme: getComputedStyle(document.body).colorScheme,
            font: h ? getComputedStyle(h).fontFamily.split(',')[0] : null,
            styled: !!document.querySelector('.lk > *') && document.body.classList.contains('is-look'),
            wide: document.documentElement.scrollWidth > window.innerWidth + 1
        };
    })()`);
    const hexToRgb = (hex) => {
        const h = hex.replace('#', '');
        const f = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
        return `rgb(${parseInt(f.slice(0, 2), 16)}, ${parseInt(f.slice(2, 4), 16)}, ${parseInt(f.slice(4, 6), 16)})`;
    };

    try {
        // 1. Настройки: раздел «Оформление», выбор мышью
        const settings = await b.openPage(`chrome-extension://${extId}/options/options.html#look`);
        await wait(1500);
        r.check('раздел «Оформление» открыт', await b.ev(settings.session, "!document.querySelector('.pane[data-pane=\"look\"]').hidden"));
        r.check('шесть стилей с образцами', (await b.ev(settings.session, "document.querySelectorAll('#lookList .look-card .look-mini').length")) === 6);
        const before = await state(settings.session);
        r.check('без выбора — классический тёмный, как раньше', before.look === 'classic' && before.theme === 'dark' && before.bg === '#0f1218', before);
        await shot(settings, 'settings-classic-dark.jpg');

        await click(settings.session, '#lookList .look-card[data-style="manga"]');
        const manga = await state(settings.session);
        r.check('нажатие на «Мангу» сразу перекрасило настройки', manga.look === 'manga' && manga.theme === 'light' && manga.body === 'rgb(255, 255, 255)', manga);
        r.check('сохранено в настройках', (await b.ev(worker, "chrome.storage.local.get('ag_settings').then(r => r.ag_settings.look)")).style === 'manga');
        await shot(settings, 'settings-manga-light.jpg');
        await click(settings.session, '[data-theme-pick="dark"]');
        const mangaDark = await state(settings.session);
        r.check('«Тёмная» переключила тему', mangaDark.theme === 'dark' && mangaDark.scheme === 'dark', mangaDark);

        // 2. Открытые страницы перекрашиваются без перезагрузки
        const popup = await b.openPage(`chrome-extension://${extId}/popup/popup.html`);
        await wait(1500);
        r.check('окно расширения открылось в выбранном виде', (await state(popup.session)).look === 'manga');
        await click(settings.session, '#lookList .look-card[data-style="bento"]');
        await wait(300);
        r.check('открытое окно перекрасилось само', (await state(popup.session)).look === 'bento');

        // 2б. Без мигания: пока ищутся сайты, «Случайное» не рисуется заново (раньше «Манга» дёргалась на каждый найденный сайт).
        // Новый корень раскладки = анимация появления снова; считаем их и пересозданные картинки
        await b.ev(worker, "chrome.storage.local.get('ag_settings').then(r => chrome.storage.local.set({ ag_settings: { ...(r.ag_settings || {}), look: { style: 'manga', theme: 'light' } } }))");
        const steady = await b.openPage(`chrome-extension://${extId}/random/random.html`);
        await b.ev(steady.session, `(() => {
            window.__roots = 0; window.__imgs = 0;
            // Высота постера и всей страницы манги, пока ищутся сайты: раньше росла с каждым найденным сайтом
            window.__sizes = [];
            const measure = () => {
                const poster = document.querySelector('.lk .mn__panel--poster');
                const page = document.querySelector('.lk .mn__page');
                if (poster && page) window.__sizes.push([Math.round(poster.getBoundingClientRect().height), Math.round(page.getBoundingClientRect().height)]);
                if (window.__sizes.length < 400) setTimeout(measure, 50);
            };
            measure();
            const watch = () => {
                const box = document.querySelector('.lk');
                if (!box) return setTimeout(watch, 20);
                new MutationObserver((list) => {
                    for (const m of list) for (const n of m.addedNodes) {
                        if (n.nodeType !== 1) continue;
                        if (n.parentNode === box) window.__roots++;
                        window.__imgs += n.matches('img') ? 1 : n.querySelectorAll('img').length;
                    }
                }).observe(box, { childList: true, subtree: true });
            };
            watch();
            return true;
        })()`);
        let found = 0;
        for (let i = 0; i < 40 && found < 2; i++) {
            await wait(500);
            found = await b.ev(steady.session, "document.querySelectorAll('.lk a[data-site]').length");
        }
        await wait(3000);
        const churn = await b.ev(steady.session, '({ roots: window.__roots, imgs: window.__imgs, sites: document.querySelectorAll(".lk a[data-site]").length, shots: document.querySelectorAll(".lk [data-act=shot] img").length })');
        r.check('«Случайное» в «Манге»: раскладка нарисована один раз, пока нашлись сайты', churn.roots === 1 && churn.sites >= 2, churn);
        r.check('«Случайное» в «Манге»: картинки не пересоздаются', churn.imgs <= churn.shots + 12, churn);
        // После загрузки шрифтов и постера размеры не меняются: первые полсекунды не считаем
        const sizes = await b.ev(steady.session, 'window.__sizes.slice(10)');
        const spread = (i) => sizes.length ? Math.max(...sizes.map(x => x[i])) - Math.min(...sizes.map(x => x[i])) : -1;
        r.check('«Случайное» в «Манге»: постер и страница не растут, пока ищутся сайты', sizes.length > 20 && spread(0) <= 2 && spread(1) <= 2, { samples: sizes.length, poster: spread(0), page: spread(1), first: sizes[0], last: sizes[sizes.length - 1] });
        await b.closePage(steady);

        // 3. Все страницы в каждом стиле и теме
        // Расписание первым и с паузой: шесть страниц разом упираются в ограничение Shikimori на число запросов
        const schedule = await b.openPage(`chrome-extension://${extId}/schedule/schedule.html?pick=1`);
        await wait(8000);
        r.check('расписание загрузилось', (await b.ev(schedule.session, "document.querySelectorAll('.sch__card').length")) > 10);
        const pages = {
            popup,
            home: await b.openPage(`chrome-extension://${extId}/home/home.html`),
            schedule,
            random: await b.openPage(`chrome-extension://${extId}/random/random.html`),
            top: await b.openPage(`chrome-extension://${extId}/top/top.html?pick=1`),
            pick: await b.openPage(`chrome-extension://${extId}/pick/pick.html`),
            clips: await b.openPage(`chrome-extension://${extId}/moments/index.html`),
            'clip-editor': await b.openPage(`chrome-extension://${extId}/moments/editor.html`),
            settings
        };
        await wait(6000);
        const styles = ['classic', 'cinema', 'magazine', 'manga', 'arcade', 'bento'];
        for (const style of styles) {
            for (const theme of ['dark', 'light']) {
                await b.ev(worker, `chrome.storage.local.get('ag_settings').then(r => chrome.storage.local.set({ ag_settings: { ...(r.ag_settings || {}), look: { style: '${style}', theme: '${theme}' } } }))`);
                await wait(700);
                for (const [name, page] of Object.entries(pages)) {
                    const s = await state(page.session);
                    // «Случайное» и Топ в стилях — своя раскладка (modules/looks), фон у неё свой; остальные страницы — на фоне стиля
                    const own = name === 'random' || name === 'top';
                    const layout = own ? s.styled === (style !== 'classic') : !s.styled;
                    const good = layout && s.look === style && s.theme === theme && s.scheme === theme && (name === 'popup' || s.styled || s.body === hexToRgb(s.bg) || s.body.startsWith('rgba(0, 0, 0, 0)'));
                    r.check(`${style} ${theme}: ${name}`, good && !s.wide, good && !s.wide ? undefined : s);
                    await shot(page, `${style}-${theme}-${name}.jpg`);
                    // Украшение стиля не должно лежать поверх кнопок: в центре каждой — она сама
                    if (['popup', 'home', 'schedule', 'settings', 'clips'].includes(name)) {
                        const covered = await b.ev(page.session, `(() => {
                            const out = [];
                            for (const el of document.querySelectorAll('a[href], button, select')) {
                                if (el.disabled || !el.checkVisibility({ checkVisibilityCSS: true }) || el.closest('.tour')) continue;
                                el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
                                const r = el.getBoundingClientRect();
                                const at = r.width > 2 && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
                                if (at && !el.contains(at) && !at.closest('.tour')) out.push((el.id || el.className || el.textContent.trim()) + ' <- ' + at.tagName + '.' + at.className);
                            }
                            window.scrollTo(0, 0);
                            return out.slice(0, 8);
                        })()`);
                        r.check(`${style} ${theme}: ${name} — ничто не перекрывает кнопки`, !covered.length, covered.length ? covered : undefined);
                    }
                }
            }
        }
        // Вернуть обычный вид
        await b.ev(worker, "chrome.storage.local.get('ag_settings').then(r => chrome.storage.local.set({ ag_settings: { ...(r.ag_settings || {}), look: { style: 'classic', theme: 'auto' } } }))");
    } finally {
        await b.close();
    }
    return r.failed;
}

/** «Порядок просмотра» на «Случайном»: блок приходит с карточкой, переход к тайтлу франшизы, переключатели, все стили */
async function franchise(opts) {
    const r = reporter();
    const { b, extId, worker } = await startBrowser(opts);
    const shot = async (session, name) => {
        if (!opts.out) return;
        fs.mkdirSync(opts.out, { recursive: true });
        const { data } = await b.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 }, session);
        fs.writeFileSync(path.join(opts.out, name), Buffer.from(data, 'base64'));
    };
    const center = (session, sel) => b.ev(session, `(() => {
        const el = document.querySelector(${JSON.stringify(sel)});
        if (!el) return null;
        el.scrollIntoView({ block: 'center' });
        const rect = el.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    const click = async (session, sel) => {
        const at = await center(session, sel);
        if (!at) return false;
        await wait(250);
        await b.clickAt(session, at);
        await wait(500);
        return true;
    };
    const setLook = (style, theme) => b.ev(worker, `chrome.storage.local.get('ag_settings').then(r => chrome.storage.local.set({ ag_settings: { ...(r.ag_settings || {}), look: { style: '${style}', theme: '${theme}' } } }))`);
    // Что видно в блоке: тайтлы, «вы здесь», развилка, режим
    const frState = "(() => { const fr = document.querySelector('.fr'); if (!fr || fr.closest('[hidden]')) return null; const items = [...fr.querySelectorAll('.fr__item[data-fr-id]')]; const here = fr.querySelector('.fr__item.is-here'); return { count: items.length, here: here ? Number(here.dataset.frId) : 0, hereName: here ? here.querySelector('.fr__text b').textContent : '', next: (items.find(li => li.querySelector('button.fr__open')) || {}).dataset ? Number(items.find(li => li.querySelector('button.fr__open')).dataset.frId) : 0, mode: fr.dataset.frMode, fork: !!fr.querySelector('.fr__fork'), posters: [...fr.querySelectorAll('.fr__poster img')].filter(i => i.complete && i.naturalWidth > 1 && !/icon128/.test(i.src)).length }; })()";

    try {
        await setLook('classic', 'dark');
        const page = await b.openPage(`chrome-extension://${extId}/random/random.html`);
        let state = null;
        for (let i = 0; i < 15 && !state; i++) {
            for (let k = 0; k < 40; k++) {
                await wait(500);
                if (await b.ev(page.session, "!!document.querySelector('.rnd__card:not(.is-loading)') || !!document.querySelector('.rnd__empty')")) break;
            }
            // Нужна франшиза с порядком (два тайтла и больше), а не одиночный тайтл со списком «Из той же вселенной»
            state = await b.ev(page.session, frState);
            if (state && state.count < 2) state = null;
            if (!state) { await click(page.session, '.rnd__next'); await wait(800); }
        }
        r.check('тайтл с франшизой нашёлся, блок «Порядок просмотра» на карточке', !!state && state.count >= 2, state);
        if (!state) return r.failed;
        const title = await b.ev(page.session, "document.querySelector('.rnd__title').textContent");
        r.check('«вы здесь» — тайтл на карточке', state.hereName && title && state.here > 0, { title, here: state.hereName });
        await wait(2500);
        r.check('постеры в блоке загрузились', (await b.ev(page.session, frState)).posters >= 1, await b.ev(page.session, frState));
        await shot(page.session, 'classic-dark-random.jpg');

        // Высота страницы не меняется, пока ищутся сайты: блок пришёл вместе с карточкой
        const h1 = await b.ev(page.session, 'document.documentElement.scrollHeight');
        await wait(4000);
        r.check('блок не сдвигает страницу во время поиска сайтов', Math.abs((await b.ev(page.session, 'document.documentElement.scrollHeight')) - h1) <= 2);

        // Переключатель «По выходу» настоящим щелчком
        await click(page.session, '.fr [data-act="fr-mode"][data-v="release"]');
        r.check('«По выходу» включился', (await b.ev(page.session, frState)).mode === 'release');
        await click(page.session, '.fr [data-act="fr-mode"][data-v="story"]');

        // Переход к другому тайтлу франшизы
        const target = state.next;
        await click(page.session, `.fr .fr__item[data-fr-id="${target}"] button.fr__open`);
        let after = null;
        for (let k = 0; k < 30; k++) {
            await wait(500);
            after = await b.ev(page.session, frState);
            if (after && after.here === target) break;
        }
        r.check('нажатие открыло тайтл франшизы на этой же странице', !!after && after.here === target, { target, after });
        r.check('прошлый тайтл — в «Уже выпадали»', await b.ev(page.session, "!!document.querySelector('.rnd__past')"));

        // Все стили и обе темы: блок в раскладке стиля, без сдвига вбок, снимки
        for (const style of ['cinema', 'magazine', 'manga', 'arcade', 'bento']) {
            for (const theme of ['light', 'dark']) {
                await setLook(style, theme);
                await wait(900);
                const s = await b.ev(page.session, "(() => { const fr = document.querySelector('.lk .fr'); return { fr: !!fr, wide: document.documentElement.scrollWidth > innerWidth + 1, items: fr ? fr.querySelectorAll('.fr__item[data-fr-id]').length : 0 }; })()");
                r.check(`${style} ${theme}: блок в раскладке стиля`, s.fr && s.items >= 2 && !s.wide, s);
                await b.ev(page.session, "(() => { const fr = document.querySelector('.lk .fr'); if (fr) fr.scrollIntoView({ block: 'start' }); window.scrollBy(0, -40); return true; })()");
                await wait(500);
                await shot(page.session, `${style}-${theme}-random.jpg`);
            }
        }
        await setLook('classic', 'auto');
    } finally {
        await b.close();
    }
    return r.failed;
}

// ---------- Двойное переключение серий ----------
// Жалоба: «перематывает не на одну серию, а на две» (AnimeGO + Kodik). Каждое действие зрителя должно давать ровно +1
const DOUBLE_TITLES = {
    animego: 'https://animego.me/anime/reinkarnaciya-silneyshego-ommedzi-eti-monstry-slishkom-slaby-po-sravneniyu-s-moim-ekaem-2221',
    dle: KODIK_TAB_TITLES.tv,
    yummy: 'https://ru.yummyani.me/catalog/item/monolog-farmacevta-3'
};
// Номер открытой серии на самой странице сайта. У DLE его знает только Kodik: там номер берётся из оболочки
const PAGE_EPISODE = {
    animego: "(() => { const a = document.querySelector('[data-anime-player-episodes-target=\"episode\"].active'); return a ? a.dataset.episodeNumber : null; })()",
    yummy: "(() => { const s = document.querySelector('[role=\"button\"][data-selected=\"1\"]'); if (s && /^\\d+$/.test(s.textContent.trim())) return s.textContent.trim(); const f = [...document.querySelectorAll('iframe')].find(x => /kodik|alloha|aksor|cdnvideohub|aniboom/.test(x.src)); try { return f ? new URL(f.src).searchParams.get('episode') : null; } catch (e) { return null; } })()",
    dle: 'null'
};

/**
 * Без VPN: кнопка оболочки, клавиша N в плеере и на странице, медиаклавиша и досмотр до конца серии.
 * Считает команды AG_NAV, пришедшие странице, и все смены серии на странице и в оболочке. Везде должно быть ровно +1.
 * --sites animego,dle,yummy, --url заменяет адрес тайтла первого сайта
 */
async function double(opts) {
    const r = reporter();
    const { b, worker } = await startBrowser(opts);
    const sites = opts.sitesGiven ? opts.sites : Object.keys(DOUBLE_TITLES);
    const VIDEO = "[...document.querySelectorAll('video')].sort((a, c) => (c.duration || 0) - (a.duration || 0))[0]";
    const STATE = `(() => { const v = ${VIDEO}; return v ? { t: Math.round(v.currentTime), d: Math.round(v.duration || 0), paused: v.paused, ended: v.ended } : null; })()`;
    const SHELL_EPISODE = "(() => { const h = document.getElementById('ag-shell'); const m = h && h.shadowRoot.querySelector('.sub').textContent.match(/Серия (\\S+)/); return m ? m[1] : null; })()";
    const visibleFrames = async () => {
        const found = [];
        for (const t of (await b.targets('iframe')).filter(x => /kodik|thealloha|aksor|cdnvideohub|ceramet|aniboom|vost/.test(x.url) && !/kodikres/.test(x.url))) {
            try {
                const session = await b.attach(t.targetId);
                if (await b.ev(session, "innerWidth > 0 && !!document.getElementById('ag-shell')")) found.push({ session, host: new URL(t.url).hostname, targetId: t.targetId });
            } catch (e) { /* кадр уже заменён */ }
        }
        return found;
    };
    const playerFrame = async () => {
        for (let i = 0; i < 20; i++) {
            const [first] = await visibleFrames();
            if (first) return first;
            await wait(1500);
        }
        return null;
    };
    const play = async (frame) => {
        let st = null;
        for (let i = 0; i < 45; i++) {
            st = await b.ev(frame, STATE).catch(() => null);
            if (st && !st.paused && st.t > 2 && st.d > 300) return st;
            if (i % 10 === 0 && (!st || st.paused)) await pressShell(b, frame, '.big');
            await wait(2000);
        }
        return st;
    };
    const key = async (session, k, code, vk) => {
        await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, ...(k.length === 1 ? { text: k } : {}) }, session);
        await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }, session);
    };
    // Страница сама записывает команды и смены серии: опрос со стенда пропустил бы короткий заход на +2
    const probe = (site) => `(() => { if (window.__agDbl) return true; const d = window.__agDbl = { nav: [], eps: [] };
        addEventListener('message', (e) => { if (e.data && e.data.type === 'AG_NAV') d.nav.push({ at: Date.now(), dir: e.data.dir, from: e.data.from, source: e.data.source }); });
        let last = null; setInterval(() => { const ep = ${PAGE_EPISODE[site]}; if (ep && ep !== last) { d.eps.push({ at: Date.now(), ep }); last = ep; } }, 200); return true; })()`;

    try {
        for (const site of sites) {
            const local = reporter(`${site}: `);
            const url = (site === sites[0] && opts.url) || DOUBLE_TITLES[site];
            const page = await openTitle(b, url);
            await b.ev(page.session, probe(site));
            // ru.yummyani.me грузит плеер, только когда страницу пролистали до него
            if (site === 'yummy') {
                for (let i = 0; i < 6; i++) { await b.ev(page.session, 'window.scrollBy(0, 700)'); await wait(2000); }
                await b.ev(page.session, "(() => { const f = [...document.querySelectorAll('iframe')].find(x => /kodik/.test(x.src)); if (f) f.scrollIntoView({ block: 'center' }); })()");
            }
            let frame = await playerFrame();
            local.check('кадр плеера с оболочкой', !!frame, frame && frame.host);
            if (!frame) { r.failed.push(...local.failed); await b.closePage(page); continue; }
            local.check('серия запущена', !!(await play(frame.session)), await b.ev(frame.session, STATE).catch(() => null));

            // Серия по оболочке всех видимых кадров и по странице, каждые 300 мс, пока идёт ожидание
            const current = async () => {
                const fromPage = await b.ev(page.session, PAGE_EPISODE[site]).catch(() => null);
                if (fromPage) return fromPage;
                for (const f of await visibleFrames()) {
                    const ep = await b.ev(f.session, SHELL_EPISODE).catch(() => null);
                    if (ep) return ep;
                }
                return null;
            };
            const observe = async (ms) => {
                const seen = [];
                const until = Date.now() + ms;
                while (Date.now() < until) {
                    const ep = await current();
                    if (ep && ep !== seen[seen.length - 1]) seen.push(ep);
                    await wait(300);
                }
                return seen;
            };
            const step = async (name, act, ms = 16000) => {
                frame = (await playerFrame()) || frame;
                const before = await current();
                const pageLog = await b.ev(page.session, 'JSON.stringify({ nav: __agDbl.nav.length, eps: __agDbl.eps.length })').then(JSON.parse);
                const acted = await act(frame);
                if (acted === false) { local.info(`${name}: не выполнено стендом`); return; }
                const seen = await observe(ms);
                const log = await b.ev(page.session, `JSON.stringify({ nav: __agDbl.nav.slice(${pageLog.nav}), eps: __agDbl.eps.slice(${pageLog.eps}).map(e => e.ep) })`).then(JSON.parse);
                const after = seen[seen.length - 1] || before;
                const visited = [...new Set([...log.eps, ...seen].filter(ep => ep !== before))];
                const want = String(Number(before) + 1);
                const detail = { before, after, visited, navs: log.nav.length, nav: log.nav.map(n => `${n.source || '-'}:${n.from || '-'}`) };
                if (name.startsWith('медиаклавиша') && after === before && !log.nav.length) {
                    local.info(`${name}: стенд не доставил медиаклавишу до плеера`, detail);
                    return;
                }
                local.check(`${name}: ровно +1`, after === want && visited.every(ep => ep === want) && log.nav.length <= 1, detail);
                frame = (await playerFrame()) || frame;
                await play(frame.session);
            };

            await step('кнопка оболочки', async (f) => pressShell(b, f.session, '[data-act="next"]'));
            await step('клавиша N в плеере', async (f) => key(f.session, 'n', 'KeyN', 78));
            await step('клавиша N на странице', async () => {
                await b.ev(page.session, '(() => { document.activeElement && document.activeElement.blur(); window.focus(); })()');
                await key(page.session, 'n', 'KeyN', 78);
            });
            await step('медиаклавиша', async (f) => key(f.session, 'MediaTrackNext', 'MediaTrackNext', 176));
            await step('досмотр до конца серии', async (f) => {
                const st = await b.ev(f.session, STATE).catch(() => null);
                if (!st || !st.d) return false;
                await b.ev(f.session, `(() => { const v = ${VIDEO}; v.currentTime = v.duration - 4; if (v.paused) v.play(); })()`);
                return true;
            }, 30000);
            r.failed.push(...local.failed);
            await b.closePage(page);
        }
        const diag = await b.ev(worker, "chrome.storage.local.get(['ag_diag_log']).then(x => (x.ag_diag_log || []).map(e => `${e.where} ${e.host} x${e.count} ${e.detail}`))");
        r.info('журнал сведений', diag);
    } finally {
        await b.close();
    }
    return r.failed;
}

/**
 * «Перейти к моменту» из «Моих клипов»: новая вкладка сама открывает нужную серию, разворачивает плеер и идёт с нужной секунды.
 * --sites animego,dle,yummy, --url заменяет адрес тайтла, --count номер серии (по умолчанию 2)
 */
async function moment(opts) {
    const r = reporter();
    const { b, extId, worker } = await startBrowser(opts);
    const START = 600;
    const episode = String(opts.count || 2);
    const VIDEO = "[...document.querySelectorAll('video')].sort((a, c) => (c.duration || 0) - (a.duration || 0))[0]";
    const STATE = `(() => { const v = ${VIDEO}; const h = document.getElementById('ag-shell'); return { w: innerWidth, h: innerHeight, shell: !!h, sub: h && h.shadowRoot.querySelector('.sub').textContent, video: v ? { t: Math.round(v.currentTime), d: Math.round(v.duration || 0), paused: v.paused, muted: v.muted, rs: v.readyState } : null }; })()`;
    const PAGE = "(() => ({ hidden: document.hidden, cover: [...document.body.children].some(x => /Открываем серию/.test(x.textContent) && x.style.position === 'fixed'), note: [...document.body.children].some(x => /^Откройте серию/.test(x.textContent)), pfs: !!document.querySelector('.ag-pfs-active'), w: innerWidth, h: innerHeight }))()";
    try {
        for (const id of (opts.sitesGiven ? opts.sites : Object.keys(DOUBLE_TITLES))) {
            const url = opts.url || DOUBLE_TITLES[id];
            const local = reporter(`${id} `);
            const lib = await b.openPage(`chrome-extension://${extId}/moments/index.html`);
            await wait(1500);
            if (process.env.STAND_PLAYER) await b.ev(lib.session, `(async () => { await AgSites.ready; const id = AgSites.byUrl('${url}').id; await chrome.storage.local.set({ ag_player_choice: { [id]: ${JSON.stringify(process.env.STAND_PLAYER)} } }); })()`);
            await b.send('Target.activateTarget', { targetId: lib.targetId });
            await wait(1500);
            await b.ev(lib.session, `(async () => {
                await AgSites.ready;
                const m = { version: 1, id: crypto.randomUUID(), title: 'Проверка ${id}', episode: '${episode}', start: ${START}, end: ${START + 30}, bytes: 4, created: Date.now(),
                    site: AgSites.byUrl('${url}').id, source: '${url}', season: ${JSON.stringify(process.env.STAND_SEASON || '')}, voice: ${JSON.stringify(process.env.STAND_VOICE || '')} };
                await MomentStore.config({ mode: 'local' });
                await MomentStore.save({ mode: 'local' }, m, new Blob(['test']));
                location.reload();
            })()`);
            await wait(2500);
            const point = (selector) => b.ev(lib.session, `(() => { const e = document.querySelector('${selector}'); if (!e) return null; const q = e.getBoundingClientRect(); return q.width ? { x: q.left + q.width / 2, y: q.top + q.height / 2 } : null; })()`);
            const tile = await point('.tile .play');
            if (tile) await b.clickAt(lib.session, tile);
            await wait(800);
            const jump = await point('#jump');
            local.check('кнопка перехода видна', !!jump);
            if (!jump) { r.failed.push(...local.failed); continue; }
            const known = new Set((await b.targets('page')).map(t => t.targetId));
            const at = Date.now();
            const sec = () => Math.round((Date.now() - at) / 100) / 10;
            await b.clickAt(lib.session, jump);
            let page = null;
            let good = null;
            let fullAt = null;
            for (let i = 0; i < 80 && !good; i++) {
                await wait(700);
                if (!page) {
                    const t = (await b.targets('page')).find(x => !known.has(x.targetId));
                    if (!t) continue;
                    page = { targetId: t.targetId, session: await b.attach(t.targetId) };
                }
                const top = await b.ev(page.session, PAGE).catch(() => null);
                if (top && top.pfs && fullAt === null) fullAt = sec();
                const frames = [];
                for (const t of (await b.targets('iframe')).filter(x => /kodik|thealloha|aksor|cdnvideohub|ceramet|aniboom|vost/.test(x.url))) {
                    try {
                        const st = await b.ev(await b.attach(t.targetId), STATE);
                        if (st.shell || st.video) frames.push({ host: new URL(t.url).hostname, ...st });
                    } catch (e) { /* кадр уже заменён */ }
                }
                if (process.env.STAND_DEBUG) local.info(`${sec()} с`, { top, frames });
                good = top && !top.cover && top.pfs && frames.find(f => f.w && f.video && !f.video.paused && f.video.t >= START - 2 && f.video.t < START + 60);
                if (top && !top.hidden && !top.cover && !top.pfs && i > 6) break;
            }
            local.check('плеер развёрнут, серия идёт с момента', !!good, { sec: sec(), fullAt, good });
            if (good) local.check('открыта нужная серия', new RegExp(`Серия ${episode}(\\D|$)`).test(good.sub || ''), good.sub);
            if (good) {
                await wait(3000);
                const size = await b.ev(page.session, "(() => { const f = [...document.querySelectorAll('.ag-pfs-active iframe')].find(x => x.offsetWidth); const q = f && f.getBoundingClientRect(); return { w: q && Math.round(q.width), h: q && Math.round(q.height), page: [innerWidth, innerHeight] }; })()");
                local.check('плеер занимает всё окно', size.w >= size.page[0] - 2 && size.h >= size.page[1] - 2, size);
            }
            if (opts.out && page) {
                fs.mkdirSync(opts.out, { recursive: true });
                const shot = await b.send('Page.captureScreenshot', { format: 'png' }, page.session);
                fs.writeFileSync(path.join(opts.out, `moment-${id}.png`), Buffer.from(shot.data, 'base64'));
            }
            r.failed.push(...local.failed);
            if (page) await b.closePage(page);
            await b.closePage(lib);
        }
        const diag = await b.ev(worker, "chrome.storage.local.get(['ag_diag_log']).then(x => (x.ag_diag_log || []).map(e => `${e.where} ${e.host} x${e.count} ${e.detail}`))");
        r.info('журнал сведений', diag);
    } finally {
        await b.close();
    }
    return r.failed;
}

const SCENARIOS = { smoke, dock, synthetic, kodik, episodes, quality, perf, accuracy, follow, skins, resume, keys, pick, look, franchise, double, moment };
const LIMIT_MS = 25 * 60 * 1000;

(async () => {
    const opts = parseArgs(process.argv.slice(2));
    if (!SCENARIOS[opts.scenario]) {
        console.log(`Сценарии: ${Object.keys(SCENARIOS).join(', ')}. Подробности: tools/stand/README.md`);
        process.exit(2);
    }
    const limit = setTimeout(() => {
        console.error('ПРЕВЫШЕНО ВРЕМЯ СЦЕНАРИЯ');
        process.exit(3);
    }, LIMIT_MS);
    console.log(`Сценарий ${opts.scenario}${opts.proxy ? `, прокси ${opts.proxy}` : ''}${opts.adblock ? ', с блокировщиком' : ''}`);
    const failed = await SCENARIOS[opts.scenario](opts);
    clearTimeout(limit);
    console.log(failed.length ? `ИТОГ: сбоев ${failed.length}\n  - ${failed.join('\n  - ')}` : 'ИТОГ: всё прошло');
    process.exit(failed.length ? 1 : 0);
})().catch((e) => {
    console.error('СБОЙ СТЕНДА:', e.message);
    process.exit(3);
});
