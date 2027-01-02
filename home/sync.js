// Блок синхронизации с Shikimori в библиотеке и вопрос о переносе (modules/shared/library-sync.js)
window.AgLibrarySync.mount(document.getElementById('librarySync'), {
    menu: document.getElementById('syncMenu'),
    progress: document.getElementById('syncState'),
    login: () => document.querySelector('[data-hub="shiki"]').click()
});
