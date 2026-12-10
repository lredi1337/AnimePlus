// pages/admin.js
// Страница разработчика для древа исправлений (server/timings/src/fixes.js).
// Пароль живёт только во вкладке (sessionStorage) и уходит в заголовке Authorization.
// Скриншот перерисовывается в WebP: так он меньше лимита сервера, а из файла уходят метаданные (EXIF, имя файла).
// Всё, что пришло с сервера, вставляется как текст.

(() => {
    'use strict';

    const API = window.AgFixTree.API;
    const { AREAS, STATUSES } = window.AgFixTree;
    const MAX_BYTES = 1400 * 1024;
    const MAX_SIDE = 1600;
    const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
    const $ = (id) => document.getElementById(id);
    const KEY = 'ag_admin_pw';

    const el = (tag, props = {}, ...children) => {
        const node = document.createElement(tag);
        for (const [key, value] of Object.entries(props)) {
            if (value == null || value === false) continue;
            if (key === 'class') node.className = value;
            else if (key === 'text') node.textContent = value;
            else if (key === 'value') node.value = value;
            else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
            else node.setAttribute(key, value === true ? '' : value);
        }
        node.append(...children.filter(c => c != null && c !== false));
        return node;
    };
    const date = (ts) => new Date(ts).toLocaleString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const options = (select, items, value) => {
        select.replaceChildren(...items.map(([v, label]) => el('option', { value: v, text: label })));
        if (value) select.value = value;
        return select;
    };
    const areaItems = AREAS.map(a => [a.id, a.label]);
    const statusItems = Object.entries(STATUSES);

    const ERRORS = {
        401: 'Неверный пароль.',
        429: 'Слишком много попыток. Подождите час.',
        503: 'На сервере не задан пароль: npx wrangler secret put ADMIN_PASSWORD',
        413: 'Скриншот слишком большой.',
        415: 'Это не картинка PNG, JPEG или WebP.',
        409: 'У записи должен остаться хотя бы один шаг.',
        400: 'Проверьте поля: заголовок до 120 знаков, версия вида 16.6.1.'
    };
    const errorText = (e) => ERRORS[e.status] || `Ошибка${e.status ? ` ${e.status}` : ''}: ${e.message}`;

    const request = async (method, path, body, { raw = false } = {}) => {
        const headers = { Authorization: `Bearer ${encodeURIComponent(sessionStorage.getItem(KEY) || '')}` };
        let payload;
        if (raw) { payload = body; headers['Content-Type'] = body.type || 'application/octet-stream'; }
        else if (body !== undefined) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
        let res;
        try {
            res = await fetch(`${API}${path}`, { method, headers, body: payload, cache: 'no-store' });
        } catch (e) {
            throw Object.assign(new Error('нет связи с сервером'), { status: 0 });
        }
        if (res.status === 401) showLogin('Неверный пароль.');
        if (!res.ok) throw Object.assign(new Error(String(res.status)), { status: res.status });
        return (res.headers.get('Content-Type') || '').includes('json') ? res.json() : res.blob();
    };

    // ---------- Вход ----------
    const showLogin = (text = '') => {
        $('login').hidden = false;
        $('app').hidden = true;
        $('loginMsg').textContent = text;
    };
    const enter = async () => {
        $('loginMsg').textContent = 'Проверяем…';
        try {
            await request('POST', '/v1/admin/login');
            $('login').hidden = true;
            $('app').hidden = false;
            $('loginMsg').textContent = '';
            await load();
        } catch (e) {
            if (e.status !== 401) sessionStorage.removeItem(KEY);
            showLogin(errorText(e));
        }
    };
    $('loginForm').addEventListener('submit', (e) => {
        e.preventDefault();
        sessionStorage.setItem(KEY, $('password').value);
        $('password').value = '';
        enter();
    });
    $('logout').addEventListener('click', () => { sessionStorage.removeItem(KEY); showLogin(); });

    // ---------- Скриншот ----------
    /** Перерисовывает картинку в WebP не больше MAX_SIDE по стороне и MAX_BYTES по размеру */
    const shrink = async (file) => {
        const bitmap = await createImageBitmap(file);
        let side = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
        for (let attempt = 0; attempt < 6; attempt++) {
            const canvas = document.createElement('canvas');
            canvas.width = Math.round(bitmap.width * side);
            canvas.height = Math.round(bitmap.height * side);
            canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            for (const quality of [0.86, 0.72, 0.6]) {
                const blob = await new Promise(r => canvas.toBlob(r, 'image/webp', quality));
                if (blob && blob.size <= MAX_BYTES) return blob;
            }
            side *= 0.75;
        }
        throw Object.assign(new Error('не удалось ужать скриншот'), { status: 413 });
    };

    let shot = null;
    const setShot = async (file) => {
        if (!file || !file.type.startsWith('image/')) return;
        $('newMsg').textContent = 'Готовим скриншот…';
        try {
            shot = await shrink(file);
            $('dropPreview').src = URL.createObjectURL(shot);
            $('dropPreview').hidden = false;
            $('dropText').textContent = `Скриншот ${Math.round(shot.size / 1024)} КБ. Нажмите, чтобы заменить`;
            $('shotCheckLabel').hidden = false;
            $('shotChecked').checked = false;
            $('shotClear').hidden = false;
            $('newMsg').textContent = '';
        } catch (e) {
            $('newMsg').textContent = errorText(e);
        }
    };
    const clearShot = () => {
        shot = null;
        $('dropPreview').hidden = true;
        $('dropPreview').removeAttribute('src');
        $('dropText').textContent = 'Скриншот письма: нажмите, перетащите файл или вставьте Ctrl+V';
        $('shotCheckLabel').hidden = true;
        $('shotClear').hidden = true;
    };
    const drop = $('drop');
    drop.addEventListener('click', () => $('file').click());
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('file').click(); } });
    $('file').addEventListener('change', () => { setShot($('file').files[0]); $('file').value = ''; });
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); setShot(e.dataTransfer.files[0]); });
    // Ctrl+V с картинкой в буфере: для новой записи, пока не открыт ввод в другой записи
    document.addEventListener('paste', (e) => {
        if ($('app').hidden || (e.target.closest && e.target.closest('.entry'))) return;
        const item = [...(e.clipboardData ? e.clipboardData.items : [])].find(i => i.type.startsWith('image/'));
        if (item) { e.preventDefault(); setShot(item.getAsFile()); }
    });
    $('shotClear').addEventListener('click', clearShot);

    // ---------- Новая запись ----------
    options($('newArea'), areaItems, 'player');
    options($('newStatus'), statusItems, 'fixed');
    $('newForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const msg = $('newMsg');
        const version = $('newVersion').value.trim();
        if (!$('newTitle').value.trim()) { msg.textContent = 'Нужен заголовок.'; return; }
        if (version && !VERSION.test(version)) { msg.textContent = 'Версия вида 16.6.1.'; return; }
        if (shot && !$('shotChecked').checked) { msg.textContent = 'Отметьте, что личные данные на скриншоте закрашены.'; return; }
        $('newSave').disabled = true;
        msg.textContent = 'Сохраняем…';
        try {
            const { id } = await request('POST', '/v1/admin/fixes', {
                area: $('newArea').value, title: $('newTitle').value, report: $('newReport').value,
                hidden: $('newHidden').checked,
                update: { status: $('newStatus').value, text: $('newText').value, version }
            });
            if (shot) await request('PUT', `/v1/admin/fixes/${id}/image`, shot, { raw: true });
            for (const f of ['newTitle', 'newReport', 'newText', 'newVersion']) $(f).value = '';
            $('newHidden').checked = false;
            clearShot();
            msg.textContent = 'Добавлено. Зрители увидят в течение минуты.';
            await load();
        } catch (err) {
            msg.textContent = errorText(err);
        }
        $('newSave').disabled = false;
    });

    // ---------- Записи ----------
    const imageUrls = [];
    const stepEditor = (step, after) => {
        const status = options(el('select'), statusItems, step ? step.status : 'fixed');
        const text = el('textarea', { maxlength: '1500', value: step ? step.text : '', placeholder: 'Что сделано' });
        const version = el('input', { type: 'text', maxlength: '11', value: step ? step.version : '', placeholder: '16.6.2' });
        const msg = el('p', { class: 'msg', role: 'status' });
        const save = el('button', {
            class: 'btn', type: 'button', onclick: async () => {
                if (version.value.trim() && !VERSION.test(version.value.trim())) { msg.textContent = 'Версия вида 16.6.1.'; return; }
                save.disabled = true;
                try {
                    await after({ status: status.value, text: text.value, version: version.value.trim() });
                    await load();
                } catch (e) {
                    msg.textContent = errorText(e);
                    save.disabled = false;
                }
            }
        }, step ? 'Сохранить шаг' : 'Добавить шаг');
        return el('div', { class: 'grid sub' },
            el('label', {}, 'Статус', status), el('label', {}, 'Версия', version),
            el('label', { class: 'wide' }, 'Что сделано', text),
            el('div', { class: 'wide row' }, save, msg));
    };

    const entry = (fix) => {
        const shotBox = el('div', { class: 'shot' });
        if (fix.image) {
            request('GET', `/v1/admin/fixes/${fix.id}/image`).then((blob) => {
                const url = URL.createObjectURL(blob);
                imageUrls.push(url);
                shotBox.append(el('a', { href: url, target: '_blank', rel: 'noopener' }, el('img', { src: url, alt: 'Скриншот' })));
            }).catch(() => shotBox.append(el('p', { class: 'msg', text: 'Скриншот не загрузился.' })));
        }
        const replace = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true });
        const msg = el('p', { class: 'msg', role: 'status' });
        replace.addEventListener('change', async () => {
            const file = replace.files[0];
            if (!file) return;
            if (!confirm('Личные данные на скриншоте закрашены? Его увидят все.')) return;
            try {
                await request('PUT', `/v1/admin/fixes/${fix.id}/image`, await shrink(file), { raw: true });
                await load();
            } catch (e) { msg.textContent = errorText(e); }
        });

        const steps = el('ol', { class: 'steps' }, ...fix.updates.map((step, i) => {
            const last = i === fix.updates.length - 1;
            const edit = el('details', {}, el('summary', { text: 'Изменить или удалить шаг' }),
                stepEditor(step, (data) => request('PATCH', `/v1/admin/updates/${step.id}`, data)),
                el('button', {
                    class: 'btn danger', type: 'button', onclick: async () => {
                        if (!confirm('Удалить шаг вместе с его голосами?')) return;
                        try { await request('DELETE', `/v1/admin/updates/${step.id}`); await load(); } catch (e) { alert(errorText(e)); }
                    }
                }, 'Удалить шаг'));
            const comments = step.comments && step.comments.length ? el('div', { class: 'comments' },
                el('strong', { text: `Комментарии к 👎 (${step.comments.length})` }),
                ...step.comments.map(c => el('p', { text: `${date(c.ts)}${c.version ? `, версия ${c.version}` : ''}: ${c.comment}` }))) : null;
            return el('li', {},
                el('div', { class: 'row' },
                    el('span', { class: `fix-status s-${step.status}`, text: STATUSES[step.status] || step.status }),
                    step.version ? el('strong', { text: step.version }) : null,
                    el('span', { class: 'fix-meta', text: date(step.ts) }),
                    step.status === 'fixed' ? el('span', { text: `👍 ${step.likes} 👎 ${step.dislikes}${last ? '' : ' (прежнее)'}` }) : null),
                step.text ? el('p', { class: 'fix-text', text: step.text }) : null,
                comments, edit);
        }));

        const area = options(el('select'), areaItems, fix.area);
        const title = el('input', { type: 'text', maxlength: '120', value: fix.title });
        const report = el('textarea', { maxlength: '1500', value: fix.report });
        const hidden = el('input', { type: 'checkbox' });
        hidden.checked = !!fix.hidden;
        const editFix = el('details', {}, el('summary', { text: 'Изменить запись' }),
            el('div', { class: 'grid sub' },
                el('label', {}, 'Где ошибка', area),
                el('label', { class: 'check', style: 'align-self: end' }, hidden, 'Черновик: зрители не видят'),
                el('label', { class: 'wide' }, 'Заголовок', title),
                el('label', { class: 'wide' }, 'Что прислал зритель', report),
                el('div', { class: 'wide row' },
                    el('button', {
                        class: 'btn', type: 'button', onclick: async () => {
                            try {
                                await request('PATCH', `/v1/admin/fixes/${fix.id}`, { area: area.value, title: title.value, report: report.value, hidden: hidden.checked });
                                await load();
                            } catch (e) { msg.textContent = errorText(e); }
                        }
                    }, 'Сохранить'),
                    el('button', { class: 'btn ghost', type: 'button', onclick: () => replace.click() }, fix.image ? 'Заменить скриншот' : 'Добавить скриншот'),
                    fix.image ? el('button', {
                        class: 'btn ghost', type: 'button', onclick: async () => {
                            if (!confirm('Убрать скриншот?')) return;
                            try { await request('DELETE', `/v1/admin/fixes/${fix.id}/image`); await load(); } catch (e) { msg.textContent = errorText(e); }
                        }
                    }, 'Убрать скриншот') : null,
                    el('button', {
                        class: 'btn danger', type: 'button', onclick: async () => {
                            if (!confirm(`Удалить запись «${fix.title}» со всеми шагами и голосами? Вернуть нельзя.`)) return;
                            try { await request('DELETE', `/v1/admin/fixes/${fix.id}`); await load(); } catch (e) { msg.textContent = errorText(e); }
                        }
                    }, 'Удалить запись'))),
            replace);

        const addStep = el('details', {}, el('summary', { text: 'Новый шаг (например, исправлено ещё раз)' }),
            stepEditor(null, (data) => request('POST', `/v1/admin/fixes/${fix.id}/updates`, data)));

        return el('article', { class: `entry${fix.hidden ? ' hidden-entry' : ''}` },
            el('div', { class: 'row' },
                el('h3', { text: fix.title }),
                el('span', { class: 'fix-meta', text: `${(AREAS.find(a => a.id === fix.area) || {}).label || fix.area} · №${fix.id}${fix.hidden ? ' · черновик' : ''}` })),
            fix.report ? el('p', { class: 'fix-text', text: fix.report }) : null,
            shotBox, steps, addStep, editFix, msg);
    };

    const load = async () => {
        const list = $('list');
        try {
            const { fixes } = await request('GET', '/v1/admin/fixes');
            imageUrls.splice(0).forEach(u => URL.revokeObjectURL(u));
            list.replaceChildren(...(fixes.length ? fixes.map(entry) : [el('p', { class: 'hint', text: 'Записей пока нет.' })]));
        } catch (e) {
            list.replaceChildren(el('p', { class: 'msg', text: errorText(e) }));
        }
    };
    $('reload').addEventListener('click', load);

    if (sessionStorage.getItem(KEY)) enter();
})();
