// Локальная демонстрация без доступа к данным установленного расширения.
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname,'..');
const read = file => fs.readFileSync(path.join(root,file),'utf8');
const uri = (file,type) => 'data:' + type + ';base64,' + fs.readFileSync(path.join(root,file)).toString('base64');
const sunset = uri('home/sunset.svg','image/svg+xml');
const icon = uri('icons/icon48.png','image/png');
const data = JSON.parse(read('pick/catalog.json'));
const poster = data.fields.indexOf('poster');
for (const row of data.items) row[poster] = '';
const inline = js => '<script>' + js.replace(/<\/script/gi,'<\\/script') + '</script>';
const sheet = file => '<style>' + read(file).replaceAll('../home/sunset.svg',sunset).replaceAll('url(sunset.svg)','url('+sunset+')')
    .replace(/\.\.\/fonts\/([\w.-]+\.woff2)/g,(_,font)=>uri('fonts/'+font,'font/woff2')) + '</style>';

const popup = read('popup/popup.html')
    .replace(/<meta http-equiv=.*?>/,'')
    .replace(/<link rel="stylesheet" href="([^"]+)">/g,(_,s) => {
        if (s === 'popup.css' || s === 'navigation.css') return sheet('popup/'+s);
        return s.endsWith('tokens.css') ? sheet('modules/shared/tokens.css') : '';
    })
    .replaceAll('../icons/icon48.png',icon)
    .replace(/<script src="([^"]+)"><\/script>/g,(_,s)=>s === 'navigation.js' ? inline(read('popup/navigation.js')) : '')
    .replace('</head>', () => inline([
        'window.chrome ||= {}; window.chrome.storage=parent.demoStorage;',
        ...['sites','ui-kit','guide-fox','library'].map(f=>read('modules/shared/'+f+'.js'))
    ].join('\n')) + '</head>')
    .replace('</body>', () => inline([
        'AgUI.hydrate();',
        'document.querySelector("#supportFox").innerHTML=AgGuideFox.svg("wink");',
        'document.querySelector("[data-page=\\"2\\"]").click();',
        'document.querySelector(".vsearch").onsubmit=e=>{e.preventDefault();parent.demoSearch(e.target.elements.q.value)};',
        'document.addEventListener("click",e=>{const a=e.target.closest("a");if(a){e.preventDefault();parent.demoLink(a.getAttribute("href"));}});'
    ].join('\n')) + '</body>');

const boot = [
    'const catalogue='+JSON.stringify(data)+';',
    'const sample={ag_watch_history:[{id:1535,russian:"Тетрадь смерти"}],ag_shared_progress:{"1535#1":{ts:Date.now(),position:327}}};',
    'const watchers=[];',
    'window.demoStorage={local:{get:async()=>structuredClone(sample), set:async values=>{Object.assign(sample,values);watchers.forEach(fn=>fn(values,"local"));}},onChanged:{addListener:fn=>watchers.push(fn)}};',
    'window.chrome ||= {};window.chrome.storage=demoStorage;',
    'window.fetch=async()=>({json:async()=>catalogue});',
    'const frame=document.querySelector("iframe");',
    'document.querySelector("#openPopup").onclick=()=>{frame.hidden=!frame.hidden};',
    'window.demoSearch=q=>{frame.hidden=true;const field=document.querySelector("input");field.value=q;field.dispatchEvent(new Event("input"))};',
    'window.demoLink=href=>{frame.hidden=true;const url=new URL(href,location.href);location.hash=url.hash;const id=url.searchParams.get("anime");if(id)setTimeout(()=>document.querySelector("[data-title-id=\\""+id+"\\"]")?.click(),50)};',
    'frame.srcdoc='+JSON.stringify(popup)+';',
    'document.addEventListener("click",e=>{const a=e.target.closest("a");if(a&&!a.getAttribute("href").startsWith("#")){e.preventDefault(); if(a.matches(".brand")){location.hash="";demoSearch("")}}},true);'
].join('\n');

const home = read('home/home.html')
    .replace('<button id="importToggle"', '<button hidden id="importToggle"')
    .replaceAll('../icons/icon48.png',icon)
    .replace('<link rel="stylesheet" href="home.css">',()=>sheet('home/home.css'))
    .replace('<link rel="stylesheet" href="../modules/looks/home.css">',()=>sheet('modules/looks/home.css'))
    .replace(/<script defer src="[^"]+"><\/script>/g,'')
    .replace('<header>', '<aside><button id="openPopup">Поп-ап ↗</button>Предпросмотр · данные до перезагрузки · без подключения к сайтам</aside><iframe hidden title="Поп-ап"></iframe><header>')
    .replace('</head>',()=>'<style>aside{padding-top:16px;font-size:13px;color:#bbb}aside button{margin-right:15px;color:var(--accent);padding:10px 14px}iframe{position:fixed;z-index:9;left:4%;top:68px;width:372px;max-width:95vw;height:552px;border:0;border-radius:14px;box-shadow:0 15px 90px #000b;background:#101116}.cover{background:linear-gradient(0deg,#20182766,#35224229),url('+sunset+') 65% center/cover}.cover svg{opacity:.92}.tile:nth-child(3n) .cover{filter:hue-rotate(275deg)}.tile:nth-child(3n+1) .cover{filter:hue-rotate(35deg)}.settings,nav,#action{display:none}</style></head>')
    .replace('</body>',()=>inline(boot)+['sites','guide-fox','ui-kit','pick-core','library'].map(s=>inline(read('modules/shared/'+s+'.js'))).join('')+
        inline(read('home/home.js')
            .replace('const response = await chrome.runtime.sendMessage({','const response = await Promise.resolve({')
            .replace('На включённых сайтах тайтл не найден.','Поиск по сайтам доступен в расширении.')
            .replace("node.className = 'tile';","node.className = 'tile'; node.dataset.titleId = item.id;"))+'</body>');
fs.writeFileSync(path.join(root,'..','AnimePlus-17-preview.html'),home);
