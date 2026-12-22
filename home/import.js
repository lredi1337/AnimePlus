(() => {
    'use strict';
    const lib = window.AgLibrary;
    const $ = id => document.getElementById(id);
    const toggle = $('importToggle'), panel = $('importPanel'), list = $('importStatus');
    const box = $('importRows'), apply = $('applyList'), check = $('checkList');
    let version = 0;
    const note = text => { $('importNote').textContent = text; };
    for (const [status,label] of Object.entries(lib.statuses)) list.add(new Option(label,status));

    let pending;
    function reset(resume = false) {
        if (resume !== true) pending = null;
        check.textContent = 'Сравнить списки';
        version++;
        box.replaceChildren();
        box.onchange = null;
        $('importTools').hidden = true;
        for (const button of $('importTools').children) {
            button.onclick = null;
            button.disabled = false;
        }
        apply.hidden = true;
        apply.onclick = null;
        check.disabled = false;
        note('');
    }

    toggle.onclick = () => {
        reset();
        panel.hidden = !panel.hidden;
        toggle.setAttribute('aria-expanded', String(!panel.hidden));
    };
    list.onchange = reset;
    chrome.storage.onChanged?.addListener((changes,area) => {
        if (area === 'local' && 'shiki_user' in changes && !panel.hidden) {
            reset();
            note('Аккаунт изменился. Сравните списки ещё раз.');
        }
    });

    async function request(message,current) {
        let reason = 'Нет ответа от расширения. Обновите вкладку Home.';
        for (let attempt = 0; attempt < 2 && current === version; attempt++) {
            let timer;
            try {
                const result = await Promise.race([
                    chrome.runtime.sendMessage(message),
                    new Promise(resolve => { timer = setTimeout(() => resolve({reason:'timeout'}),85000); })
                ]);
                if (result?.success && Array.isArray(result.items) && result.userId === message.owner) return result;
                if (result?.http) {
                    const hint = {401:'Войдите в Shikimori заново.',403:'Доступ запрещён.',429:'Подождите минуту и продолжите.'};
                    reason = 'HTTP ' + result.http + '. ' + (hint[result.http] || 'Ошибка ответа Shikimori.');
                    if (result.http === 401 || result.http === 429) break;
                } else if (result) {
                    reason = ({format:'Неожиданный формат ответа Shikimori.',params:'Некорректные параметры списка.',
                        timeout:'Время ожидания истекло.',account:'Аккаунт изменился. Войдите заново.',
                        network:'Не удалось связаться с Shikimori.'})[result.reason] || 'Ошибка фонового запроса.';
                    if (result.reason === 'account') break;
                }
                if (message.withTitles) break;
            } catch { reason = 'Связь с расширением потеряна. Обновите вкладку Home.'; }
            finally { clearTimeout(timer); }
        }
        throw new Error(reason);
    }

    async function collect(owner,status,records,current) {
        if (pending?.owner !== owner || pending.status !== status) {
            pending = {owner,status,page:1,items:new Map(),done:false,fromCache:false,withTitles:true};
        }
        const state = pending;
        while (!state.done) {
            note('Загружаю список · страница ' + state.page);
            state.stage = 'Список · страница ' + state.page;
            let page;
            try {
                page = await request({action:'get_shiki_watching_list',status,owner,importPage:state.page,withTitles:state.withTitles},current);
            } catch (error) {
                if (current !== version) return;
                if (!state.withTitles || state.page !== 1 || /HTTP (401|429)|Аккаунт/.test(error.message)) throw error;
                state.withTitles = false;
                state.firstError = error.message;
                continue;
            }
            if (current !== version) return;
            const before = state.items.size;
            for (const item of page.items) {
                const id = Number(item?.animeId);
                if (lib.valid(id)) state.items.set(id,item);
            }
            const repeated = page.more && before === state.items.size;
            if (repeated && state.withTitles) throw new Error('Shikimori повторил предыдущую страницу.');
            state.fromCache ||= page.fromCache;
            state.done = !page.more || repeated;
            state.page++;
        }
        const ids = [];
        for (const [id,item] of state.items) {
            if (records[id]) state.items.set(id,{animeId:id,russian:records[id].ru,name:records[id].en,kind:item.kind || records[id].kind,year:item.year});
            else if (!item.name && !item.russian) ids.push(id);
        }
        for (let i = 0; i < ids.length; i += 50) {
            state.stage = 'Названия · ' + i + ' из ' + ids.length;
            note('Загружаю названия · ' + i + ' из ' + ids.length);
            const batch = ids.slice(i,i+50);
            const reply = await request({action:'shiki_import_titles',owner,ids:batch},current);
            if (current !== version) return;
            for (const item of reply.items) if (batch.includes(item.animeId)) state.items.set(item.animeId,item);
        }
        pending = null;
        return {items:[...state.items.values()],fromCache:state.fromCache};
    }

    check.onclick = async () => {
        reset(true);
        const current = version;
        const status = list.value;
        check.disabled = true;
        note('Загружаю список…');
        try {
            const account = await chrome.runtime.sendMessage({action:'shiki_get_status'});
            if (current !== version) return;
            const owner = account?.user?.id;
            if (!account?.isLoggedIn || !owner) {
                note('Войдите в Shikimori через раздел «Библиотека» в окне расширения.');
                return;
            }
            const records = await lib.read();
            if (current !== version) return;
            const result = await collect(owner,status,records,current);
            if (current !== version) return;
            const rows = [], seen = new Set();
            let conflicts = 0, missing = 0;
            const fragment = document.createDocumentFragment();
            for (const item of result.items) {
                const id = Number(item?.animeId);
                if (!lib.valid(id) || seen.has(id)) continue;
                seen.add(id);
                const before = records[id]?.status || null;
                if (before === status) continue;
                if (!item.russian && !item.name || item.russian === 'Аниме' && !item.name) {
                    missing++;
                    continue;
                }
                const label = document.createElement('label');
                const input = document.createElement('input');
                input.type = 'checkbox';
                input.checked = !before;
                if (before) conflicts++;
                const meta = document.createElement('small');
                meta.textContent = before ? lib.statuses[before] + ' → ' + lib.statuses[status] : 'Новое';
                label.append(input, item.russian || item.name, meta);
                fragment.append(label);
                rows.push({input,item,before});
            }
            box.append(fragment);
            const prefix = result.fromCache ? 'Сохранённая копия списка. ' : '';
            const warning = missing ? ' Без названия пропущено — ' + missing + '.' : '';
            note(prefix + (rows.length ? 'Новых — ' + (rows.length - conflicts) + '. Другой статус — ' + conflicts + '.'
                : result.items.length ? 'Нет доступных изменений.' : 'Этот список пуст.') + warning);
            if (!rows.length) return;
            const selected = () => rows.filter(r => r.input.checked);
            const update = () => {
                const chosen = selected();
                const count = chosen.length;
                const hidden = chosen.filter(r => r.input.parentElement.hidden).length;
                apply.disabled = !count;
                apply.textContent = 'Сохранить выбранные · ' + count + (hidden ? ' (скрыто ' + hidden + ')' : '');
            };
            box.onchange = update;
            $('importTools').hidden = false;
            const show = $('showConflicts');
            show.hidden = !conflicts;
            show.textContent = 'Только расхождения · ' + conflicts;
            show.setAttribute('aria-pressed','false');
            show.onclick = () => {
                const only = show.getAttribute('aria-pressed') !== 'true';
                show.setAttribute('aria-pressed',String(only));
                for (const r of rows) r.input.parentElement.hidden = only && !r.before;
                box.scrollTop = 0;
                update();
            };
            $('onlyNew').onclick = () => {
                if (show.getAttribute('aria-pressed') === 'true') show.click();
                for (const r of rows) r.input.checked = !r.before;
                update();
            };
            $('selectNone').onclick = () => {
                for (const r of rows) r.input.checked = false;
                update();
            };
            update();
            apply.hidden = false;
            apply.onclick = async () => {
                const chosen = selected();
                if (!chosen.length || current !== version) return;
                apply.disabled = check.disabled = toggle.disabled = list.disabled = true;
                for (const button of $('importTools').children) button.disabled = true;
                for (const r of rows) r.input.disabled = true;
                try {
                    const count = await lib.importList(chosen,status,owner);
                    if (current !== version) return;
                    reset();
                    note('Сохранено на устройстве — ' + count + '.' + (count < chosen.length ?
                        ' Часть записей изменилась в другой вкладке. Сравните списки заново.' : ''));
                } catch {
                    reset();
                    note('Импорт не выполнен. Проверьте аккаунт и повторите сравнение.');
                } finally {
                    toggle.disabled = list.disabled = check.disabled = false;
                }
            };
        } catch (error) {
            if (current === version && pending) {
                check.textContent = 'Продолжить загрузку';
                const first = pending.page === 1 && pending.firstError && pending.firstError !== error.message ?
                    pending.firstError + ' Резервный запрос: ' : '';
                note(pending.stage + '. ' + first + error.message);
            } else if (current === version) note('Не удалось сравнить списки. Повторите попытку.');
        } finally {
            if (current === version) check.disabled = false;
        }
    };
})();
