// modules/player/frame/snapshot.js
// Скриншот кадра в плеере: уходит в «Мои клипы» вместе с таймингом, как клип. В «Загрузки» сам не скачивается.

(function (root) {
    'use strict';

    const NOTE_MS = 3000;

    /** save({data, time}) — отдать кадр фону (PNG в base64), note(text, ms) — надпись в плеере */
    function create({ save, note }) {
        const grab = (video) => {
            const canvas = document.createElement('canvas');
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
            const url = canvas.toDataURL('image/png');
            const data = url.slice(url.indexOf(',') + 1);
            if (!url.startsWith('data:image/png') || !data) throw new Error('empty');
            return data;
        };

        return {
            async take(video) {
                if (!video || !video.videoWidth) {
                    note('Дождитесь начала серии', NOTE_MS);
                    return false;
                }
                const time = video.currentTime;
                let data;
                try {
                    data = grab(video);
                } catch (e) {
                    note('Этот плеер не даёт снять кадр', NOTE_MS);
                    return false;
                }
                let result;
                try {
                    result = await save({ data, time });
                } catch (e) {}
                if (!result || !result.success) {
                    note('Не получилось сохранить скриншот', NOTE_MS);
                    return false;
                }
                note(result.place === 'waiting' ? 'Скриншот сохранён. Откройте «Мои клипы», чтобы выбрать, где хранить'
                    : 'Скриншот сохранён в «Моих клипах»', NOTE_MS);
                return true;
            }
        };
    }

    root.AgFrameSnapshot = { create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
