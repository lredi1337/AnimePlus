-- Защита формы поддержки от спама: только необратимые хэши и время отправки, хранятся 2 дня
CREATE TABLE IF NOT EXISTS feedback_log (
    reporter TEXT NOT NULL,
    digest TEXT NOT NULL,
    ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS feedback_by_time ON feedback_log (ts);

-- Древо исправлений (src/fixes.js): письмо зрителя и что с ним сделано. Записи добавляет разработчик на странице pages/admin.html
CREATE TABLE IF NOT EXISTS fixes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    area TEXT NOT NULL,
    title TEXT NOT NULL,
    report TEXT NOT NULL DEFAULT '',
    image BLOB,
    image_type TEXT,
    image_at INTEGER,
    hidden INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL
);
-- Шаги по записи: исправлено, в работе, снова исправлено после дизлайков
CREATE TABLE IF NOT EXISTS fix_updates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fix_id INTEGER NOT NULL,
    status TEXT NOT NULL,
    text TEXT NOT NULL DEFAULT '',
    version TEXT NOT NULL DEFAULT '',
    ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS fix_updates_by_fix ON fix_updates (fix_id);
-- Голоса за последний шаг: одна установка расширения — один голос. voter и ip — необратимые хэши
CREATE TABLE IF NOT EXISTS fix_votes (
    update_id INTEGER NOT NULL,
    voter TEXT NOT NULL,
    ip TEXT NOT NULL,
    vote INTEGER NOT NULL,
    comment TEXT NOT NULL DEFAULT '',
    version TEXT NOT NULL DEFAULT '',
    ts INTEGER NOT NULL,
    PRIMARY KEY (update_id, voter)
);
CREATE INDEX IF NOT EXISTS fix_votes_by_ip ON fix_votes (ip, ts);
-- Неверные пароли страницы разработчика: перебор упирается в лимит
CREATE TABLE IF NOT EXISTS admin_fail (
    ip TEXT NOT NULL,
    ts INTEGER NOT NULL
);
