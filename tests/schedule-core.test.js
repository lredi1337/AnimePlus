// Ядро расписания (modules/shared/schedule-core.js): неделя Пн–Вс, память о вышедших сериях, фильтры, китайское аниме
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadInContext } = require('./helpers');

const { AgSchedule: S } = loadInContext(['modules/shared/schedule-core.js'], { Date });
const plain = (v) => JSON.parse(JSON.stringify(v));
const DAY = 864e5;
// Среда, полдень по местному времени
const NOW = new Date(2026, 10, 18, 12, 0).getTime();
const MONDAY = new Date(2026, 10, 16).getTime();
const item = (id, ep, at) => ({ next_episode: ep, next_episode_at: new Date(at).toISOString(), anime: { id } });

test('неделя начинается в понедельник и для воскресенья тоже', () => {
    assert.equal(S.weekStart(NOW), MONDAY);
    assert.equal(S.weekStart(new Date(2026, 10, 22, 23, 59).getTime()), MONDAY);
    assert.equal(S.weekStart(new Date(2026, 10, 16, 0, 0).getTime()), MONDAY);
});

test('вышедшая серия остаётся в своём дне, когда календарь переключился на следующую', () => {
    const friday = MONDAY + 4 * DAY + 20 * 36e5;
    // Понедельник: календарь показывает 7-ю серию на пятницу
    let seen = S.remember({}, [item(1, 7, friday)], MONDAY + 36e5);
    // Суббота: серия вышла, календарь отдаёт уже 8-ю на следующую пятницу
    const saturday = MONDAY + 5 * DAY + 36e5;
    seen = S.remember(seen, [item(1, 8, friday + 7 * DAY)], saturday);
    const week = plain(S.weekEntries(seen, saturday));
    assert.deepEqual(week.map(e => [e.id, e.ep, e.day]), [[1, 7, 4]], '7-я серия по-прежнему в пятнице, 8-я уйдёт на следующую неделю');
});

test('первое знакомство посреди недели: уже вышедшая серия восстанавливается по недельному шагу', () => {
    const nextMonday = MONDAY + 7 * DAY + 18 * 36e5;
    const seen = S.remember({}, [item(1, 8, nextMonday), item(2, 1, nextMonday)], NOW);
    const week = plain(S.weekEntries(seen, NOW));
    assert.deepEqual(week.map(e => [e.id, e.ep, e.day]), [[1, 7, 0]], 'прошлая серия стоит в понедельнике; у премьеры прошлой серии нет');
    assert.equal(seen[1].find(e => e.ep === 7).guess, true);
});

test('догадка не появляется для серии, которая по шагу ещё не вышла, и заменяется настоящими данными', () => {
    const friday = MONDAY + 4 * DAY;
    // Следующая серия через две недели: прошлая по шагу была бы в эту пятницу, но она ещё впереди
    assert.deepEqual(plain(S.weekEntries(S.remember({}, [item(1, 5, friday + 7 * DAY)], NOW), NOW)), []);
    const guessed = S.remember({}, [item(1, 8, MONDAY + 7 * DAY)], NOW);
    const fixed = S.remember(guessed, [item(1, 7, MONDAY + 2 * 36e5)], NOW);
    const entry = fixed[1].find(e => e.ep === 7);
    assert.equal(entry.at, MONDAY + 2 * 36e5);
    assert.equal(entry.guess, undefined);
});

test('память не растёт: серии старше прошлой недели забываются, исходный объект не меняется', () => {
    // 2-й тайтл закончился в этом сезоне: его последний слот нужен до конца сезона. 3-й — в прошлом
    const old = { 1: [{ ep: 1, at: MONDAY - 20 * DAY }, { ep: 3, at: MONDAY - 2 * DAY }], 2: [{ ep: 1, at: MONDAY - 37 * DAY }, { ep: 2, at: MONDAY - 30 * DAY }], 3: [{ ep: 12, at: new Date(2026, 8, 20).getTime() }] };
    const copy = plain(old);
    const seen = plain(S.remember(old, [], NOW));
    assert.deepEqual(seen, { 1: [{ ep: 3, at: MONDAY - 2 * DAY }], 2: [{ ep: 2, at: MONDAY - 30 * DAY }] });
    assert.deepEqual(old, copy);
});

test('аниме-сезон: начинается в январе, апреле, июле и октябре', () => {
    assert.equal(S.seasonStart(NOW), new Date(2026, 9, 1).getTime());
    assert.equal(S.seasonStart(new Date(2026, 11, 31, 23).getTime()), new Date(2026, 9, 1).getTime());
    assert.equal(S.seasonStart(new Date(2027, 0, 1).getTime()), new Date(2027, 0, 1).getTime());
    assert.equal(S.seasons(NOW), 'fall_2026,summer_2026,spring_2026,winter_2026');
    assert.equal(S.seasons(new Date(2027, 1, 1).getTime()), 'winter_2027,fall_2026,summer_2026,spring_2026');
});

