// popup/guide-tour.js
// Экскурсия по окну расширения: полная при первом открытии, короткая после большого обновления. Задания лисы, которые отмечаются сами, и просьба об оценке

(async function () {
    'use strict';

    if(window.parent!==window && new URLSearchParams(location.search).get('panel')==='shiki')return;
    const { AgGuide, AgGuideFox } = window;
    const $ = (id) => document.getElementById(id);
    const HOLE_PAD = 4;
    const GAP = 12;
    const EDGE = 8;

    // page: раздел, который лиса открывает сама. since: номер экскурсии, в которой шаг появился или изменился —
    // прошедшим более раннюю лиса показывает именно такие. only: шаг только для полной (full) или только для новостей (fresh)
    const STEPS = [
        { pose: 'hello', title: 'Привет! Я лиса Anime+', text: 'За минуту покажу, где что лежит. Разделы буду открывать сама.', only: 'full' },
        { pose: 'wow', title: 'Anime+ обновился', text: 'Покажу только новое, это быстро.', only: 'fresh' },
        { page: 0, target: '.vsearch', pose: 'up', since: 17, title: 'Найти аниме', text: 'Напишите название, и откроется Anime+ Home: там каталог и все сайты, где есть этот тайтл. Логотип вверху ведёт туда же.' },
        { page: 0, target: '#shortcuts', pose: 'down', since: 17, title: 'Быстрые действия', text: 'Три любимые кнопки всегда под рукой. Поменять их можно значком справа.' },
        { page: 0, target: '.home-link', pose: 'up', since: 18, title: 'Дневник просмотра', text: 'Записываю, какие серии и когда вы досмотрели. Дневник открывается в Anime+ Home: нажмите на логотип.' },
        { page: 1, target: '.vfeatures', pose: 'wink', since: 17, title: 'Обзор', text: 'Не знаете, что посмотреть? Начните с подбора или случайного. Здесь же расписание, топ и музыка из серии.' },
        { page: 1, target: '#btnSchedule', pose: 'down', since: 18, only: 'fresh', title: 'Расписание', text: 'Вышедшее целиком аниме больше не пропадает: оно стоит в своём дне до начала нового сезона.' },
        { page: 1, target: '#btnClips', pose: 'party', since: 18, title: 'Мои клипы', text: 'В плеере есть кнопка «Клипы»: вырежьте отрезок или снимите кадр. Всё соберётся здесь, а моментом можно поделиться ссылкой.' },
        { page: 2, target: '#shiki-auth-box', pose: 'right', since: 17, title: 'Библиотека', text: 'Свои списки можно вести и без аккаунта, они хранятся на этом устройстве. А с Shikimori серии отмечаются сами.' },
        { page: 0, target: '#sitesToggle', pose: 'up', title: 'Сайты', text: 'Все сайты с аниме в одном списке. Нажмите на сайт, чтобы открыть его. В «Управлении» Anime+ можно выключить на любом из них.' },
        { page: 0, target: '#btnSettings', pose: 'up', since: 18, title: 'Всё под ваш вкус', text: 'За шестерёнкой оформление, озвучки и клавиши. Там же окна плеера панелью или окошком у кнопки и копия данных для другого компьютера.' },
        { page: 0, pose: 'right', since: 17, title: 'Я есть и на сайтах', text: 'Ищите меня в углу страницы. В моём меню расписание, топ, случайное аниме и оценка тайтла. Мешаю? Перетащите в другой угол.' },
        { page: 0, pose: 'party', title: 'Готово!', text: 'Теперь задания. Выполняйте в любом порядке, отмечу их сама.', only: 'full' },
        { page: 0, pose: 'party', title: 'Вот и всё новое', text: 'В плеере покажу кнопку «Клипы», а в его настройках теперь есть таймер сна. Приятного просмотра!', only: 'fresh' }
    ];

    $('supportFox').innerHTML = AgGuideFox.svg('wink');

    let state = await AgGuide.read();

    // ---------- Задания ----------
    const questCard = $('questCard');
    let questOpen = false;

    function renderQuest() {
        const { done, total, finished } = AgGuide.progress(state);
        questCard.hidden = state.questHidden || !state.tourDone;
        if (questCard.hidden) return;
        questCard.classList.toggle('open', questOpen);
        questCard.classList.toggle('finished', finished);
        $('questFox').innerHTML = AgGuideFox.svg(finished ? 'party' : 'calm');
        $('questTitle').textContent = finished ? 'Все задания выполнены!' : 'Задания лисы';
        $('questCount').textContent = `${done} из ${total}`;
        $('questToggle').setAttribute('aria-expanded', String(questOpen));
        $('questBar').style.width = `${Math.round(done / total * 100)}%`;
        $('questList').replaceChildren(...AgGuide.TASKS.map((task) => {
            const li = document.createElement('li');
            const isDone = state.tasks[task.id] === true;
            li.classList.toggle('done', isDone);
            const mark = document.createElement('span');
            mark.className = 'quest-mark';
            if (isDone) mark.innerHTML = window.AgUI.icon('check', 11);
            const text = document.createElement('span');
            const title = document.createElement('b');
            title.textContent = task.title;
            const hint = document.createElement('small');
            hint.textContent = task.hint;
            text.append(title, hint);
            li.append(mark, text);
            return li;
        }));
    }

    $('questToggle').addEventListener('click', () => {
        questOpen = !questOpen;
        renderQuest();
    });
    // ---------- Оценка ----------
    function renderRate() {
        $('rateCard').hidden = !AgGuide.ratingDue(state);
    }

    const openReviews = async () => {
        chrome.tabs.create({ url: AgGuide.REVIEW_URL });
        state = await AgGuide.patch({ rated: true });
        renderRate();
    };
    $('rateFox').innerHTML = AgGuideFox.svg('hello');
    $('rateGo').addEventListener('click', openReviews);
    $('btnRate').addEventListener('click', openReviews);
    $('rateLater').addEventListener('click', async () => {
        state = await AgGuide.patch(AgGuide.ratingLater(state));
        renderRate();
    });

    $('questClose').addEventListener('click', async () => {
        state = await AgGuide.patch({ questHidden: true });
        renderQuest();
    });

    // Задания из плеера и со страницы настроек выполняются вне этого окна
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes[AgGuide.KEY]) return;
        state = AgGuide.normalize(changes[AgGuide.KEY].newValue);
        renderQuest();
        renderRate();
    });

    // Токены хранит только фон; профиль записывается сразу после входа и удаляется при выходе
    const { shiki_user: account } = await chrome.storage.local.get(['shiki_user']);
    if (account) await AgGuide.mark('shiki');
    // Отсчёт дней до просьбы об оценке начинается с первого открытия окна или первой серии
    state = await AgGuide.patch({});
    renderQuest();
    renderRate();

    // ---------- Экскурсия ----------
    const tour = $('tour');
    const hole = $('tourHole');
    const bubble = $('tourBubble');
    let index = 0;
    let steps = [];
    const fresh = state.tourDone;

    const visible = (el) => !!el && el.offsetWidth > 0 && el.offsetHeight > 0;

    const openPage = (page) => {
        const tab = document.querySelector(`.vnav [data-page="${page}"]`);
        if (tab && tab.getAttribute('aria-pressed') !== 'true') tab.click();
    };

    function place(step) {
        const target = step.target ? document.querySelector(step.target) : null;
        const page = { w: document.documentElement.clientWidth, h: document.documentElement.clientHeight };
        hole.hidden = !target;
        const size = bubble.getBoundingClientRect();
        if (!target) {
            bubble.style.left = `${Math.round((page.w - size.width) / 2)}px`;
            bubble.style.top = `${Math.max(EDGE, Math.round((page.h - size.height) / 2))}px`;
            return;
        }
        target.scrollIntoView({ block: 'nearest' });
        const r = target.getBoundingClientRect();
        // Блок во всю ширину окна: рамка остаётся внутри, иначе её боковые стороны не видны
        const left = Math.max(HOLE_PAD, r.left - HOLE_PAD);
        hole.style.left = `${left}px`;
        hole.style.top = `${r.top - HOLE_PAD}px`;
        hole.style.width = `${Math.min(page.w - HOLE_PAD, r.right + HOLE_PAD) - left}px`;
        hole.style.height = `${r.height + HOLE_PAD * 2}px`;
        const below = r.bottom + GAP;
        const lowest = page.h - EDGE - size.height;
        const above = r.top - GAP - size.height;
        // Высокий блок занимает почти всё окно: тогда облачко ложится на его нижний край, а начало остаётся видно
        const top = below <= lowest ? below : above >= EDGE ? above : lowest;
        bubble.style.left = `${Math.round((page.w - size.width) / 2)}px`;
        bubble.style.top = `${Math.max(EDGE, Math.round(top))}px`;
    }

    function show() {
        const step = steps[index];
        const last = index === steps.length - 1;
        if (step.page !== undefined) openPage(step.page);
        $('tourFox').innerHTML = AgGuideFox.svg(step.pose);
        $('tourTitle').textContent = step.title;
        $('tourText').textContent = step.text;
        $('tourCount').textContent = `${index + 1} из ${steps.length}`;
        $('tourBar').style.width = `${Math.round((index + 1) / steps.length * 100)}%`;
        $('tourBack').hidden = index === 0;
        $('tourNext').textContent = !last ? 'Дальше' : fresh ? 'Понятно' : 'Показать задания';
        $('tourSkip').hidden = last;
        place(step);
        $('tourNext').focus({ preventScroll: true });
    }

    async function finish() {
        tour.hidden = true;
        document.documentElement.classList.remove('tour-open');
        openPage(0);
        state = await AgGuide.patch({ tourDone: true, tour: AgGuide.TOUR });
        questOpen = !fresh;
        renderQuest();
        renderRate();
        // Окно могло остаться прокрученным после шагов: без этого обещанные задания оказывались выше видимой части
        if (questOpen && !questCard.hidden) questCard.scrollIntoView({ block: 'start' });
    }

    $('tourNext').addEventListener('click', () => {
        if (index === steps.length - 1) return finish();
        index++;
        show();
    });
    $('tourBack').addEventListener('click', () => {
        index--;
        show();
    });
    $('tourSkip').addEventListener('click', finish);
    tour.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            finish();
        }
    });

    function start() {
        // Шаги с тем, чего сейчас нет в окне (например, расширение выключено), не показываем
        if ($('popupApp').classList.contains('ext-off')) return;
        document.documentElement.classList.add('tour-open');
        tour.hidden = false;
        // Разделы лиса открывает сама, поэтому до их открытия их содержимое ещё не видно
        const forViewer = (s) => (fresh
            ? s.only !== 'full' && (s.since ? s.since > state.tour : s.only === 'fresh')
            : s.only !== 'fresh');
        steps = STEPS.filter(s => forViewer(s) && (!s.target || s.page > 0 || visible(document.querySelector(s.target))));
        index = 0;
        show();
    }

    // Окно достраивается после загрузки списка из Shikimori: ждём, чтобы подсветка попала в нужное место
    if (state.tour < AgGuide.TOUR) setTimeout(start, 500);
})();
