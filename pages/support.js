// pages/support.js
// Форма на странице поддержки (ссылка из Chrome Web Store). Вопросы те же, что в настройках расширения:
// options/support-quiz.js и список сайтов modules/shared/sites.js сборка копирует рядом (.github/workflows/pages.yml).
// Сайт не знает, что было открыто у зрителя, поэтому ничего не подставляет; версии и сведений о работе тоже нет.

(() => {
    'use strict';

    const FEEDBACK_URL = 'https://animeplus-timings.ruscadred.workers.dev/v1/feedback';
    const ERRORS = {
        limit: 'Слишком много сообщений. Попробуйте через час.',
        busy: 'Сегодня пришло слишком много сообщений. Попробуйте завтра.',
        'bad message': 'Сообщение слишком короткое или слишком длинное.'
    };
    const Quiz = window.AgSupportQuiz;
    const $ = (id) => document.getElementById(id);
    const form = $('feedbackForm');

    const picked = (group) => {
        const input = form.querySelector(`input[name="${group}"]:checked`);
        return input ? input.value : '';
    };
    const chip = (group, value, label, note) => {
        const el = document.createElement('label');
        el.className = 'chip';
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = group;
        input.value = value;
        const text = document.createElement('span');
        text.textContent = label;
        if (note) {
            const small = document.createElement('small');
            small.textContent = note;
            text.append(small);
        }
        el.append(input, text);
        return el;
    };
    const option = (value, label = value) => {
        const el = document.createElement('option');
        el.value = value;
        el.textContent = label;
        return el;
    };

    $('quizTopics').replaceChildren(...Quiz.TOPICS.map(t => chip('quiz-topic', t.id, t.label, t.note)));
    $('quizPlayers').replaceChildren(...[...Quiz.PLAYERS, Quiz.UNKNOWN_PLAYER].map(p => chip('quiz-player', p, p)));
    $('quizSite').replaceChildren(option('', 'Выберите сайт'), ...(window.AgSites ? window.AgSites.list : []).map(s => option(s.name)), option(Quiz.OTHER_SITE));

    const answers = () => ({
        topic: picked('quiz-topic'),
        site: $('quizSite').value,
        title: $('quizTitle').value,
        episode: $('quizEpisode').value,
        player: picked('quiz-player'),
        text: $('feedbackMessage').value,
        private: $('feedbackPrivate').checked
    });
    const LABELS = { site: 'Сайт', title: 'Аниме', episode: 'Серия', player: 'Плеер' };
    const FIELD_OF = { site: 'quizSite', title: 'quizTitle', text: 'feedbackMessage' };
    const markMissing = (gaps) => {
        for (const el of form.querySelectorAll('.q-missing')) el.classList.remove('q-missing');
        for (const gap of gaps) {
            const el = form.querySelector(`[data-field="${gap}"]`) || form.querySelector(`.q[data-q="${gap}"]`);
            if (el) el.classList.add('q-missing');
        }
    };
    const refresh = () => {
        const a = answers();
        const topic = Quiz.byId(a.topic);
        const place = (topic && topic.place) || {};
        form.querySelector('.q[data-q="place"]').hidden = !Object.keys(place).length;
        for (const name of Object.keys(LABELS)) {
            const field = form.querySelector(`[data-field="${name}"]`);
            field.hidden = !(name in place);
            // Необязательное поле подписано, чтобы его не заполняли наугад
            field.querySelector('.q-label').textContent = LABELS[name] + (place[name] === false ? ' (если есть)' : '');
        }
        form.querySelector('.q[data-q="text"]').hidden = !topic;
        $('quizActions').hidden = !topic;
        $('quizTextTitle').textContent = topic && topic.kind === 'idea' ? 'Ваша идея' : 'Опишите, что случилось';
        $('feedbackMessage').placeholder = topic ? topic.hint : '';
        // Подсветка гаснет, как только ответ появился
        if (form.querySelector('.q-missing')) markMissing(Quiz.missing(a));
    };
    form.addEventListener('input', refresh);
    form.addEventListener('change', refresh);
    refresh();

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const result = $('feedbackResult');
        result.className = 'result';
        const gaps = Quiz.missing(answers());
        if (gaps.length) {
            markMissing(gaps);
            result.classList.add('error');
            result.textContent = gaps.length === 1 && gaps[0] === 'text'
                ? `Опишите, что случилось, хотя бы ${Quiz.MIN_TEXT} знаков.`
                : 'Заполните отмеченные поля: без них ошибку не найти.';
            const field = FIELD_OF[gaps[0]] ? $(FIELD_OF[gaps[0]]) : form.querySelector(`[data-field="${gaps[0]}"] input, .q[data-q="${gaps[0]}"] input`);
            if (field) {
                if (field.scrollIntoView) field.scrollIntoView({ block: 'center' });
                field.focus({ preventScroll: true });
            }
            return;
        }
        result.textContent = 'Отправляем...';
        $('feedbackSend').disabled = true;
        let error = 'Не удалось отправить. Попробуйте ещё раз чуть позже.';
        let sent = false;
        const { kind, message } = Quiz.compose(answers());
        try {
            const response = await fetch(FEEDBACK_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ kind, message, contact: $('feedbackContact').value, website: $('feedbackWebsite').value }),
                signal: AbortSignal.timeout(15000)
            });
            const data = await response.json().catch(() => ({}));
            sent = response.ok && data.ok === true;
            error = ERRORS[data.error] || error;
        } catch (err) { /* сеть: ответы остаются в форме */ }
        $('feedbackSend').disabled = false;
        // При ошибке ответы остаются в форме, чтобы не заполнять заново
        if (sent) {
            $('feedbackMessage').value = '';
            $('feedbackContact').value = '';
            $('feedbackPrivate').checked = false;
            markMissing([]);
            result.classList.add('ok');
            result.textContent = 'Спасибо, сообщение отправлено.';
        } else {
            result.classList.add('error');
            result.textContent = error;
        }
    });
})();
