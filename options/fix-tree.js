// options/fix-tree.js
// Древо исправлений: что стало с письмами зрителей в поддержку. Зрители не видели, исправлена ли их ошибка,
// поэтому разработчик выкладывает письмо (скриншот с закрашенными личными данными) и шаги по нему.
// Под последним «исправлено» зритель ставит лайк или дизлайк: дизлайк значит, что ошибка осталась.
// Один код рисует древо в настройках расширения (с голосами) и на странице поддержки (только чтение):
// сборка сайта копирует этот файл и fix-tree.css рядом со страницей (.github/workflows/pages.yml).
// Сервер: server/timings/src/fixes.js. Весь текст с сервера вставляется только как текст, не как разметка.

(function (root) {
    'use strict';

    const API = 'https://animeplus-timings.ruscadred.workers.dev';
    // Области те же, что в форме поддержки (options/support-quiz.js)
    const AREAS = [
        { id: 'player', label: 'Плеер' },
        { id: 'site', label: 'Сайт' },
        { id: 'shiki', label: 'Shikimori' },
        { id: 'ext', label: 'Окно расширения' },
        { id: 'idea', label: 'Идеи' }
    ];
    const STATUSES = {
        fixed: 'Исправлено',
        working: 'В работе',
        open: 'Пока не исправлено',
        declined: 'Не исправляем'
    };
    const VOTE_ERRORS = {
        429: 'Сегодня слишком много голосов с вашего адреса. Попробуйте завтра.',
        409: 'Запись обновилась: список перезагружен.'
    };
    const MAX_COMMENT = 300;

    const el = (tag, props = {}, ...children) => {
        const node = document.createElement(tag);
        for (const [key, value] of Object.entries(props)) {
            if (value == null || value === false) continue;
            if (key === 'class') node.className = value;
            else if (key === 'text') node.textContent = value;
            else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
            else node.setAttribute(key, value === true ? '' : value);
        }
        node.append(...children.filter(c => c != null && c !== false));
        return node;
    };
    const date = (ts) => new Date(ts).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
    const lastStep = (fix) => fix.updates[fix.updates.length - 1];
    const areaLabel = (id) => (AREAS.find(a => a.id === id) || { label: id }).label;
    const badge = (status) => el('span', { class: `fix-status s-${status}`, text: STATUSES[status] || status });

    /**
     * Рисует древо в root.
     * vote(updateId, value, comment) — голос из расширения, возвращает { likes, dislikes } или бросает Error с status.
     * myVotes() — голоса этой установки { [updateId]: 1 | -1 }. Без vote древо только для чтения, с подписью readOnlyNote
     */
    function mount(root, { api = API, vote = null, myVotes = async () => ({}), readOnlyNote = '' } = {}) {
        let area = 'all';
        let fixes = null;
        let mine = {};
        const list = el('div', { class: 'fix-list', 'aria-live': 'polite' });
        const filters = el('div', { class: 'fix-filters', role: 'group', 'aria-label': 'Где была ошибка' });
        const note = readOnlyNote ? el('p', { class: 'hint fix-note', text: readOnlyNote }) : null;
        root.replaceChildren(filters, ...(note ? [note] : []), list);

        const renderFilters = () => {
            const counts = Object.fromEntries(AREAS.map(a => [a.id, fixes.filter(f => f.area === a.id).length]));
            const chips = [{ id: 'all', label: 'Все', n: fixes.length }, ...AREAS.filter(a => counts[a.id]).map(a => ({ ...a, n: counts[a.id] }))];
            filters.replaceChildren(...chips.map(c => el('button', {
                type: 'button', class: 'fix-filter', 'aria-pressed': String(area === c.id),
                onclick: () => { area = c.id; render(); }
            }, c.label, el('small', { text: String(c.n) }))));
        };

        const voteRow = (fix, step) => {
            const row = el('div', { class: 'fix-vote' });
            const result = el('p', { class: 'fix-vote-result', role: 'status' });
            const count = (n, sign) => el('span', { class: 'fix-count', text: `${sign} ${n}` });
            if (!vote) {
                row.append(el('span', { class: 'fix-vote-q', text: 'Помогло?' }), count(step.likes, '👍'), count(step.dislikes, '👎'));
                return row;
            }
            const current = mine[step.id] || 0;
            const comment = el('div', { class: 'fix-comment', hidden: true });
            const field = el('textarea', { rows: '2', maxlength: String(MAX_COMMENT), placeholder: 'Что осталось? Сайт, плеер, серия (необязательно)', 'aria-label': 'Что осталось' });
            const send = async (value, text = '') => {
                for (const b of row.querySelectorAll('button')) b.disabled = true;
                result.textContent = '';
                try {
                    const total = await vote(step.id, value, text);
                    step.likes = total.likes;
                    step.dislikes = total.dislikes;
                    if (value) mine[step.id] = value;
                    else delete mine[step.id];
                    const old = cardOf(fix);
                    const fresh = card(fix, true);
                    const status = fresh.querySelector('.fix-vote-result');
                    if (status) status.textContent = value === -1 ? 'Спасибо, разработчик посмотрит ещё раз.' : (value === 1 ? 'Спасибо!' : 'Голос снят.');
                    old.replaceWith(fresh);
                } catch (e) {
                    result.textContent = VOTE_ERRORS[e.status] || 'Не удалось отправить. Проверьте соединение.';
                    if (e.status === 409) load();
                    for (const b of row.querySelectorAll('button')) b.disabled = false;
                }
            };
            const like = el('button', {
                type: 'button', class: 'fix-btn', 'aria-pressed': String(current === 1), title: 'Ошибка исправлена',
                onclick: () => send(current === 1 ? 0 : 1)
            }, '👍 ', el('span', { text: String(step.likes) }));
            const dislike = el('button', {
                type: 'button', class: 'fix-btn bad', 'aria-pressed': String(current === -1), title: 'Ошибка осталась',
                onclick: () => {
                    if (current === -1) return send(0);
                    comment.hidden = !comment.hidden;
                    if (!comment.hidden) field.focus();
                }
            }, '👎 ', el('span', { text: String(step.dislikes) }));
            comment.append(field, el('button', { type: 'button', class: 'btn fix-send', onclick: () => send(-1, field.value) }, 'Ошибка осталась'));
            row.append(el('span', { class: 'fix-vote-q', text: 'Помогло?' }), like, dislike);
            return el('div', { class: 'fix-vote-box' }, row, comment, result);
        };

        const cards = new Map();
        const cardOf = (fix) => cards.get(fix.id);
        const card = (fix, open = false) => {
            const last = lastStep(fix);
            const summary = el('summary', {},
                badge(last.status),
                el('span', { class: 'fix-title', text: fix.title }),
                el('span', { class: 'fix-meta', text: [last.version ? `в ${last.version}` : '', date(last.ts)].filter(Boolean).join(' · ') }),
                last.status === 'fixed' ? el('span', { class: 'fix-meta fix-sum', text: `👍 ${last.likes} 👎 ${last.dislikes}` }) : null);
            const report = el('div', { class: 'fix-report' },
                el('div', { class: 'fix-label', text: `Сообщение · ${areaLabel(fix.area)} · ${date(fix.created)}` }),
                fix.image ? el('a', { class: 'fix-shot', href: `${api}/v1/fixes/${fix.id}/image?v=${fix.image}`, target: '_blank', rel: 'noopener noreferrer', title: 'Открыть целиком' },
                    el('img', { src: `${api}/v1/fixes/${fix.id}/image?v=${fix.image}`, alt: 'Скриншот сообщения', loading: 'lazy', decoding: 'async' })) : null,
                fix.report ? el('p', { class: 'fix-text', text: fix.report }) : null);
            const steps = el('ol', { class: 'fix-steps' }, ...fix.updates.map((step, i) => el('li', { class: `fix-step s-${step.status}` },
                el('div', { class: 'fix-step-head' }, badge(step.status), step.version ? el('span', { class: 'fix-ver', text: `версия ${step.version}` }) : null, el('span', { class: 'fix-meta', text: date(step.ts) })),
                step.text ? el('p', { class: 'fix-text', text: step.text }) : null,
                i === fix.updates.length - 1 && step.status === 'fixed' ? voteRow(fix, step) : null)));
            const node = el('details', { class: 'fix', open: open || null }, summary, el('div', { class: 'fix-body' }, report, steps));
            cards.set(fix.id, node);
            return node;
        };

        const render = () => {
            renderFilters();
            cards.clear();
            const shown = fixes.filter(f => area === 'all' || f.area === area);
            if (!shown.length) {
                list.replaceChildren(el('p', { class: 'hint fix-empty', text: fixes.length ? 'Здесь записей нет.' : 'Записей пока нет. Как только по письмам появятся исправления, они будут здесь.' }));
                return;
            }
            // Ветви по местам ошибки, внутри свежие сверху
            const groups = AREAS.map(a => ({ ...a, items: shown.filter(f => f.area === a.id) })).filter(g => g.items.length);
            list.replaceChildren(...groups.map(g => el('section', { class: 'fix-branch' },
                el('h3', { class: 'fix-branch-title' }, g.label, el('small', { text: String(g.items.length) })),
                ...g.items.map(f => card(f)))));
        };

        const load = async () => {
            list.replaceChildren(el('p', { class: 'hint', text: 'Загружаем…' }));
            try {
                const res = await fetch(`${api}/v1/fixes`, { cache: 'no-cache' });
                if (!res.ok) throw new Error(String(res.status));
                const data = await res.json();
                fixes = (Array.isArray(data.fixes) ? data.fixes : []).filter(f => f && Array.isArray(f.updates) && f.updates.length);
                try { mine = (await myVotes()) || {}; } catch (e) { mine = {}; }
                render();
            } catch (e) {
                filters.replaceChildren();
                list.replaceChildren(el('p', { class: 'hint', text: 'Не удалось загрузить список. Проверьте соединение.' }),
                    el('button', { type: 'button', class: 'btn ghost', onclick: load }, 'Повторить'));
            }
        };
        load();
        return { reload: load };
    }

    const api = { mount, API, AREAS, STATUSES };
    root.AgFixTree = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
