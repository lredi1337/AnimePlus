// Личная библиотека Anime+ хранится отдельно от кэша и списков Shikimori.
(() => {
    'use strict';
    const key = 'ag_library_v1';
    const statuses = Object.freeze({
        planned: 'Запланировано', watching: 'Смотрю', completed: 'Просмотрено',
        on_hold: 'Отложено', dropped: 'Брошено'
    });
    const valid = id => Number.isSafeInteger(Number(id)) && Number(id) > 0;
    const ordered = records => Object.values(records).sort((a,b) => b.updatedAt - a.updatedAt);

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
        const save = async () => {
            const records = { ...await read() };
            if (patch === null) delete records[id];
            else {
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
            }
            await chrome.storage.local.set({[key]:records});
            return records;
        };
        // Несколько вкладок Home могут менять разные записи одновременно.
        return navigator.locks ? navigator.locks.request(key, save) : save();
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
        return navigator.locks ? navigator.locks.request(key, save) : save();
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
        return navigator.locks ? navigator.locks.request(key,save) : save();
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

    window.AgLibrary = { key, statuses, valid, ordered, read, change, importList, fillFormats, latestProgress };
})();
