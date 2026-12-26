// home/diary.js
// Страница «Дневник просмотра»: счётчики, серии за 30 дней и дни с тайтлами. Записи ведёт фон (modules/shared/diary.js).

(async function () {
    'use strict';

    const D = window.AgDiary;
    const $ = (id) => document.getElementById(id);
    const PAGE_DAYS = 14;
    // Удаление без отмены: второе нажатие подтверждает, через несколько секунд кнопка возвращается
    const CONFIRM_MS = 4000;
    let diary = D.clean();
    let shown = PAGE_DAYS;

    const el = (tag, cls, text) => {
        const node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text != null) node.textContent = text;
        return node;
    };
    const plural = (n, one, few, many) => {
        const tail = n % 100, last = n % 10;
        if (tail > 10 && tail < 20) return many;
        return last === 1 ? one : last > 1 && last < 5 ? few : many;
    };
    const episodes = (n) => `${n} ${plural(n, 'серия', 'серии', 'серий')}`;
    const duration = (seconds) => {
        const minutes = Math.round(seconds / 60);
        const hours = Math.floor(minutes / 60);
        return [hours && `${hours} ч`, minutes % 60 && `${minutes % 60} мин`].filter(Boolean).join(' ');
    };
    const date = (ts, options) => new Date(ts).toLocaleDateString('ru-RU', options);
    const dayName = (day) => {
        const today = new Date().setHours(0, 0, 0, 0);
        const yesterday = new Date(today);
        yesterday.setDate(yesterday.getDate() - 1);
        if (day === today) return 'Сегодня';
        if (day === yesterday.getTime()) return 'Вчера';
        const year = new Date(day).getFullYear() === new Date(today).getFullYear() ? {} : { year: 'numeric' };
        return date(day, { day: 'numeric', month: 'long', ...year });
    };

    function link(node, href) {
        if (!href) return node;
        node.href = href;
        node.target = '_blank';
        node.rel = 'noopener';
        return node;
    }

    function entry(group) {
        const t = group.title;
        const name = t.russian || t.name;
        const href = t.url || (t.id ? `home.html?anime=${t.id}#library` : '');
        const row = el('article', 'entry');
        let hue = 0;
        for (const ch of name) hue = (hue * 31 + ch.codePointAt(0)) % 360;
        row.style.setProperty('--hue', hue);

        const cover = link(el('a', 'cover'), href);
        cover.tabIndex = -1;
        cover.setAttribute('aria-hidden', 'true');
        cover.dataset.letter = name.trim().charAt(0).toUpperCase();
        if (t.poster) {
            const img = el('img');
            img.alt = '';
            img.loading = 'lazy';
            img.referrerPolicy = 'no-referrer';
            img.onerror = () => img.remove();
            img.src = t.poster;
            cover.append(img);
        }

        const about = el('div', 'about');
        const title = link(el('a', 'name'), href);
        title.append(el('b', '', name));
        const site = t.url ? window.AgSites?.byUrl(t.url)?.name : '';
        const time = new Date(group.last).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
        about.append(title, el('small', 'eps', D.episodeText(group.episodes)), el('small', 'when', [time, site].filter(Boolean).join(' · ')));

        const remove = el('button', 'remove', '×');
        remove.type = 'button';
        remove.title = 'Убрать из дневника';
        remove.setAttribute('aria-label', `Убрать из дневника: ${name}`);
        let armed = null;
        remove.onclick = () => {
            if (!armed) {
                remove.textContent = 'Убрать?';
                remove.classList.add('is-armed');
                armed = setTimeout(() => { armed = null; remove.textContent = '×'; remove.classList.remove('is-armed'); }, CONFIRM_MS);
                return;
            }
            clearTimeout(armed);
            remove.disabled = true;
            chrome.runtime.sendMessage({ action: 'diary_remove', key: group.key, stamps: group.stamps });
        };

        row.append(cover, about, remove);
        return row;
    }

    function renderDays() {
        const days = D.byDay(diary);
        $('days').replaceChildren(...days.slice(0, shown).map((day) => {
            const section = el('section', 'day');
            section.dataset.num = new Date(day.day).getDate();
            section.dataset.month = date(day.day, { month: 'short' }).replace('.', '');
            const head = el('h2', '', dayName(day.day));
            head.append(el('small', '', [episodes(day.count), duration(day.seconds)].filter(Boolean).join(' · ')));
            const list = el('div', 'entries');
            list.append(...day.groups.map(entry));
            section.append(head, list);
            return section;
        }));
        $('more').hidden = days.length <= shown;
    }

    function renderOverview() {
        const s = D.stats(diary);
        $('overview').hidden = !s.total;
        $('empty').hidden = !!s.total;
        if (!s.total) { $('summary').textContent = ''; return; }
        for (const name of ['week', 'month', 'total', 'streak']) $(name).textContent = s[name];
        const first = Math.min(...diary.log.map(r => r.ts));
        $('summary').textContent = [`Ведётся с ${date(first, { day: 'numeric', month: 'long', year: 'numeric' })}`,
            s.seconds && `${duration(s.seconds)} за просмотром`].filter(Boolean).join(' · ');

        const max = Math.max(1, ...s.last30.map(d => d.count));
        // Подписан только самый насыщенный из свежих дней, остальные числа — по наведению
        const peak = s.last30.map(d => d.count).lastIndexOf(max);
        $('chart').replaceChildren(...s.last30.map((d, i) => {
            const bar = el('span', 'bar');
            bar.dataset.tip = `${date(d.day, { day: 'numeric', month: 'short' })}: ${d.count ? episodes(d.count) : 'нет серий'}`;
            bar.style.setProperty('--h', (d.count / max).toFixed(3));
            const fill = el('i', d.count ? '' : 'none');
            if (i === peak) fill.dataset.label = d.count;
            bar.append(fill);
            return bar;
        }));
        $('chart').setAttribute('aria-label', `Серии по дням за 30 дней, всего ${s.month}. Подробно по дням — в списке ниже`);
        $('from').textContent = date(s.last30[0].day, { day: 'numeric', month: 'long' });
    }

    function render() {
        renderOverview();
        renderDays();
    }

    async function load() {
        const data = await chrome.storage.local.get([D.KEY]);
        diary = D.clean(data[D.KEY]);
        render();
    }

    $('more').onclick = () => { shown += PAGE_DAYS; renderDays(); };
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes[D.KEY]) load();
    });
    await window.AgSites?.ready;
    await load();
})();
