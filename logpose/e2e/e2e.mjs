import { execFileSync } from "node:child_process";

// Roda pelo logpose/bin/logpose-e2e: o navegador num X virtual ($DISPLAY), teclas e mouse
// de verdade pelo xdotool (o CDP não passa pelos atalhos do navegador), o resto pelo CDP.
const PORT = Number(process.env.LOGPOSE_DEBUG_PORT ?? 9334);
const EXT = "hncljkmljckjojdjincglklbdihcaeko";
const HOME = "https://example.com/?e2e";
const OTHER = "https://example.org/?e2e";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function xdotool(...args) {
  execFileSync("xdotool", args);
}

function key(name, ...mods) {
  xdotool("key", [...mods, name].join("+"));
}

async function connect(match, what) {
  for (let i = 0; i < 20; i++) {
    const found = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(match);
    if (found) {
      const ws = new WebSocket(found.webSocketDebuggerUrl);
      await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
      let next = 0;
      const pending = new Map();
      ws.onmessage = (e) => {
        const message = JSON.parse(e.data);
        pending.get(message.id)?.(message);
        pending.delete(message.id);
      };
      const send = (method, params = {}) => new Promise((resolve) => {
        const id = ++next;
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
      });
      return {
        send,
        close: () => ws.close(),
        async eval(expression, userGesture = false) {
          const reply = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture });
          if (reply.result?.exceptionDetails) throw new Error(reply.result.exceptionDetails.exception?.description ?? "erro no eval");
          return reply.result?.result?.value;
        },
      };
    }
    await sleep(250);
  }
  throw new Error(`alvo não encontrado: ${what}`);
}

async function run(match, what, expression, userGesture) {
  const target = await connect(match, what);
  try {
    return await target.eval(expression, userGesture);
  } finally {
    target.close();
  }
}

// o mesmo código em todos os alvos que casam (a barra de cada janela)
async function runAll(match, expression) {
  const found = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).filter(match);
  return Promise.all(found.map((target) => run((t) => t.id === target.id, target.url, expression)));
}

const sidebar = (expression) => run((t) => t.url.startsWith(`chrome-extension://${EXT}/sidebar.html`), "barra lateral", expression);
const worker = (expression) => run((t) => t.type === "service_worker" && t.url.includes(`${EXT}/background.js`), "service worker", expression);
const page = (prefix, expression, gesture = false) => run((t) => t.type === "page" && t.url.startsWith(prefix), prefix, expression, gesture);
const width = () => page(HOME, "innerWidth");
const activeTab = () => worker("chrome.tabs.query({ active: true, lastFocusedWindow: true }).then(([t]) => t)");

async function until(read, check, timeout = 3000) {
  const start = Date.now();
  let value = await read();
  while (!check(value) && Date.now() - start < timeout) {
    await sleep(150);
    value = await read();
  }
  return value;
}

const near = (w) => Math.abs(w - docked) <= 2;

function expect(ok, message) {
  if (!ok) throw new Error(message);
}

let docked = 0;

async function settled() {
  let last = await width();
  for (let same = 0; same < 3; ) {
    await sleep(150);
    const now = await width();
    same = now === last ? same + 1 : 0;
    last = now;
  }
  return last;
}

async function dock() {
  if (await sidebar("document.body.classList.contains('collapsed')")) key("s", "ctrl", "shift");
  await until(width, (w) => w < 1700);
  docked = await settled();
}

async function prepare() {
  xdotool("mousemove", "1400", "500");
  await worker(`(async () => {
    for (const t of await chrome.tabs.query({})) if (t.splitViewId > 0) await chrome.tabs.unsplit(t.splitViewId).catch(() => {});
    const tabs = await chrome.tabs.query({ windowType: "normal" });
    const home = tabs.find((t) => t.url.startsWith("${HOME}"));
    await chrome.tabs.update(home.id, { url: "${HOME}" });
    await chrome.tabs.remove(tabs.filter((t) => t.id !== home.id).map((t) => t.id));
    await chrome.tabs.create({ windowId: home.windowId, url: "${OTHER}", active: false });
    await chrome.tabs.update(home.id, { active: true });
    return 1;
  })()`);
  await sleep(1500);
  await dock();
}

