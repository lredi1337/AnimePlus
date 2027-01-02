(() => {
    'use strict';
    const { AgSites, AgGuideFox, AgPick, AgUI, AgLibrary, AgLibrarySync } = window;
    const $ = selector => document.querySelector(selector);
    const local = window.chrome?.storage?.local;
    const hiddenKey = 'ag_home_hidden_v1';
    const keys = ['ag_watch_history', 'ag_shared_progress', 'ag_settings', hiddenKey];
    let recent = [], hiddenIds = [], profileKey = '', positions = {};
    const normalize = s => String(s || '').toLowerCase().replaceAll('ё','е').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
    const title = t => t.ru || t.russian || t.en || t.name;
    const fox = AgGuideFox.svg('hello');
    let catalog = [], results = [], shown = 0, settings = {}, request = 0;
    let library = {}, selected, filter = 'all', revisionLibrary = 0, readFailed = false;
    const onShelf = () => location.hash === '#library';
    const lists = {all:'Все', favorite:'Избранное', ...AgLibrary.statuses};
    const withNames = t => ({...t, names:[normalize(t.ru),normalize(t.en)]});
    const formats = {all:'Все форматы',tv:'Сериалы',movie:'Фильмы',ova:'OVA',special:'Спешлы',ona:'ONA',other:'Другие',unknown:'Без формата'};
    const badges = {tv:'Сериал',movie:'Фильм',ova:'OVA',special:'Спешл',ona:'ONA'};
    let format = 'all';
    function formatOf(record) {
        const kind = String(record.kind || catalog.byId?.get(record.id)?.kind || '').toLowerCase();
        if (!kind) return 'unknown';
        if (kind === 'tv_special') return 'special';
        if (kind.startsWith('tv_')) return 'tv';
        return Object.hasOwn(badges,kind) ? kind : 'other';
    }
    const label = (button,text,count) => {
        const number = document.createElement('small');
        number.textContent = count;
        button.replaceChildren(text + ' ',number);
    };
    for (const key of Object.keys(formats)) {
        const button = document.createElement('button');
        button.dataset.format = key;
        button.onclick = () => { format = key; search(); };
        $('#formats').append(button);
    }
    let index;
    function shelfIndex() {
        if (index?.library === library && index.catalog === catalog) return index;
        const groups = Object.fromEntries(Object.keys(lists).map(key => [key,{items:[],counts:{}}]));
        const unknown = [], extra = [];
        for (const row of AgLibrary.ordered(library)) {
            const known = catalog.byId?.get(row.id);
            const item = known || withNames(row);
            const kind = formatOf(row);
            if (!known) extra.push(item);
            if (kind === 'unknown') unknown.push(row.id);
            for (const key of ['all',row.status,...(row.favorite ? ['favorite'] : [])]) {
                const group = groups[key];
                group.items.push(item);
                group.counts[kind] = (group.counts[kind] || 0) + 1;
            }
        }
        index = {library,catalog,groups,unknown,extra};
        return index;
    }
    // Рейтинг, жанры, годы: из каталога подбора, а чего там нет — из Shikimori через фон
    const infoKey = 'ag_title_info_v1', viewKey = 'ag_home_shelf_v1';
    let titleInfo = {}, myScores = {}, infoRunning = false, infoFailed = false;
    const infoOf = id => {
        const known = catalog.byId?.get(Number(id));
        if (!known) return titleInfo[id];
        known.genreTexts ||= [...known.genres].map(g => catalog.genreNames[g]).filter(Boolean);
        return {score:known.score,eps:known.eps,year:known.year,genres:known.genreTexts};
    };
    const yearOf = t => Number(t.year || library[t.id]?.year || infoOf(t.id)?.year) || 0;
    const byName = new Intl.Collator('ru',{numeric:true,sensitivity:'base'});
    // dir — направление при первом выборе, names — подписи кнопки: [по убыванию, по возрастанию]
    const sorts = {
        recent:{label:'По дате изменения',dir:-1,names:['Сначала новые','Сначала старые'],value:t => library[t.id].updatedAt},
        name:{label:'По названию',dir:1,names:['Я → А','А → Я']},
        year:{label:'По году выхода',dir:-1,names:['Сначала новые','Сначала старые'],value:yearOf},
        score:{label:'По рейтингу Shikimori',dir:-1,names:['Сначала высокий','Сначала низкий'],value:t => infoOf(t.id)?.score},
        mine:{label:'По моей оценке',dir:-1,names:['Сначала высокая','Сначала низкая'],value:t => myScores[t.id]},
        eps:{label:'По числу серий',dir:-1,names:['Сначала длинные','Сначала короткие'],value:t => infoOf(t.id)?.eps},
        favorite:{label:'По избранному',dir:-1,names:['Избранное сверху','Избранное внизу'],value:t => library[t.id].favorite ? 2 : 1}
    };
    const view = {sort:'recent',dirs:{}};
    const direction = () => view.dirs[view.sort] || sorts[view.sort].dir;
    for (const [value,{label}] of Object.entries(sorts)) $('#sortShelf').add(new Option(label,value));
    function sorted(list) {
        const {value} = sorts[view.sort], dir = direction();
        if (!value) return [...list].sort((a,b) => dir * byName.compare(title(a),title(b)));
        // Неизвестное всегда в конце, в какую бы сторону ни сортировали
        const keyed = list.map(t => [t,Number(value(t)) || 0]);
        return keyed.sort((a,b) => !a[1] || !b[1] ? Number(!a[1]) - Number(!b[1]) : dir * (a[1] - b[1])).map(([t]) => t);
    }
    function paintSort() {
        $('#sortShelf').value = view.sort;
        const down = direction() < 0, text = sorts[view.sort].names[down ? 0 : 1];
        $('#sortDir').classList.toggle('is-up',!down);
        $('#sortDir').title = text + '. Нажмите, чтобы перевернуть';
        $('#sortDir').setAttribute('aria-label',text + '. Перевернуть порядок');
    }
    function setSort(sort,dir) {
        view.sort = sort;
        if (dir) view.dirs[sort] = dir;
        paintSort();
        local?.set({[viewKey]:view})?.catch?.(() => {});
        search({keepPage:true});
    }

    // Жанры: 1 — только с ним, -1 — без него
    const genres = new Map();
    let allGenres = false;
    const limits = ['yearFrom','yearTo','minScore','myScore'];
    const limit = id => $('#' + id).value;
    const extraCount = () => genres.size + Number(!!(limit('yearFrom') || limit('yearTo'))) + Number(!!limit('minScore')) + Number(!!limit('myScore'));
    function passes(t) {
        const info = infoOf(t.id);
        for (const [name,want] of genres) if ((want > 0) !== !!info?.genres?.includes(name)) return false;
        const from = Number(limit('yearFrom')), to = Number(limit('yearTo')), year = yearOf(t);
        if (from && !(year >= from) || to && !(year && year <= to)) return false;
        const min = Number(limit('minScore')), score = info?.score || 0;
        if (min > 0 && score < min || min < 0 && !(score && score < -min)) return false;
        const mine = limit('myScore'), own = myScores[t.id] || 0;
        if (mine === 'none') return !own;
        return !mine || own >= Number(mine) && own <= (mine === '1' ? 4 : Number(mine) + 1);
    }
    function clearExtra() {
        genres.clear();
        for (const id of limits) $('#' + id).value = '';
    }
    function paintFilters() {
        const n = extraCount() + Number(format !== 'all'), open = $('#filterToggle').getAttribute('aria-expanded') === 'true';
        $('#filterToggle').textContent = 'Фильтры' + (n ? ' · ' + n : '');
        $('#filterToggle').classList.toggle('is-on',n > 0);
        $('#extraFilters').hidden = !open || !onShelf();
        if ($('#extraFilters').hidden) return;
        const total = {}, here = {};
        for (const t of shelfIndex().groups.all.items) for (const g of infoOf(t.id)?.genres || []) total[g] = (total[g] || 0) + 1;
        for (const t of results) for (const g of infoOf(t.id)?.genres || []) here[g] = (here[g] || 0) + 1;
        const names = Object.keys(total).sort((a,b) => total[b] - total[a] || byName.compare(a,b));
        const visible = allGenres ? names : names.filter((g,i) => i < 12 || genres.has(g));
        const focused = document.activeElement?.dataset?.genre;
        $('#genreList').replaceChildren(...visible.map(name => {
            const button = document.createElement('button'), want = genres.get(name) || 0;
            button.dataset.genre = name;
            button.dataset.want = want;
            button.textContent = (want < 0 ? 'без: ' : '') + name + (want < 0 ? '' : ' · ' + (here[name] || 0));
            button.setAttribute('aria-pressed',want < 0 ? 'mixed' : String(want > 0));
            button.disabled = !want && !here[name];
            button.onclick = () => {
                if (!want) genres.set(name,1);
                else if (want > 0) genres.set(name,-1);
                else genres.delete(name);
                search();
            };
            return button;
        }));
        if (names.length > 12) {
            const more = document.createElement('button');
            more.id = 'moreGenres';
            more.textContent = allGenres ? 'Свернуть' : 'Все жанры · ' + names.length;
            more.onclick = () => { allGenres = !allGenres; paintFilters(); };
            $('#genreList').append(more);
        }
        if (focused) [...$('#genreList').children].find(b => b.dataset.genre === focused)?.focus();
    }
    $('#filterToggle').onclick = () => {
        const open = $('#filterToggle').getAttribute('aria-expanded') !== 'true';
        $('#filterToggle').setAttribute('aria-expanded',String(open));
        paintFilters();
    };
    for (const id of limits) $('#' + id).oninput = () => search();
    $('#sortShelf').onchange = e => setSort((e?.target || $('#sortShelf')).value);
    $('#sortDir').onclick = () => setSort(view.sort,-direction());
    paintSort();

    async function loadRatings() {
        if (infoRunning || infoFailed || !onShelf() || !catalog.length) return;
        const wanted = Object.keys(library).filter(id => !catalog.byId?.has(Number(id)) && !(Date.now() - titleInfo[id]?.ts < 30 * 86400000)).map(Number);
        if (!wanted.length) return;
        infoRunning = true;
        try {
            for (let i=0;i<wanted.length;i+=50) {
                $('#infoNote').textContent = 'Загружаем рейтинги и жанры · ' + i + ' из ' + wanted.length;
                const reply = await chrome.runtime.sendMessage({action:'library_info',ids:wanted.slice(i,i+50)});
                if (!reply?.success) throw new Error('No info');
                titleInfo = (await local.get([infoKey]))[infoKey] || {};
                if (onShelf()) search({keepPage:true});
            }
            $('#infoNote').textContent = '';
        } catch {
            // Повторим при следующем открытии страницы
            infoFailed = true;
            $('#infoNote').textContent = 'Shikimori не ответил: рейтинги и жанры есть не у всех тайтлов.';
        } finally { infoRunning = false; }
    }
    async function loadView() {
        const data = await local?.get([infoKey,viewKey,AgLibrarySync.KEY]).catch(() => null) || {};
        titleInfo = data[infoKey] || {};
        myScores = data[AgLibrarySync.KEY]?.scores || {};
        const saved = data[viewKey];
        if (Object.hasOwn(sorts,saved?.sort || '')) {
            view.sort = saved.sort;
            for (const [key,dir] of Object.entries(saved.dirs || {})) if (Object.hasOwn(sorts,key) && Math.abs(dir) === 1) view.dirs[key] = dir;
        }
        paintSort();
    }
    const missingFormats = () => shelfIndex().unknown;
    $('#getFormats').onclick = async () => {
        const ids = missingFormats();
        const button = $('#getFormats'), note = $('#formatNote');
        button.disabled = true;
        const found = [];
        let failed = false;
        try {
            for (let i=0;i<ids.length;i+=50) {
                note.textContent = 'Shikimori · ' + i + ' из ' + ids.length;
                const reply = await chrome.runtime.sendMessage({action:'library_formats',ids:ids.slice(i,i+50)});
                if (!reply?.success || !Array.isArray(reply.items)) { failed = true; break; }
                found.push(...reply.items);
            }
        } catch { failed = true; }
        try {
            await AgLibrary.fillFormats(found);
            await loadLibrary();
            note.textContent = failed ? 'Загрузка прервалась. Повторите для оставшихся тайтлов.' :
                'Shikimori не вернул формат для части тайтлов.';
        } catch { note.textContent = 'Не удалось сохранить форматы.'; }
        finally {
            button.disabled = false;
            $('#formatTools').hidden = !missingFormats().length;
        }
    };
    for (const [value,label] of Object.entries(AgLibrary.statuses)) $('#status').add(new Option(label,value));
    for (const [key,label] of Object.entries(lists)) {
        const button = document.createElement('button');
        button.dataset.list = key;
        button.textContent = label;
        button.onclick = () => { filter = key; search(); };
        $('#filters').append(button);
    }

    function controls() {
        if (!selected) return;
        for (const row of document.querySelectorAll('#parts button')) {
            const status = library[row.dataset.id]?.status;
            row.querySelector('small').textContent = AgLibrary.statuses[status] || '';
            row.setAttribute('aria-current',String(Number(row.dataset.id) === Number(selected.id)));
        }
        const saved = library[selected.id];
        $('#controls').hidden = !AgLibrary.valid(selected.id) || readFailed;
        $('#save').hidden = !!saved;
        $('#status').hidden = $('#remove').hidden = !saved;
        $('#status').value = saved?.status || 'planned';
        $('#favorite').textContent = saved?.favorite ? '♥' : '♡';
        $('#favorite').setAttribute('aria-pressed', String(!!saved?.favorite));
    }

    async function loadLibrary() {
        const rev = ++revisionLibrary;
        try {
            const records = await AgLibrary.read();
            if (rev !== revisionLibrary) return;
            library = {...records};
            readFailed = false;
        } catch {
            if (rev !== revisionLibrary) return;
            readFailed = true;
        }
        controls();
        refreshLabels();
        recommend();
        if (onShelf()) search({keepPage:true});
    }

    async function save(patch) {
        const item = selected;
        const fields = $('#controls').querySelectorAll('button,select');
        fields.forEach(el => { el.disabled = true; });
        try {
            const records = await AgLibrary.change(item,patch);
            ++revisionLibrary;
            library = records;
            refreshLabels();
            recommend();
            if (selected === item) $('#notice').textContent = patch ?
                'Сохранено · ' + AgLibrary.statuses[records[item.id].status] : 'Убрано из библиотеки';
            if (onShelf()) search({keepPage:true});
        } catch {
            if (selected === item) $('#notice').textContent = 'Не удалось сохранить. Попробуйте ещё раз.';
        } finally {
            fields.forEach(el => { el.disabled = false; });
            controls();
        }
    }
    $('#save').onclick = () => save({status:'planned'});
    $('#status').onchange = e => save({status:e.target.value});
    $('#favorite').onclick = () => save({favorite:!library[selected.id]?.favorite});
    async function confirmRemoval(what,many) {
        const out = await AgLibrarySync.sendsOut().catch(() => false);
        return window.confirm(out ? 'Убрать ' + what + ' из библиотеки и из вашего списка Shikimori? Оценка и просмотренные серии там тоже удалятся. Вернуть можно в течение суток.' :
            'Убрать ' + what + ' из библиотеки? История сохранится. Если ' + (many ? 'эти тайтлы есть' : 'тайтл есть') + ' в Shikimori, там ничего не изменится.');
    }
    $('#remove').onclick = async () => {
        const item = selected;
        if (await confirmRemoval('«' + title(item) + '»') && selected === item) save(null);
    };

    // Чистка библиотеки: нажатие отмечает тайтл, с Shift — все подряд от прошлого нажатия
    const picked = new Set();
    let picking = false, lastPicked = null;
    for (const [value,label] of Object.entries(AgLibrary.statuses)) $('#pickStatus').add(new Option(label,value));
    function markPicked() {
        const active = picking && onShelf();
        for (const id of picked) if (!library[id]) picked.delete(id);
        $('#catalog').classList.toggle('is-picking',active);
        for (const node of $('#catalog').children) {
            if (active) node.setAttribute('aria-pressed',String(picked.has(Number(node.dataset.id))));
            else node.removeAttribute('aria-pressed');
        }
        $('#pickMany').disabled = readFailed;
        $('#pickMany').setAttribute('aria-pressed',String(active));
        $('#pickBar').hidden = !active;
        if (!active) return;
        const here = results.filter(t => picked.has(Number(t.id))).length;
        const away = picked.size - here;
        $('#pickCount').textContent = 'Выбрано: ' + picked.size + (away ? ' (в других списках: ' + away + ')' : '');
        const all = results.length > 0 && here === results.length;
        $('#pickAll').textContent = all ? 'Снять выделение' : 'Выбрать все в списке · ' + results.length;
        $('#pickAll').disabled = !results.length;
        $('#pickStatus').disabled = $('#pickRemove').disabled = !picked.size;
    }
    function setPicking(on) {
        picking = on;
        lastPicked = null;
        picked.clear();
        markPicked();
    }
    $('#pickMany').onclick = () => setPicking(!picking);
    $('#pickDone').onclick = () => setPicking(false);
    $('#pickAll').onclick = () => {
        const all = results.every(t => picked.has(Number(t.id)));
        for (const t of results) picked[all ? 'delete' : 'add'](Number(t.id));
        markPicked();
    };
    $('#catalog').addEventListener('click',e => {
        const node = picking && onShelf() && e.target.closest('[data-id]');
        if (!node) return;
        e.preventDefault();
        e.stopPropagation();
        const id = Number(node.dataset.id), on = !picked.has(id);
        const ids = results.map(t => Number(t.id));
        const from = e.shiftKey ? ids.indexOf(lastPicked) : -1, to = ids.indexOf(id);
        for (const one of from < 0 ? [id] : ids.slice(Math.min(from,to),Math.max(from,to)+1)) picked[on ? 'add' : 'delete'](one);
        lastPicked = id;
        markPicked();
    },true);
    async function changePicked(run) {
        try {
            const records = await run([...picked]);
            ++revisionLibrary;
            library = records;
            picked.clear();
            recommend();
            search({keepPage:true});
        } catch { $('#pickCount').textContent = 'Не удалось сохранить. Попробуйте ещё раз.'; }
    }
    $('#pickStatus').onchange = e => {
        const status = e.target.value;
        e.target.value = '';
        if (status && picked.size) changePicked(ids => AgLibrary.setStatus(ids,status));
    };
    $('#pickRemove').onclick = async () => {
        const n = picked.size;
        if (await confirmRemoval(n + ' ' + AgLibrarySync.plural(n,'тайтл','тайтла','тайтлов'),true)) changePicked(ids => AgLibrary.remove(ids));
    };
    for (const node of document.querySelectorAll('[data-icon]')) node.innerHTML = AgUI.icon(node.dataset.icon, 21);

    function siteFor(url) {
        if (!/^https:\/\//i.test(url)) return null;
        const site = AgSites.byUrl(url);
        return site && AgSites.isEnabled(settings, site.id) ? site : null;
    }

    // Адрес постера: полный или путь внутри хранилища Shikimori
    function posterUrl(item) {
        if (/^https:\/\//i.test(item?.poster)) return item.poster;
        return /^\d+\//.test(item?.poster) ? 'https://shikimori.io/uploads/poster/animes/' + item.poster : '';
    }
    // Для раскладок стилей (modules/looks/home.css): постер фоном и свой оттенок тайтла, как у «Случайного»
    function tint(node, item) {
        const url = posterUrl(item);
        if (url) node.style.setProperty('--cover','url(' + JSON.stringify(url) + ')');
        else node.style.removeProperty('--cover');
        if (Number(item?.id) > 0) node.style.setProperty('--h',String(Number(item.id) * 47 % 360));
        else node.style.removeProperty('--h');
    }

    // Заголовки говорят языком стиля. «Классический» и «Плитки» — обычные
    const WORDS = {
        cinema: {recent:'Недавние сеансы',personal:'Советуем посмотреть',popular:'Сейчас популярно'},
        magazine: {recent:'В прошлых выпусках',personal:'Выбор редакции',popular:'Популярное у читателей'},
        manga: {recent:'Прошлые главы',personal:'Вам понравится',popular:'Популярное'},
        arcade: {recent:'Сохранения',personal:'Бонусный уровень',popular:'Таблица рекордов'}
    };
    const word = (key, common) => WORDS[document.documentElement.dataset.look]?.[key] || common;
    function speak() {
        $('#recent h2').textContent = word('recent','Недавно смотрели');
        $('#personal h2').textContent = word('personal','Для вас');
        if ($('#catalog').hasAttribute('data-ranked')) $('#title').textContent = word('popular','Популярное');
    }
    document.addEventListener('ag-look',speak);

    function poster(box, item) {
        if (!item.poster) return;
        const img = document.createElement('img');
        img.alt = '';
        img.referrerPolicy = 'no-referrer';
        img.loading = 'lazy';
        img.onerror = () => img.remove();
        const url = posterUrl(item);
        if (!url) return;
        img.src = url;
        img.onload = () => box.querySelector('svg')?.remove();
        box.append(img);
    }

    function tile(item, detail) {
        const direct = siteFor(item.url);
        const node = document.createElement(direct ? 'a' : 'button');
        if (direct) {
            node.href = item.url;
            node.target = '_blank';
            node.rel = 'noopener';
        } else node.onclick = () => choose(item);
        node.className = 'tile';
        if (Number(item.id) > 0) node.style.setProperty('--h',String(Number(item.id) * 47 % 360));
        node.title = title(item);
        const cover = document.createElement('span');
        cover.className = 'cover';
        cover.innerHTML = fox;
        poster(cover, item);
        const formatName = badges[formatOf(item)];
        if (formatName && !onShelf()) {
            const badge = document.createElement('span');
            badge.className = 'format-label';
            badge.textContent = formatName;
            cover.append(badge);
        }
        const label = document.createElement('b');
        label.textContent = title(item);
        const meta = document.createElement('small');
        meta.textContent = detail || [item.year, Number(item.score) > 0 && '★ ' + Number(item.score).toFixed(2)].filter(Boolean).join('  ·  ');
        node.append(cover, label, meta);
        return node;
    }

    function updateResume() {
        const resume = $('#resume');
        resume.hidden = true;
        resume.removeAttribute('href');
        if (!selected?.id) return;
        const previous = recent.find(t => Number(t.id) === Number(selected.id) && siteFor(t.url));
        if (!previous) return;
        resume.href = previous.url;
        resume.textContent = ['Продолжить на ' + siteFor(previous.url).name,progress(previous,positions)].filter(Boolean).join(' · ');
        resume.hidden = false;
    }

    const franchise = $('#franchise');
    const parts = $('#parts');
    const partsNote = $('#partsNote');
    const kinds = new Map([['tv сериал','tv'],['сериал','tv'],['фильм','movie'],
        ['спецвыпуск','special'],['tv спецвыпуск','tv_special']]);
    let loadingParts = false;
    async function loadParts() {
        if (!franchise.open || loadingParts || parts.childElementCount) return;
        const token = request, id = Number(selected.id);
        loadingParts = true;
        partsNote.textContent = 'Ищу связанные тайтлы…';
        try {
            const reply = await chrome.runtime.sendMessage({action:'get_franchise',id});
            if (token !== request) return;
            if (!reply || reply.reason || !Object.hasOwn(reply,'franchise')) throw new Error();
            const nodes = new Map([[id,selected]]);
            for (const n of reply.franchise?.nodes || []) {
                if (!Number.isSafeInteger(n.id) || n.id <= 0 || nodes.has(n.id) || !n.name) continue;
                const kind = String(n.kind || '').trim().toLowerCase();
                const known = catalog.byId?.get(n.id) || results.find(t => t.id === n.id) || library[n.id];
                nodes.set(n.id,{id:n.id,ru:known?.ru || n.name,en:known?.en,
                    year:known?.year || n.year,kind:known?.kind || kinds.get(kind) || kind,
                    poster:known?.poster || reply.posters?.[n.id],eps:known?.eps,score:known?.score,
                    studio:known?.studio,genres:known?.genres});
            }
            if (nodes.size === 1) {
                partsNote.textContent = 'Других частей в Shikimori не найдено.';
                return;
            }
            const ordered = [...nodes.values()].sort((a,b) =>
                (a.year || 9999)-(b.year || 9999) || a.id-b.id);
            partsNote.textContent = 'По году выхода';
            franchise.querySelector('span').textContent = ' · ' + ordered.length;
            for (const item of ordered) {
                const row = document.createElement('button');
                row.dataset.id = item.id;
                const name = document.createElement('span');
                name.textContent = title(item);
                const meta = document.createElement('span');
                meta.textContent = [item.year,badges[formatOf(item)]].filter(Boolean).join(' · ');
                row.append(name,meta,document.createElement('small'));
                row.onclick = () => {
                    if (Number(selected.id) !== Number(item.id)) choose(item,true);
                    franchise.open = false;
                    franchise.querySelector('summary').focus({preventScroll:true});
                    $('dialog').scrollTop = 0;
                };
                parts.append(row);
            }
            controls();
        } catch {
            if (token !== request) return;
            partsNote.textContent = 'Не удалось загрузить список. ';
            const retry = document.createElement('button');
            retry.textContent = 'Повторить';
            retry.onclick = loadParts;
            partsNote.append(retry);
        } finally {
            if (token === request) loadingParts = false;
        }
    }
    franchise.ontoggle = loadParts;

    const dialog = $('dialog');
    const viewer = window.AgShotViewer.create('home');
    dialog.append(viewer.node);
    const infoCache = new Map();
    const releaseNames = {released:'Вышло',ongoing:'Выходит',anons:'Анонс'};
    function metadata(item,anime = {}) {
        const kind = anime.kindLabel || badges[formatOf(item)];
        const episodes = anime.episodes || item.eps;
        const episodeLabel = anime.aired && episodes > anime.aired && anime.status === 'ongoing'
            ? anime.aired + ' из ' + episodes + ' эп.' : episodes && episodes + ' эп.';
        const score = Number(anime.score || item.score);
        $('#release').textContent = [kind,anime.year || item.year,releaseNames[anime.status]].filter(Boolean).join(' · ');
        const original = anime.name || item.en;
        $('#original').textContent = original && original !== title(item) ? original : '';
        $('#facts').textContent = [score > 0 && '★ ' + score,episodeLabel,anime.duration > 0 && anime.duration+' мин',
            anime.studio || item.studio].filter(Boolean).join('  ·  ');
        const genres = anime.genres?.length ? anime.genres :
            [...(item.genres || [])].map(g => catalog.genreNames?.[g]).filter(Boolean);
        $('#genres').replaceChildren(...genres.slice(0,4).map(label=>{
            const tag = document.createElement('span');
            tag.textContent = label;
            return tag;
        }));
    }
    function gallery(list) {
        const shots = (Array.isArray(list) ? list : []).filter(s=>s && /^https:\/\//i.test(s.full || s.thumb) &&
            (!s.thumb || /^https:\/\//i.test(s.thumb)));
        $('#frames').hidden = !shots.length;
        $('#frameCount').textContent = shots.length;
        $('#stills').replaceChildren(...shots.slice(0,4).map((shot,i)=>{
            const button = document.createElement('button');
            button.type = 'button';
            button.setAttribute('aria-label','Открыть кадр '+(i+1)+' из '+shots.length);
            const img = document.createElement('img');
            img.alt = '';
            img.referrerPolicy = 'no-referrer';
            img.onerror = () => {
                if (shot.full && img.getAttribute('src') !== shot.full) img.src = shot.full;
                else { img.remove(); button.textContent = 'Кадр '+(i+1); }
            };
            img.src = shot.thumb || shot.full;
            button.append(img);
            if (i === 3 && shots.length > 4) button.dataset.extra = '+'+(shots.length-4);
            button.onclick = ()=>viewer.open(shots,i,button);
            return button;
        }));
    }
    function expandText(open) {
        $('#description').classList.toggle('folded',!open);
        $('#readMore').setAttribute('aria-expanded',String(open));
        $('#readMore').textContent = open ? 'Свернуть' : 'Читать полностью';
    }
    $('#readMore').onclick = ()=>expandText($('#description').classList.contains('folded'));
    function measureDescription() {
        const text = $('#description');
        if (text.classList.contains('folded')) $('#readMore').hidden = text.scrollHeight <= text.clientHeight;
    }
    if (window.ResizeObserver) new ResizeObserver(measureDescription).observe($('#description'));
    async function loadInfo(item,token) {
        const id = Number(item.id);
        const state = $('#infoState');
        state.hidden = !AgLibrary.valid(id);
        if (state.hidden) return;
        state.textContent = 'Загружаю описание и кадры…';
        try {
            let cached = infoCache.get(id);
            if (!cached || cached.until < Date.now()) {
                cached = {until:Date.now()+300000,promise:chrome.runtime.sendMessage({
                    action:'get_anime_card',id,deferFranchise:true
                })};
                if (infoCache.size >= 32) infoCache.delete(infoCache.keys().next().value);
                infoCache.set(id,cached);
            }
            const {anime} = await cached.promise;
            if (Number(anime?.id) !== id) throw new Error('Missing title details');
            if (token !== request) return;
            metadata(item,anime);
            if (anime.poster && !$('#artwork img')) poster($('#artwork'),anime);
            gallery(anime.screenshots);
            $('#description').textContent = anime.description || '';
            $('#synopsis').hidden = !anime.description;
            expandText(false);
            measureDescription();
            state.hidden = !!(anime.description || !$('#frames').hidden);
            state.textContent = state.hidden ? '' : 'На Shikimori пока нет описания и кадров.';
        } catch {
            infoCache.delete(id);
            if (token !== request) return;
            state.textContent = 'Не удалось загрузить подробности. ';
            const retry = document.createElement('button');
            retry.textContent = 'Повторить';
            retry.onclick = ()=>loadInfo(item,token);
            state.append(retry);
        }
    }
    dialog.addEventListener('close',()=>{
        if (dialog.open) return;
        request++;
        if (viewer.isOpen()) viewer.node.querySelector('.home__viewer-close').click();
    });
    // Сайты не ответили: это не «тайтла нет»
    function sitesFailed(box,item) {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.textContent = 'Повторить';
        retry.onclick = () => choose(item,true);
        box.replaceChildren('Сайты не ответили. Проверьте интернет. ',retry);
    }
    async function choose(item,keepParts = false) {
        const token = ++request;
        if (!keepParts) {
            franchise.open = false;
            franchise.hidden = !AgLibrary.valid(item.id);
            franchise.querySelector('span').textContent = '';
            parts.replaceChildren();
            partsNote.replaceChildren();
            loadingParts = false;
        }
        selected = item;
        updateResume();
        $('#notice').textContent = readFailed ? 'Библиотека недоступна' : '';
        controls();
        $('#artwork').innerHTML = fox;
        poster($('#artwork'),item);
        tint(dialog,item);
        metadata(item);
        gallery([]);
        $('#synopsis').hidden = true;
        $('#description').textContent = '';
        const box = $('#sources');
        $('#name').textContent = title(item);
        box.textContent = 'Ищу на включённых сайтах…';
        if (!dialog.open) dialog.showModal();
        dialog.scrollTop = 0;
        loadInfo(item,token);
        const siteIds = AgSites.searchable().filter(site => AgSites.isEnabled(settings, site.id)).map(site => site.id);
        if (!siteIds.length) {
            box.textContent = 'Включите расширение и хотя бы один сайт в настройках.';
            return;
        }
        try {
            const response = await chrome.runtime.sendMessage({
                action: 'resolve_all_sites', siteIds,
                titles: [item.en || item.name, item.ru || item.russian].filter(Boolean),
                shikimoriId: item.id
            });
            if (token !== request) return;
            box.replaceChildren();
            for (const result of response?.results || []) {
                const site = siteFor(result.url);
                if (!site || !siteIds.includes(site.id)) continue;
                const link = document.createElement('a');
                link.href = result.url;
                link.target = '_blank';
                link.rel = 'noopener';
                link.textContent = site.name + ' ↗';
                box.append(link);
            }
            if (box.childElementCount) return;
            if (!response?.results?.length || response.results.some(r => r.timedOut)) sitesFailed(box,item);
            else box.textContent = 'На включённых сайтах тайтл не найден.';
        } catch {
            if (token === request) sitesFailed(box,item);
        }
    }

    async function setHidden(id) {
        try {
            const next = id ? [...new Set([...hiddenIds,id])] : [];
            await local.set({[hiddenKey]:next});
            hiddenIds = next;
            recommend();
        } catch {
            $('#personalNote').textContent = 'Не удалось сохранить изменения.';
        }
    }
    $('#restore').onclick = () => setHidden(null);
    let picks = [], offset = 0;
    $('#basedOn').onchange = $('#pickKind').onchange = () => recommend();
    $('#nextPicks').onclick = () => {
        offset = offset+6 < picks.length ? offset+6 : 0;
        paintPicks();
    };
    function recommend() {
        if (!catalog.length || onShelf() || $('#start').hidden) return;
        const source = $('#basedOn').value, kind = $('#pickKind').value;
        const signature = JSON.stringify([source,kind,recent.map(t => t.id),hiddenIds,
            Object.values(library).map(t => [t.id,t.status,t.favorite,t.updatedAt])]);
        if (signature === profileKey) return;
        profileKey = signature;
        picks = AgPick.personal(catalog,library,recent,hiddenIds,36,{source,kind});
        offset = 0;
        $('#personal').hidden = !picks.length && !hiddenIds.length && source === 'all' && !kind;
        $('#restore').hidden = !hiddenIds.length;
        paintPicks();
    }
    function paintPicks() {
        $('#nextPicks').hidden = picks.length <= 6;
        $('#nextPicks').textContent = offset+6 >= picks.length ? 'К первым вариантам' : 'Другие варианты';
        $('#personalNote').textContent = picks.length ? '' : 'Нет совпадений. Попробуйте другой формат или источник рекомендаций.';
        $('#personal .grid').replaceChildren(...picks.slice(offset,offset+6).map(({item,source}) => {
            const group = document.createElement('div');
            group.className = 'suggestion';
            const hide = document.createElement('button');
            hide.className = 'hide-title';
            hide.title = 'Не интересно';
            hide.setAttribute('aria-label','Не предлагать «' + title(item) + '»');
            hide.textContent = '×';
            hide.onclick = () => setHidden(item.id);
            group.append(tile(item,'Похоже на «' + title(source) + '»'),hide);
            return group;
        }));
    }

    function progress(item, all) {
        if (!item.id) return '';
        const latest = AgLibrary.latestProgress(item.id,all);
        if (!latest || !(latest[1].position > 0)) return '';
        const sec = Math.floor(latest[1].position);
        return 'Серия ' + latest[0].split('#')[1] + '  ·  ' + Math.floor(sec/60) + ':' + String(sec%60).padStart(2,'0');
    }

    function refreshLabels() {
        for (const label of document.querySelectorAll('#catalog [data-list-id]')) {
            label.textContent = AgLibrary.statuses[library[label.dataset.listId]?.status] || '';
        }
        for (const button of document.querySelectorAll('[data-history-index]')) {
            const item = recent[Number(button.dataset.historyIndex)];
            if (!item) continue;
            const saved = library[item.id];
            button.textContent = !AgLibrary.valid(item.id) ? 'Найти в каталоге' :
                saved ? '✓ ' + AgLibrary.statuses[saved.status] : '+ В библиотеку';
            button.setAttribute('aria-label',button.textContent + ' · ' + title(item));
        }
    }

    function historyAction(button,item,index) {
        button.dataset.historyIndex = index;
        button.onclick = () => {
            if (AgLibrary.valid(item.id)) {
                choose(catalog.byId?.get(Number(item.id)) || library[item.id] || item);
            } else {
                $('input').value = title(item).slice(0,120);
                search();
                $('input').focus();
            }
        };
    }

    let revision = 0;
    async function refresh() {
        const token = ++revision;
        const data = await local?.get(keys).catch(() => ({})) || {};
        if (token !== revision) return;
        settings = data.ag_settings || {};
        const history = Array.isArray(data.ag_watch_history) ? data.ag_watch_history.filter(t => t && title(t)) : [];
        positions = data.ag_shared_progress || {};
        recent = history;
        updateResume();
        hiddenIds = Array.isArray(data[hiddenKey]) ? data[hiddenKey] : [];
        recommend();
        const last = history[0];
        const site = last && siteFor(last.url);
        $('#eyebrow').textContent = last ? 'Последний просмотр' : 'Подбор по вкусу';
        const heading = $('#start h1');
        heading.textContent = last ? title(last) : 'Что посмотреть?';
        heading.title = heading.textContent;
        const length = heading.textContent.length;
        heading.dataset.length = length > 70 ? 'extended' : length > 32 ? 'long' : 'short';
        $('#meta').textContent = last ? [site?.name, progress(last, positions)].filter(Boolean).join('  ·  ') :
            'Ответьте на несколько вопросов, и лиса подберёт аниме.';
        $('#art').innerHTML = fox;
        if (last) poster($('#art'), last);
        tint($('.hero'), last);
        const action = $('#action');
        action.textContent = last ? (site ? 'Продолжить' : 'Выбрать сайт') : 'Пройти тест';
        action.href = last ? (site ? last.url : '#sources') : '../pick/pick.html';
        action.target = site ? '_blank' : '_self';
        action.rel = 'noopener';
        action.onclick = last && !site ? event => { event.preventDefault(); choose(last); } : null;
        $('#recent').hidden = history.length < 2;
        $('#lastLibrary').hidden = !last;
        if (last) historyAction($('#lastLibrary'),last,0);
        const more = $('#historyMore');
        more.hidden = history.length <= 5;
        more.onclick = () => {
            more.setAttribute('aria-expanded', String(more.getAttribute('aria-expanded') !== 'true'));
            renderHistory();
        };
        renderHistory();
    }

    function renderHistory() {
        const more = $('#historyMore');
        const expanded = more.getAttribute('aria-expanded') === 'true';
        more.textContent = expanded ? 'Свернуть историю' : 'Вся история';
        $('#recent .grid').replaceChildren(...recent.slice(1,expanded ? undefined : 5).map((t,i) => {
            const wrap = document.createElement('div');
            const button = document.createElement('button');
            button.className = 'history-library';
            historyAction(button,t,i+1);
            tint(wrap,t);
            wrap.append(tile(t,progress(t,positions) || siteFor(t.url)?.name || 'Выбрать сайт'),button);
            return wrap;
        }));
        refreshLabels();
    }

    const cardSignatures = new WeakMap();
    function resultTile(item,previous) {
        const saved = onShelf() && library[item.id];
        if (!saved) {
            const node = tile(item);
            const label = document.createElement('span');
            label.dataset.listId = item.id;
            label.textContent = AgLibrary.statuses[library[item.id]?.status] || '';
            node.querySelector('small').append(label);
            return node;
        }
        // По чему сортируем, то и видно на карточке. Сериал и «Просмотрено» — обычный случай, их не подписываем
        const info = infoOf(item.id);
        const extra = view.sort === 'score' ? info?.score > 0 && '★ ' + Number(info.score).toFixed(2) :
            view.sort === 'mine' ? myScores[item.id] && 'Моя ' + myScores[item.id] :
                view.sort === 'eps' ? info?.eps > 0 && info.eps + ' сер.' : '';
        const detail = [extra,formatOf(saved) !== 'tv' && badges[formatOf(saved)],yearOf(item),
            !['completed',filter].includes(saved.status) && AgLibrary.statuses[saved.status]].filter(Boolean).join(' · ');
        const text = (saved.favorite ? '♥  ' : '') + detail;
        const signature = JSON.stringify([item.ru,item.en,item.poster,item.year,text]);
        if (previous && cardSignatures.get(previous) === signature) return previous;
        const node = tile(item,text);
        node.dataset.id = item.id;
        cardSignatures.set(node,signature);
        return node;
    }

    function updateVisible(count) {
        const grid = $('#catalog');
        const old = new Map([...grid.children].map(node => [node.dataset.id,node]));
        const nodes = results.slice(0,count).map(item => resultTile(item,old.get(String(item.id))));
        const keep = new Set(nodes);
        for (const node of old.values()) if (!keep.has(node)) node.remove();
        let cursor = grid.firstElementChild;
        for (const node of nodes) {
            if (node === cursor) cursor = cursor.nextElementSibling;
            else grid.insertBefore(node,cursor);
        }
        shown = nodes.length;
        updatePaging();
    }

    function more(count = 12) {
        const batch = results.slice(shown, shown + count);
        $('#catalog').append(...batch.map(item => resultTile(item)));
        shown += batch.length;
        updatePaging();
    }

    function updatePaging() {
        const remaining = results.length - shown;
        $('#more').hidden = remaining <= 0;
        $('#more').textContent = 'Показать ещё ' + Math.min(12,remaining);
        $('#shownCount').textContent = results.length > 12 ? 'Показано ' + shown + ' из ' + results.length : '';
        $('#toTop').hidden = shown <= 12;
        markPicked();
    }
    $('#clearFilters').onclick = () => {
        format = 'all';
        clearExtra();
        $('input').value = '';
        search();
        $('input').focus();
    };
    $('#toTop').onclick = () => {
        $('input').focus({preventScroll:true});
        window.scrollTo(0,0);
    };

    let searchTimer, searchVersion = 0;
    function expandSearch(q, version) {
        const localMatches = results;
        const query = $('input').value.trim().slice(0,120);
        searchTimer = setTimeout(async () => {
            $('#title').textContent = 'Ищу сезоны в Shikimori…';
            try {
                const reply = await chrome.runtime.sendMessage({action:'home_search',query});
                if (version !== searchVersion || onShelf()) return;
                if (!reply?.success || !Array.isArray(reply.items)) throw new Error('Search unavailable');
                const merged = new Map(localMatches.map(t => [t.id,t]));
                for (const t of reply.items) if (!merged.has(t.id)) merged.set(t.id,withNames(t));
                const rank = t => t.names.includes(q) ? 0 :
                    t.names.some(n => n.startsWith(q + ' ') && /^(?:\d+|[ivx]+|сезон \d+)(?: |$)/.test(n.slice(q.length+1))) ? 1 :
                    t.names.some(n => n.startsWith(q)) ? 2 : 3;
                results = [...merged.values()].sort((a,b) => rank(a)-rank(b) ||
                    (rank(a) === 1 ? Number(a.year || 9999)-Number(b.year || 9999) || a.id-b.id : 0));
                $('#title').textContent = results.length ? 'Найдено · ' + results.length : 'Совпадений нет';
                const count = Math.max(12,shown);
                shown = 0;
                $('#catalog').replaceChildren();
                more(count);
            } catch {
                if (version === searchVersion && !onShelf()) {
                    $('#title').textContent = 'Shikimori недоступен · локально найдено ' + localMatches.length;
                }
            }
        },400);
    }

    function search({keepPage = false} = {}) {
        clearTimeout(searchTimer);
        searchVersion++;
        const q = normalize($('input').value);
        const shelf = onShelf();
        const retain = shelf && keepPage && shown > 0;
        const count = retain ? Math.max(12,shown) : 12;
        const y = retain ? window.scrollY : 0;
        $('#start').hidden = !!q || shelf;
        // Номера мест есть только у «Популярного»: у поиска и библиотеки порядок другой
        $('#catalog').toggleAttribute('data-ranked',!q && !shelf);
        if (!shelf && !q) recommend();
        $('#library').hidden = !shelf;
        const extra = shelf && extraCount() > 0;
        const narrowed = !!q || format !== 'all' || extra;
        $('#clearFilters').hidden = !shelf || !narrowed;
        $('#shelf').setAttribute('aria-current', shelf ? 'page' : 'false');
        $('input').placeholder = shelf ? 'Найти в библиотеке' : 'Найти аниме';
        $('input').setAttribute('aria-label',$('input').placeholder);
        let pool = catalog;
        if (shelf) {
            const {groups,unknown} = shelfIndex();
            const fits = extra ? new Set(groups.all.items.filter(passes)) : null;
            for (const button of $('#filters').children) {
                const k = button.dataset.list;
                button.setAttribute('aria-pressed',String(k === filter));
                const total = groups[k].items.length;
                // Пустые списки не показываем
                button.hidden = k !== 'all' && k !== filter && !total;
                label(button,lists[k],fits ? groups[k].items.filter(t => fits.has(t)).length : total);
            }
            let {items,counts} = groups[filter];
            if (fits) {
                items = items.filter(t => fits.has(t));
                counts = {};
                for (const t of items) counts[formatOf(library[t.id])] = (counts[formatOf(library[t.id])] || 0) + 1;
            }
            for (const button of $('#formats').children) {
                const key = button.dataset.format;
                button.hidden = key !== 'all' && !counts[key] && key !== format;
                button.setAttribute('aria-pressed',String(key === format));
                label(button,formats[key],key === 'all' ? items.length : counts[key] || 0);
            }
            const missing = unknown.length;
            if (!$('#getFormats').disabled) {
                $('#formatTools').hidden = !missing;
                $('#getFormats').textContent = 'Уточнить форматы в Shikimori · ' + missing;
            }
            pool = format === 'all' ? items : items.filter(t => formatOf(library[t.id]) === format);
        }
        if (!shelf && q) pool = catalog.concat(shelfIndex().extra);
        results = q ? pool.filter(t => t.names.some(s => s.includes(q)))
            .sort((a,b) => Number(b.names.some(s => s.startsWith(q))) - Number(a.names.some(s => s.startsWith(q)))) : pool;
        if (shelf) {
            results = sorted(results);
            $('#shelfCount').textContent = shelfIndex().groups.all.items.length || '';
            $('#title').textContent = readFailed ? 'Не удалось загрузить библиотеку' : results.length ? 'Найдено · ' + results.length :
                q ? 'Совпадений нет' : extra ? 'Под эти фильтры ничего не подходит' : format !== 'all' ? 'В этом списке нет тайтлов выбранного формата' :
                    filter === 'all' ? 'Начните смотреть аниме, и оно появится здесь само. Или добавьте из каталога кнопкой «В библиотеку»' : 'В этом списке пока пусто';
        } else $('#title').textContent = !q ? word('popular','Популярное') : results.length ? 'Найдено в каталоге · ' + results.length : 'В каталоге ничего не найдено';
        // В библиотеке заголовок списка нужен, только когда что-то отобрано или показать нечего
        $('.results-head').hidden = shelf && !narrowed && results.length > 0;
        if (!shelf && q.length >= 2) expandSearch(q,searchVersion);
        if (shelf && $('#catalog').firstElementChild?.dataset.id) updateVisible(count);
        else {
            shown = 0;
            $('#catalog').replaceChildren();
            more(count);
        }
        paintFilters();
        if (shelf) loadRatings();
        if (retain && window.scrollY !== y) window.scrollTo(0,y);
    }

    // Карточка по ссылке: ?anime=ID или названия со страницы сайта (name, year, kind), ID по ним узнаёт фон.
    // Не получилось — обычный поиск по q
    async function openRequested(params) {
        let id = Number(params.get('anime'));
        const names = params.getAll('name').slice(0,6).map(n => n.slice(0,200));
        if (!id && !names.length) return;
        const known = () => catalog.byId?.get(id) || library[id] || recent.find(t => Number(t.id) === id);
        if (!known()) $('#title').textContent = 'Открываю карточку…';
        let item;
        try {
            if (!id) {
                const reply = await chrome.runtime.sendMessage({action:'resolve_shikimori_id',titles:names,
                    year:params.get('year') || '',kind:params.get('kind') || ''});
                id = Number(reply?.id);
            }
            if (AgLibrary.valid(id)) item = known() || await fetchCard(id);
        } catch {}
        // Пока ждали, зритель сам начал искать или открыл другую карточку
        if ($('input').value || dialog.open) return;
        if (!item) $('input').value = (params.get('q') || '').slice(0,120);
        search();
        if (item) choose(item);
    }
    // Тайтла нет ни в каталоге, ни у зрителя: название и постер берём из Shikimori
    async function fetchCard(id) {
        const reply = await chrome.runtime.sendMessage({action:'get_anime_card',id,deferFranchise:true});
        const anime = reply?.anime;
        if (Number(anime?.id) !== id || !(anime.russian || anime.name)) return null;
        infoCache.set(id,{until:Date.now()+300000,promise:Promise.resolve(reply)});
        return {id,ru:anime.russian,en:anime.name,year:anime.year,kind:anime.kind,
            poster:anime.poster,score:anime.score,eps:anime.episodes};
    }

    $('#more').onclick = () => more();
    speak();
    AgSites.ready.then(async () => {
        await Promise.all([refresh(),loadView(),loadLibrary()]);
        const params = new URLSearchParams(location.search);
        // Ссылка на карточку не заполняет поиск: q нужен ей только на случай неудачи
        $('input').value = params.has('anime') || params.has('name') ? '' : (params.get('q') || '').slice(0,120);
        $('input').oninput = () => search();
        window.addEventListener('hashchange', () => {
            $('input').value = '';
            filter = 'all';
            format = 'all';
            picking = false;
            picked.clear();
            clearExtra();
            search();
        });
        window.chrome?.storage?.onChanged?.addListener((changes, area) => {
            if (area === 'local' && keys.some(k => k in changes)) refresh();
            if (area === 'local' && AgLibrary.key in changes) loadLibrary();
            const scores = area === 'local' && changes[AgLibrarySync.KEY]?.newValue?.scores;
            if (scores && JSON.stringify(scores) !== JSON.stringify(myScores)) {
                myScores = scores;
                if (onShelf()) search({keepPage:true});
            }
        });
        try {
            const data = await fetch('../pick/catalog.json').then(r => r.json());
            catalog = AgPick.unpack(data).sort((a,b) => b.viewers - a.viewers);
            for (const t of catalog) t.names = [normalize(t.ru), normalize(t.en)];
        } catch {
            catalog = [];
        }
        search();
        if (!catalog.length && !onShelf()) $('#title').textContent = 'Не удалось загрузить каталог';
        await openRequested(params);
    });
})();