test('дата финала: из Shikimori, а без неё по недельному шагу от премьеры', () => {
    assert.equal(S.finaleAt({ releasedOn: { date: '2026-11-07' } }), new Date(2026, 10, 7, 12).getTime());
    assert.equal(S.finaleAt({ releasedOn: null, airedOn: { date: '2026-10-03' }, episodes: 6 }), new Date(2026, 10, 7, 12).getTime());
    assert.ok(Number.isNaN(S.finaleAt({ releasedOn: null, airedOn: null, episodes: 12 })));
});

const finished = (id, releasedAt, extra = {}) => ({ id, ep: 12, releasedAt, russian: `Тайтл ${id}`, ...extra });

test('вышедшие целиком остаются в своём дне недели до начала нового сезона', () => {
    // Финал вышел в субботу две недели назад, сегодня среда: тайтл стоит в ближайшей субботе
    const saturday = new Date(2026, 10, 7, 12).getTime();
    const list = plain(S.withFinished([], [finished(1, saturday)], {}, NOW));
    assert.deepEqual(list.map(e => [e.id, e.ep, e.day, e.done]), [[1, 12, 5, true]]);
    assert.ok(list[0].at >= MONDAY + 5 * DAY && list[0].at < MONDAY + 6 * DAY);

    // Новый сезон начался: прошлые финалы уходят
    assert.deepEqual(plain(S.withFinished([], [finished(1, saturday)], {}, new Date(2027, 0, 1, 12).getTime())), []);
    // Финал прошлого сезона не возвращается
    assert.deepEqual(plain(S.withFinished([], [finished(2, new Date(2026, 8, 25, 12).getTime())], {}, NOW)), []);
});

test('хвост прошлого сезона с финалом в первые две недели нового не возвращается в расписание', () => {
    const at = (month, day) => new Date(2026, month, day, 12).getTime();
    const ids = (list) => plain(S.withFinished([], list, {}, NOW)).map(e => e.id).sort();
    assert.deepEqual(ids([
        // Летний с финалом 2 октября («Юный лорд — мастер побега 2») и весенний двухкуровый с финалом 3 октября
        finished(1, at(9, 2), { airedOn: '2026-07-17' }),
        finished(2, at(9, 3), { airedOn: '2026-04-04' }),
        // Летний, который и правда шёл осенью
        finished(3, at(9, 27), { airedOn: '2026-07-25' }),
        // Начался в этом сезоне (или в последние дни перед ним) и вышел разом в первые дни
        finished(4, at(9, 6), { airedOn: '2026-10-06' }),
        finished(5, at(9, 12), { airedOn: '2026-09-27' })
    ]), [3, 4, 5]);
});

test('день и час финала берутся из памяти расписания, а серия этой недели не повторяется', () => {
    const released = new Date(2026, 10, 7, 12).getTime();
    // По часам зрителя серия выходила в пятницу вечером, а в Японии это уже суббота
    const seen = { 1: [{ ep: 12, at: new Date(2026, 10, 6, 19, 30).getTime() }] };
    const [entry] = plain(S.withFinished([], [finished(1, released)], seen, NOW));
    assert.deepEqual([entry.day, entry.at], [4, new Date(2026, 10, 20, 19, 30).getTime()]);

    // Финал вышел на этой неделе: запись та же, только помечена законченной
    const week = [{ id: 1, ep: 12, at: MONDAY + 36e5, day: 0 }, { id: 2, ep: 5, at: MONDAY + 2 * 36e5, day: 0 }];
    const merged = plain(S.withFinished(week, [finished(1, MONDAY + 12 * 36e5)], {}, NOW));
    assert.deepEqual(merged.map(e => [e.id, e.done === true]), [[1, true], [2, false]]);
});

test('битые записи календаря не ломают память', () => {
    const seen = S.remember({ 5: 'мусор' }, [null, {}, { anime: { id: 3 }, next_episode_at: 'нет' }, item(4, 0, NOW)], NOW);
    assert.deepEqual(plain(seen), { 4: [{ ep: 1, at: NOW }] });
});

test('китайское аниме узнаётся по оригинальному названию, японское с одними иероглифами — нет', () => {
    for (const title of ['武动乾坤 第七季', '镇魂街 第五季', '斗破苍穹剧场版 双帝之战', '凡人修仙传', '完美世界 年番']) assert.equal(S.isChinese(title), true, title);
    for (const title of ['幻想水滸伝', '呪術廻戦', '薬屋のひとりごと 第3期', 'ONE PIECE', '魔法騎士レイアース', '名探偵コナン', '', null]) assert.equal(S.isChinese(title), false, String(title));
});

const entry = (extra = {}) => ({ id: 1, ep: 5, russian: 'Тайтл', name: 'Title', kind: 'TV', score: '7.4', episodes: 12, episodesAired: 4, duration: 24, rating: 'pg_13', genres: ['Экшен'], cn: false, airedOn: '2026-10-05', ...extra });
const F = (patch = {}) => ({ ...S.filters({}), ...patch });