async function dragTab(tabId, dx, dy) {
  const bar = await connect((t) => t.url.startsWith(`chrome-extension://${EXT}/sidebar.html`), "barra lateral");
  try {
    const box = await bar.eval(`(() => {
      const li = document.querySelector('#tabs li[data-id="${tabId}"]');
      li.scrollIntoView({ block: "center" });
      const r = li.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: innerWidth };
    })()`);
    const mouse = (type, x, y, buttons = 1) => bar.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons, clickCount: 1 });
    await mouse("mousePressed", box.x, box.y);
    const to = { x: box.w + dx, y: dy };
    for (let i = 1; i <= 12; i++) {
      await mouse("mouseMoved", box.x + ((to.x - box.x) * i) / 12, box.y + ((to.y - box.y) * i) / 12);
      await sleep(40);
    }
    await sleep(700);
    await mouse("mouseReleased", to.x, to.y, 0);
  } finally {
    bar.close();
  }
}

const TESTS = [
  ["a barra tem a API do Log Pose", async () => {
    expect(await sidebar("typeof chrome.logposePrivate") === "object", "chrome.logposePrivate ausente na barra");
  }],
  ["Alt+← volta e mostra a seta na borda", async () => {
    await page(HOME, `location.assign("${HOME}&antes"); 1`);
    await sleep(1500);
    const link = await page(`${HOME}&antes`, `(() => { const a = document.querySelector("a"); a.href = "${HOME}&depois"; a.removeAttribute("target"); const r = a.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    const target = await connect((t) => t.type === "page" && t.url.startsWith(`${HOME}&antes`), "página");
    for (const type of ["mousePressed", "mouseReleased"]) await target.send("Input.dispatchMouseEvent", { type, x: link.x, y: link.y, button: "left", clickCount: 1 });
    target.close();
    await sleep(1500);
    key("Left", "alt");
    const shown = await until(() => run((t) => t.url.includes(`${EXT}/nav.html`), "seta", "document.body.classList.contains('showing') && document.body.dataset.side"), (v) => v === "back", 1500);
    expect(shown === "back", `seta não apareceu (${shown})`);
    const url = await until(async () => (await activeTab()).url, (u) => u.endsWith("&antes"));
    expect(url.endsWith("&antes"), `não voltou: ${url}`);
    await worker(`chrome.tabs.query({ active: true, lastFocusedWindow: true }).then(([t]) => chrome.tabs.update(t.id, { url: "${HOME}" })).then(() => 1)`);
    await sleep(1500);
  }],
  ["o atalho recolhe e fixa a barra", async () => {
    key("s", "ctrl", "shift");
    const collapsed = await until(width, (w) => w > docked + 200);
    expect(collapsed > docked + 200, `não recolheu (${docked} → ${collapsed})`);
    key("s", "ctrl", "shift");
    const back = await until(width, near);
    expect(near(back), `não voltou (${back}, esperado ${docked})`);
  }],
  ["recolhida, a barra continua acordada e o atalho dela funciona", async () => {
    key("s", "ctrl", "shift");
    await until(width, (w) => w > docked + 200);
    await sleep(800);
    expect(await sidebar("document.visibilityState") === "visible", "a página da barra ficou oculta");
    key("d", "ctrl", "shift");
    const split = await until(async () => (await activeTab()).splitViewId, (s) => s > 0, 1500);
    expect(split > 0, "Ctrl+Shift+D com a barra recolhida não dividiu");
    key("d", "ctrl", "shift");
    await until(async () => (await activeTab()).splitViewId, (s) => !(s > 0), 1500);
    await dock();
  }],
  ["tela cheia do vídeo recolhe a barra e o Esc traz de volta", async () => {
    await page(HOME, "document.documentElement.requestFullscreen().then(() => 1)", true);
    const full = await until(width, (w) => w > docked + 200);
    expect(full > docked + 200, "não entrou em tela cheia");
    key("Escape");
    const back = await until(width, near);
    expect(near(back), `a barra não voltou depois do Esc (${back})`);
  }],
  ["um toque no Esc sai do F11, a não ser que a página use o Esc", async () => {
    key("F11");
    expect(await until(width, (w) => w > docked + 200) > docked + 200, "F11 não entrou em tela cheia");
    key("Escape");
    expect(near(await until(width, near)), "um toque no Esc não saiu do F11");
    await page(HOME, `window.e2eEsc = (e) => { if (e.key === "Escape") e.preventDefault(); }; addEventListener("keydown", e2eEsc); 1`);
    key("F11");
    await until(width, (w) => w > docked + 200);
    key("Escape");
    await sleep(800);
    expect(await width() > docked + 200, "o Esc que a página usou tirou da tela cheia");
    xdotool("keydown", "Escape");
    await sleep(2500);
    xdotool("keyup", "Escape");
    expect(near(await until(width, near)), "segurar o Esc não saiu da tela cheia");
    await page(HOME, `removeEventListener("keydown", e2eEsc); 1`);
  }],
  ["arrastar uma aba pra borda da página divide com a aba da tela", async () => {
    const [home, other] = await worker(`chrome.tabs.query({}).then((tabs) => ["${HOME}", "${OTHER}"].map((url) => tabs.find((t) => t.url === url).id))`);
    await worker(`chrome.tabs.update(${home}, { active: true }).then(() => 1)`);
    await sleep(600);
    await dragTab(other, 40, 500);
    const pair = await until(() => worker(`Promise.all([${home}, ${other}].map((id) => chrome.tabs.get(id).then((t) => t.splitViewId)))`), ([a, b]) => a > 0 && a === b);
    expect(pair[0] > 0 && pair[0] === pair[1], "as duas abas não ficaram na mesma divisão");
    await worker(`chrome.tabs.unsplit(${pair[0]}).then(() => 1)`);
  }],
  ["o buscador escolhido substitui o padrão só na busca", async () => {
    const result = await sidebar(`(async () => {
      const call = (name, ...args) => new Promise((resolve) => chrome.logposePrivate[name](...args, resolve));
      const engines = await call("getSearchEngines");
      const other = engines.find((e) => !e.isDefault);
      const { id: windowId } = await chrome.windows.getCurrent();
      return {
        name: other.name,
        search: await call("resolveInput", windowId, "lobo guara", other.id),
        address: await call("resolveInput", windowId, "example.net", other.id),
      };
    })()`);
    expect(result.search.kind === "keyword" && result.search.engine === result.name, `a busca não foi pro ${result.name}: ${JSON.stringify(result.search)}`);
    expect(result.address.kind === "url", "um endereço virou busca");
  }],
  ["a fixada que dorme continua fixada e no espaço dela", async () => {
    const result = await worker(`(async () => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const tab = (await chrome.tabs.query({})).find((t) => t.url === "${OTHER}");
      const { spaces } = await chrome.storage.local.get("spaces");
      const space = spaces.tabSpace[tab.id];
      const { pins = {} } = await chrome.storage.local.get("pins");
      await chrome.storage.local.set({ pins: { ...pins, [space]: [...(pins[space] ?? []), { id: "pin-e2e", kind: "link", url: tab.url, title: "e2e" }] } });
      const { pinLive = {} } = await chrome.storage.session.get("pinLive");
      await chrome.storage.session.set({ pinLive: { ...pinLive, [tab.id]: "pin-e2e" } });
      await wait(500);
      const slept = await chrome.tabs.discard(tab.id);
      await chrome.tabs.create({ windowId: tab.windowId, url: "about:blank", active: false });
      await wait(1500);
      const live = (await chrome.storage.session.get("pinLive")).pinLive;
      const after = (await chrome.storage.local.get("spaces")).spaces;
      const { pins: now } = await chrome.storage.local.get("pins");
      await chrome.storage.local.set({ pins: { ...now, [space]: now[space].filter((n) => n.id !== "pin-e2e") } });
      return { changed: slept.id !== tab.id, pin: live[slept.id], space: after.tabSpace[slept.id] === space };
    })()`);
    expect(!result.changed, "dormir trocou a aba por outra (o descarte no lugar não está ligado)");
    expect(result.pin === "pin-e2e", "a fixada perdeu a aba ao dormir");
    expect(result.space, "a aba saiu do espaço ao dormir");
  }],
  ["Ctrl+W na última aba da janela abre uma nova aba em vez de fechar", async () => {
    const win = await worker(`chrome.windows.create({ url: "${OTHER}", focused: true }).then((w) => w.id)`);
    await sleep(2500);
    key("w", "ctrl");
    await sleep(1500);
    const tabs = await worker(`chrome.tabs.query({ windowId: ${win} }).then((tabs) => tabs.map((t) => t.url || t.pendingUrl)).catch(() => null)`);
    await worker(`chrome.windows.remove(${win}).then(() => 1).catch(() => 1)`);
    await sleep(800);
    expect(tabs && tabs.length === 1 && !tabs[0].startsWith("${OTHER}"), `a janela fechou ou não abriu aba nova (${JSON.stringify(tabs)})`);
  }],
  ["janela anônima: abre na nova aba com busca e sem as fixadas", async () => {
    await worker(`(async () => {
      const { pins = {}, spaces } = await chrome.storage.local.get(["pins", "spaces"]);
      const fixed = { id: "pin-anon", kind: "link", url: "${OTHER}", title: "e2e anônima" };
      await chrome.storage.local.set({ pins: Object.fromEntries(spaces.spaces.map((s) => [s.id, [...(pins[s.id] ?? []), fixed]])) });
      return 1;
    })()`);
    const win = await worker("chrome.windows.create({ incognito: true, focused: true }).then((w) => w.id)");
    try {
      const tabs = () => worker(`chrome.tabs.query({ windowId: ${win} })`);
      // a barra da janela nova recarrega a nova aba que abriu cedo demais: espera ela assentar
      await sleep(3500);
      const [first] = await tabs();
      expect(first.title === "Nova aba", `a primeira aba não é a nova aba do Log Pose (${first.title})`);
      // o CDP mostra a nova aba com o endereço dela ou com o virtual (chrome://newtab/)
      const isNewTab = (t) => t.type === "page" && (t.url.startsWith("chrome://newtab") || t.url.startsWith(`chrome-extension://${EXT}/newtab.html`));
      const ntp = await run(isNewTab, "nova aba anônima", `({
        anon: chrome.extension.inIncognitoContext, search: Boolean(document.querySelector("#search-input")?.offsetWidth),
        tiles: document.querySelectorAll(".tile").length, market: document.getElementById("market").hidden, news: document.getElementById("news").hidden,
      })`);
      expect(ntp.anon && ntp.search, `a nova aba anônima está sem busca (${JSON.stringify(ntp)})`);
      expect(ntp.tiles === 0 && ntp.market && ntp.news, `a nova aba anônima mostra coisa do perfil (${JSON.stringify(ntp)})`);
      const anonBar = (expression) => runAll((t) => t.url.startsWith(`chrome-extension://${EXT}/sidebar.html`), expression);
      const bars = await anonBar(`({ anon: document.body.classList.contains("incognito"), pins: document.querySelectorAll("#pins-grid .ess").length })`);
      const bar = bars.find((b) => b.anon);
      expect(bar && bar.pins === 0, `a barra anônima mostra fixadas (${JSON.stringify(bars)})`);
      expect(bars.some((b) => !b.anon && b.pins > 0), "a fixada sumiu da janela normal");
      xdotool("type", "--delay", "40", "example.net");
      key("Return");
      const went = await until(async () => (await tabs())[0].url, (u) => u.includes("example.net"), 6000);
      expect(went.includes("example.net"), `digitar na nova aba anônima não navegou (${went})`);
      key("t", "ctrl");
      xdotool("type", "--delay", "40", "example.org");
      key("Return");
      const second = await until(async () => (await tabs()).find((t) => t.active)?.url ?? "", (u) => u.includes("example.org"), 6000);
      expect(second.includes("example.org"), `digitar logo depois do Ctrl+T na anônima não navegou (${second})`);
      const kept = await worker("chrome.storage.local.get(null).then((all) => JSON.stringify(all).includes('example.net'))");
      expect(!kept, "um endereço da janela anônima foi gravado no disco");
    } finally {
      await worker(`(async () => {
        await chrome.windows.remove(${win}).catch(() => {});
        const { pins } = await chrome.storage.local.get("pins");
        await chrome.storage.local.set({ pins: Object.fromEntries(Object.entries(pins).map(([s, list]) => [s, list.filter((n) => n.id !== "pin-anon")])) });
        return 1;
      })()`);
      await sleep(800);
    }
  }],
  ["janela anônima: espaços temporários, cada um com os seus cookies", async () => {
    const anonBar = async (expression) => {
      const found = await runAll((t) => t.url.startsWith(`chrome-extension://${EXT}/sidebar.html`), `(async () => document.body.classList.contains("incognito") ? { value: await (${expression}) } : null)()`);
      return found.find(Boolean)?.value;
    };
    const names = () => anonBar(`[...document.querySelectorAll("#spaces .space:not(.space--add)")].map((b) => b.title)`);
    const openAnon = async () => {
      const id = await worker("chrome.windows.create({ incognito: true, focused: true }).then((w) => w.id)");
      await sleep(3500);
      return id;
    };
    const pick = async (name) => {
      await anonBar(`document.querySelector('#spaces .space[title="${name}"]').click()`);
      await sleep(1200);
    };
    const create = async () => {
      await anonBar(`document.querySelector("#spaces .space--add").click()`);
      await sleep(300);
      await anonBar(`document.getElementById("space-form").requestSubmit()`);
      await sleep(2500);
    };
    const normal = await worker(`chrome.storage.local.get("spaces").then(({ spaces }) => JSON.stringify(spaces.spaces))`);
    let win = await openAnon();
    const active = () => worker(`chrome.tabs.query({ windowId: ${win}, active: true }).then(([t]) => t)`);
    const cookie = (url, expression = "document.cookie") => page(url, expression);
    try {
      expect(JSON.stringify(await names()) === '["Anônima"]', `a anônima não começou com um espaço só (${JSON.stringify(await names())})`);
      const urls = [];
      for (let n = 1; n <= 4; n++) {
        if (n > 1) await create();
        const url = `https://example.com/?perfil=${n}`;
        urls.push(url);
        // a aba do Ctrl+T tem que nascer na sessão do espaço
        const last = (await active()).id;
        key("t", "ctrl");
        const blank = await until(active, (t) => t.id !== last && t.status === "complete");
        expect(blank.id !== last, `o Ctrl+T não abriu aba no espaço ${n}`);
        await sleep(500);
        await worker(`chrome.tabs.update(${blank.id}, { url: "${url}" }).then(() => 1)`);
        const tab = await until(active, (t) => t.url === url && t.status === "complete", 8000);
        expect(tab.url === url, `o espaço ${n} não abriu a página (${tab.url})`);
        await sleep(800);
        const before = await cookie(url);
        expect(before === "", `o espaço ${n} nasceu com cookies de outro (${before})`);
        await cookie(url, `document.cookie = "login=${n}; path=/"; localStorage.setItem("login", "${n}"); 1`);
      }
      expect(JSON.stringify(await names()) === '["Anônima","Perfil 2","Perfil 3","Perfil 4"]', `espaços errados (${JSON.stringify(await names())})`);
      for (const [i, url] of urls.entries()) {
        const got = await cookie(url, `document.cookie + "|" + localStorage.getItem("login")`);
        expect(got === `login=${i + 1}|${i + 1}`, `o espaço ${i + 1} perdeu o login dele (${got})`);
      }
      // link que abre em outra aba continua logado no mesmo espaço
      await pick("Perfil 3");
      await page(urls[2], `(() => { const a = document.createElement("a"); a.href = "https://example.com/?filha"; a.target = "_blank"; document.body.append(a); a.click(); return 1; })()`, true);
      await until(active, (t) => t.url.endsWith("?filha") && t.status === "complete", 8000);
      await sleep(800);
      const child = await cookie("https://example.com/?filha");
      expect(child === "login=3", `o link aberto do Perfil 3 saiu da sessão (${child})`);
      expect(await page(HOME, "document.cookie") === "", "um cookie da anônima foi parar na janela normal");
      const disk = await worker("chrome.storage.local.get(null).then((all) => JSON.stringify(all))");
      expect(!disk.includes("Perfil 3") && !disk.includes("?perfil="), "um espaço da anônima foi gravado no disco");
      expect(await worker(`chrome.storage.local.get("spaces").then(({ spaces }) => JSON.stringify(spaces.spaces))`) === normal, "os espaços do perfil mudaram");
      // apagar o espaço fecha as abas dele
      await anonBar(`document.querySelector('#spaces .space[title="Perfil 3"]').dispatchEvent(new MouseEvent("contextmenu", { cancelable: true, bubbles: true }))`);
      await anonBar(`document.querySelector('[data-space-action="delete"]').click()`);
      await sleep(1500);
      expect(!(await names()).includes("Perfil 3"), "o espaço apagado continua na barra");
      const left = await worker(`chrome.tabs.query({ windowId: ${win} }).then((tabs) => tabs.map((t) => t.url))`);
      expect(!left.some((u) => u.endsWith("?filha") || u.endsWith("perfil=3")), `as abas do espaço apagado ficaram (${left})`);
      // fechou a janela: a próxima começa limpa
      await worker(`chrome.windows.remove(${win}).then(() => 1)`);
      await sleep(1500);
      win = await openAnon();
      expect(JSON.stringify(await names()) === '["Anônima"]', `os espaços sobreviveram à janela (${JSON.stringify(await names())})`);
    } finally {
      await worker(`chrome.windows.remove(${win}).then(() => 1).catch(() => 1)`);
      await sleep(800);
    }
  }],
  ["o Esc fecha as Configurações e volta pra aba de antes", async () => {
    const before = (await activeTab()).id;
    const settings = await worker(`chrome.tabs.create({ url: "chrome://settings/" }).then((t) => t.id)`);
    await sleep(2500);
    key("Escape");
    await sleep(1200);
    const left = await worker(`chrome.tabs.get(${settings}).then(() => true).catch(() => false)`);
    if (left) await worker(`chrome.tabs.remove(${settings}).then(() => 1)`);
    expect(!left, "o Esc não fechou as Configurações");
    expect((await activeTab()).id === before, "fechar as Configurações não voltou pra aba de antes");
  }],
  ["fechar a última aba de um espaço abre uma nova nele, sem trocar de espaço", async () => {
    const spaceOf = () => worker(`(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const { spaces } = await chrome.storage.local.get("spaces");
      return { tab: tab.id, url: tab.url || tab.pendingUrl, active: spaces.active[tab.windowId], space: spaces.tabSpace[tab.id] };
    })()`);
    await worker(`(async () => {
      const { spaces } = await chrome.storage.local.get("spaces");
      await chrome.storage.local.set({ spaces: { ...spaces, spaces: [...spaces.spaces, { id: "e2e-fecha", name: "E2E fecha", icon: "circle", color: null, session: "e2e-fecha" }] } });
      return 1;
    })()`);
    await sleep(500);
    await sidebar(`document.querySelector('.space[title="E2E fecha"]').click(), 1`);
    const opened = await until(spaceOf, (s) => s.active === "e2e-fecha" && s.space === "e2e-fecha");
    expect(opened.space === "e2e-fecha", `entrar no espaço vazio não abriu aba nele (${JSON.stringify(opened)})`);
    await worker(`chrome.tabs.remove(${opened.tab}).then(() => 1)`);
    await sleep(1500);
    const after = await spaceOf();
    await sidebar(`document.querySelector('.space[title="Pessoal"]').click(), 1`);
    await sleep(800);
    await worker(`(async () => {
      const { spaces } = await chrome.storage.local.get("spaces");
      const gone = Object.entries(spaces.tabSpace).filter(([, s]) => s === "e2e-fecha").map(([id]) => Number(id));
      await chrome.tabs.remove(gone).catch(() => {});
      const now = (await chrome.storage.local.get("spaces")).spaces;
      await chrome.storage.local.set({ spaces: { ...now, spaces: now.spaces.filter((s) => s.id !== "e2e-fecha") } });
      return 1;
    })()`);
    expect(after.active === "e2e-fecha", `trocou de espaço ao fechar a última aba (foi pra ${after.active})`);
    expect(after.tab !== opened.tab && after.space === "e2e-fecha", `não abriu aba nova no espaço (${JSON.stringify(after)})`);
  }],
];

await prepare();
let failed = 0;
const only = process.env.LOGPOSE_E2E_ONLY ?? "";
for (const [name, test] of TESTS.filter(([name]) => name.includes(only))) {
  try {
    await test();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed++;
    console.log(`FALHOU ${name}: ${error.message}`);
    await dock().catch(() => {});
  }
}
console.log(failed ? `${failed} de ${TESTS.length} falharam` : `${TESTS.length} testes passaram`);
process.exit(failed ? 1 : 0);
