// Личная библиотека Anime+. Пополняется с этих страниц, просмотром и списком Shikimori (modules/bg-library.js).
(() => {
    'use strict';
    const key = 'ag_library_v1';
    const statuses = Object.freeze({
        planned: 'Запланировано', watching: 'Смотрю', rewatching: 'Пересматриваю', completed: 'Просмотрено',
        on_hold: 'Отложено', dropped: 'Брошено'
    });
    const valid = id => Number.isSafeInteger(Number(id)) && Number(id) > 0;
    const ordered = records => Object.values(records).sort((a,b) => b.updatedAt - a.updatedAt);

    // Несколько вкладок и фон могут менять разные записи одновременно
    const locked = save => {
        const locks = globalThis.navigator?.locks;
        return locks ? locks.request(key,save) : save();
    };

    async function read() {
        const data = await chrome.storage.local.get([key]);
        const items = data[key];
        if (items == null) return {};
        if (typeof items !== 'object' || Array.isArray(items)) throw new Error('Invalid library');
        if (!Object.entries(items).every(([id,t]) => valid(id) && String(t?.id) === id &&
            typeof t.ru === 'string' && Object.hasOwn(statuses,t.status))) throw new Error('Invalid title');
        return items;
    }

    async function change(item, patch) {
        if (!valid(item.id)) throw new Error('Missing title ID');
        const id = Number(item.id);
        if (patch === null) return remove([id]);
        const save = async () => {
            const records = { ...await read() };
            const old = records[id];
            const status = patch.status ?? old?.status ?? 'planned';
            if (!Object.hasOwn(statuses,status)) throw new Error('Unknown list');
            records[id] = {
                id, ru: item.ru || item.russian || item.en || item.name || old?.ru || '',
                en: item.en || item.name || old?.en || '',
                poster:item.poster || old?.poster || '', year:item.year || old?.year || null,
                kind:item.kind || old?.kind || '',
                status, favorite: Boolean(patch.favorite ?? old?.favorite), updatedAt:Date.now()
            };
            await chrome.storage.local.set({[key]:records});
            return records;
        };
        const records = await locked(save);
        // Отправку в Shikimori решает фон (modules/bg-library.js): он знает, разрешил ли её зритель
        tell({action:'library_changed',ids:[id]});
        return records;
    }

    const tell = message => chrome.runtime?.sendMessage?.(message)?.catch?.(() => {});

    /** Убрать тайтлы. Из Shikimori их уберёт фон, он же хранит убранное для «Вернуть» */
    async function remove(ids) {
        const gone = [];
        const records = await locked(async () => {
            const all = { ...await read() };
            for (const id of ids) {
                if (!all[id]) continue;
                gone.push(all[id]);
                delete all[id];
            }
            if (gone.length) await chrome.storage.local.set({[key]:all});
            return all;
        });
        if (gone.length) tell({action:'library_removed',records:gone});
        return records;
    }

    /** Один статус сразу многим тайтлам */
    async function setStatus(ids,status) {
        if (!Object.hasOwn(statuses,status)) throw new Error('Unknown list');
        const changed = [];
        const records = await locked(async () => {
            const all = { ...await read() };
            for (const id of ids) {
                if (!all[id] || all[id].status === status) continue;
                const { started, check, ...record } = all[id];
                all[id] = { ...record, status, updatedAt:Date.now() };
                changed.push(Number(id));
            }
            if (changed.length) await chrome.storage.local.set({[key]:all});
            return all;
        });
        if (changed.length) tell({action:'library_changed',ids:changed});
        return records;
    }

    // Применяем только показанные в предпросмотре изменения одним сохранением.
    async function importList(rows, status, owner) {
        if (!Object.hasOwn(statuses, status)) throw new Error('Unknown list');
        const save = async () => {
            const records = { ...await read() };
            const account = await chrome.runtime.sendMessage({action:'shiki_get_status'});
            if (!owner || !account?.isLoggedIn || account.user?.id !== owner) throw new Error('Account changed');
            let count = 0;
            for (const { item, before } of rows) {
                const id = Number(item.animeId);
                const old = records[id];
                if (!valid(id) || (old?.status || null) !== before || old?.status === status) continue;
                const ru = item.russian || item.name;
                if (!ru) continue;
                records[id] = old ? { ...old, kind:item.kind || old.kind || '', year:old.year || item.year || null, status, updatedAt:Date.now() } : {
                    id, ru, en:item.name || '', poster:item.poster || '', year:item.year || null,
                    kind:item.kind || '',
                    status, favorite:false, updatedAt:Date.now()
                };
                count++;
            }
            if (count) await chrome.storage.local.set({[key]:records});
            return count;
        };
        return locked(save);
    }

    async function fillFormats(items) {
        const save = async () => {
            const records = await read();
            let changed = false;
            for (const {id,kind} of items) {
                const row = records[id];
                if (!row || row.kind || !kind) continue;
                row.kind = kind;
                changed = true;
            }
            if (changed) await chrome.storage.local.set({[key]:records});
        };
        return locked(save);
    }

    // Старая версия могла записать несколько серий с одинаковым временем.
    // При равенстве оставляем пригодную для продолжения позицию.
    function latestProgress(id,positions) {
        if (!valid(id)) return null;
        const cutoff = Date.now() - 30 * 86400000;
        let latest = null;
        for (const [key,value] of Object.entries(positions || {})) {
            if (!key.startsWith(id + '#') || !(value?.ts > cutoff)) continue;
            if (!latest || value.ts > latest[1].ts ||
                (value.ts === latest[1].ts && value.position > 0 && !(latest[1].position > 0))) {
                latest = [key,value];
            }
        }
        return latest;
    }

    globalThis.AgLibrary = { key, statuses, valid, ordered, read, locked, change, remove, setStatus, importList, fillFormats, latestProgress };
})();