test('по умолчанию скрыты китайское, детское и короткие серии', () => {
    assert.equal(S.passes(entry(), F(), { now: NOW }), true);
    assert.equal(S.passes(entry({ cn: true }), F(), { now: NOW }), false);
    assert.equal(S.passes(entry({ genres: ['Детское'] }), F(), { now: NOW }), false);
    assert.equal(S.passes(entry({ rating: 'g' }), F(), { now: NOW }), false);
    assert.equal(S.passes(entry({ duration: 3 }), F(), { now: NOW }), false);
    assert.equal(S.passes(entry({ duration: 0 }), F(), { now: NOW }), true, 'длина серии неизвестна: это не короткометражка');
});

test('длинные сериалы, оценка, жанры, тип, новинки и поиск', () => {
    const onePiece = entry({ ep: 1181, episodes: 0, episodesAired: 1180, airedOn: '1999-10-20' });
    assert.equal(S.passes(onePiece, F(), { now: NOW }), true, 'длинные по умолчанию видны');
    assert.equal(S.passes(onePiece, F({ long: 100 }), { now: NOW }), false);
    assert.equal(S.passes(entry({ episodes: 24 }), F({ long: 30 }), { now: NOW }), true);
    assert.equal(S.passes(entry({ score: '6.9' }), F({ min: 7 }), { now: NOW }), false);
    assert.equal(S.passes(entry({ score: '0.0' }), F({ min: 7 }), { now: NOW }), true, 'у премьеры оценки ещё нет');
    assert.equal(S.passes(entry({ score: '0.0' }), F({ hideUnrated: true }), { now: NOW }), false);
    assert.equal(S.passes(entry({ genres: ['Исэкай', 'Экшен'] }), F({ noGenres: ['Исэкай'] }), { now: NOW }), false);
    assert.equal(S.passes(entry(), F({ types: ['ONA'] }), { now: NOW }), false);
    assert.equal(S.passes(onePiece, F({ fresh: true }), { now: NOW }), false);
    assert.equal(S.passes(entry(), F({ fresh: true }), { now: NOW }), true);
    assert.equal(S.passes(entry(), F(), { now: NOW, query: 'title' }), true);
    assert.equal(S.passes(entry(), F(), { now: NOW, query: 'другое' }), false);
    assert.equal(S.passes(entry(), F({ hidden: [1] }), { now: NOW }), false);
});

test('тайтл из списка зрителя виден при любых фильтрах «не показывать», но скрытый вручную остаётся скрытым', () => {
    const kids = entry({ cn: true, genres: ['Детское'], duration: 2, score: '5.0', episodesAired: 500 });
    const strict = F({ long: 30, min: 8, hideUnrated: true });
    assert.equal(S.passes(kids, strict, { now: NOW }), false);
    assert.equal(S.passes(kids, strict, { now: NOW, watching: { 1: 3 } }), true);
    assert.equal(S.passes(kids, F({ hidden: [1] }), { now: NOW, watching: { 1: 3 } }), false);
    assert.equal(S.passes(entry(), F({ mine: true }), { now: NOW, watching: { 2: 0 } }), false);
    assert.equal(S.passes(entry(), F({ mine: true }), { now: NOW, watching: null }), true, 'без входа в Shikimori фильтр списка ничего не прячет');
});

test('настройки прежнего расписания AnimeGO переходят в новые, пока зритель их не менял', () => {
    const moved = S.filters({ ongoing_hide_chinese: false, ongoing_hide_long_running: true, ongoing_min_score: 6.4 });
    assert.equal(moved.hideCn, false);
    assert.equal(moved.long, 30);
    assert.equal(moved.min, 6.5);
    const own = S.filters({ ongoing_hide_chinese: false, schedule: { hideCn: true, long: 77, sort: 'другое', hidden: 'мусор' } });
    assert.equal(own.hideCn, true, 'новые настройки важнее старых');
    assert.equal(own.long, 0, 'значение не из списка сбрасывается');
    assert.equal(own.sort, 'time');
    assert.deepEqual(plain(own.hidden), []);
});

test('Shikimori обновил номер серии позже даты: в одном слоте остаётся одна серия, старшая', () => {
    const tuesday = MONDAY + DAY + 23.5 * 36e5;
    // Серия вышла, дата уже перенесена на следующую неделю, а номер ещё прежний
    let seen = S.remember({}, [item(1, 20, tuesday)], MONDAY + 36e5);
    // Позже Shikimori отметил серию вышедшей: на тот же вторник теперь 21-я
    seen = S.remember(seen, [item(1, 21, tuesday)], MONDAY + 2 * 36e5);
    const week = plain(S.weekEntries(seen, MONDAY + 2 * 36e5));
    assert.deepEqual(week.map(e => [e.id, e.ep, e.day]), [[1, 21, 1]]);
});

test('уже запомненный дубль убирается, даже если тайтла больше нет в календаре', () => {
    const at = MONDAY + 19.5 * 36e5;
    const seen = plain(S.remember({ 1: [{ ep: 7, at }, { ep: 8, at }] }, [], NOW));
    assert.deepEqual(seen, { 1: [{ ep: 8, at }] });
});
