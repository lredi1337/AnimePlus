// modules/player/frame/episode-end.js
// Конец серии в кадре плеера (content-player.js). Без блокировщика рекламы плееры показывают ролики до серии и посреди неё,
// и конец ролика выглядит как конец видео. Следующая серия и экран завершения тайтла нужны только после самой серии.

(function (root) {
    'use strict';

    // Плеер успевает убрать рекламный блок раньше, чем приходит конец ролика
    const AD_GRACE_MS = 3000;
    // Служебное видео Kodik сообщает конец, когда сама серия стоит в последних секундах
    const MAIN_END_SEC = 2;

    /** player — адаптер плеера (modules/player/adapters.js), minEpisodeSec — короче этого идёт реклама */
    function create({ player, minEpisodeSec, now = Date.now }) {
        let adSeenAt = -Infinity;

        /** Запоминает, что плеер показывает рекламу. Вызывать регулярно: в момент конца ролика блок рекламы бывает уже убран */
        const check = () => {
            let ad = 'none';
            try { ad = player.adState(player.video()); } catch (e) {}
            if (ad !== 'none') adSeenAt = now();
            return ad;
        };

        const atEnd = (v) => !!v && (v.ended || (v.duration >= minEpisodeSec && v.duration - v.currentTime <= MAIN_END_SEC));

        /** Видео v закончилось: это конец серии, а не рекламы */
        const isEpisodeEnd = (v) => {
            if (!v || !(v.duration >= minEpisodeSec)) return false;
            if (check() !== 'none' || now() - adSeenAt < AD_GRACE_MS) return false;
            // Реклама идёт в отдельном видео и бывает длиннее минуты: серия в это время стоит на своём месте
            const main = player.video();
            return !main || main === v || atEnd(main);
        };

        return { check, isEpisodeEnd, AD_GRACE_MS };
    }

    root.AgFrameEpisodeEnd = { create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
