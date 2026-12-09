import { test } from "node:test";
import assert from "node:assert/strict";
import {
  loadContainers, createContainer, updateContainer, deleteContainer, membership, slug, DEFAULT_CONTAINERS,
  addPage, removePage, updatePage, findPage, toggleGroup, pageIds, pagesOf, restorePages, pageTitle, nextGroupName, strayTab, sessionFixes, splitsOf, addressPending,
} from "./containers-model.js";

test("sem nada salvo vêm Trabalho e Pessoal; lista salva vazia continua vazia", () => {
  assert.deepEqual(loadContainers(undefined).map((c) => c.id), ["trabalho", "pessoal"]);
  assert.deepEqual(loadContainers([]), []);
  assert.deepEqual(loadContainers([{ id: "X y", name: "x", color: "#fff", icon: "user" }, DEFAULT_CONTAINERS[0]]).map((c) => c.id), ["trabalho"]);
});

test("id vem do nome, sem acento, e não repete", () => {
  assert.equal(slug("Banco & Finanças"), "banco-financas");
  let list = createContainer([], { name: " Banco " });
  list = createContainer(list, { name: "banco" });
  assert.deepEqual(list.map((c) => [c.id, c.name]), [["banco", "Banco"], ["banco-2", "banco"]]);
  assert.throws(() => createContainer(list, { name: "  " }));
});

test("editar mantém o id e ignora nome vazio; apagar remove", () => {
  const list = loadContainers(undefined);
  const edited = updateContainer(list, "trabalho", { name: "", color: "#000000", id: "outro" });
  assert.deepEqual(edited[0], { id: "trabalho", name: "Trabalho", color: "#000000", icon: "briefcase" });
  assert.deepEqual(deleteContainer(list, "trabalho").map((c) => c.id), ["pessoal"]);
});

test("o container guarda páginas como as fixadas", () => {
  let list = [{ id: "trabalho", name: "Trabalho", color: "#fff", icon: "briefcase" }, { id: "pessoal", name: "Pessoal", color: "#000", icon: "user" }];
  list = addPage(list, "trabalho", { id: "p1", url: "https://mail.com/", title: "Mail" });
  list = addPage(list, "trabalho", { id: "p2", url: "https://jira.com/", title: "" }, 0);
  assert.deepEqual(pagesOf(list[0]).map((p) => p.id), ["p2", "p1"]);
  assert.equal(pagesOf(list[0])[0].title, "https://jira.com/");
  assert.equal(findPage(list, "p1").container.id, "trabalho");
  list = updatePage(list, "p1", { url: "https://mail.com/inbox", id: "x" });
  assert.deepEqual(findPage(list, "p1").page, { id: "p1", url: "https://mail.com/inbox", title: "Mail" });
  assert.deepEqual([...pageIds(list)].sort(), ["p1", "p2"]);
  list = removePage(list, "p2");
  assert.equal(findPage(list, "p2"), null);
  list = toggleGroup(list, "trabalho");
  assert.equal(list[0].collapsed, true);
  assert.equal(list[1].collapsed, undefined);
  assert.deepEqual(pagesOf(list[1]), []);
});

test("ao reabrir, a página do grupo volta pra uma aba com a mesma URL", () => {
  const list = [{ id: "trabalho", name: "Trabalho", color: "#fff", icon: "briefcase", pages: [{ id: "p1", url: "https://w.org/", title: "W" }] }];
  const tabs = [{ id: 1, url: "https://x.org/" }, { id: 2, url: "https://w.org/" }];
  assert.deepEqual(restorePages(tabs, [{ pin: "p1", url: "https://w.org/" }, { pin: "gone", url: "x" }], list), { 2: "p1" });
  assert.deepEqual(restorePages(tabs, undefined, list), {});
});

test("a página do grupo mostra o nome dado, o salvo ou o do favorito antes da URL", () => {
  const page = { id: "p1", url: "https://w.org/", title: "https://w.org/" };
  assert.equal(pageTitle(page), "https://w.org/");
  assert.equal(pageTitle(page, { live: "W" }), "W");
  assert.equal(pageTitle(page, { bookmark: "Wiki", live: "W" }), "Wiki");
  assert.equal(pageTitle({ ...page, title: "Minha wiki" }, { bookmark: "Wiki", live: "W" }), "Minha wiki");
  assert.equal(pageTitle({ ...page, title: "Minha wiki" }, { custom: "Renomeada" }), "Renomeada");
});

test("nome padrão do grupo é o menor número livre", () => {
  assert.equal(nextGroupName([]), "Grupo 1");
  assert.equal(nextGroupName([{ name: "Grupo 1" }, { name: "Grupo 3" }]), "Grupo 2");
});

test("aba nova nos cookies do perfil é reaberta na sessão do espaço", () => {
  const ntp = "chrome-extension://abc/newtab.html";
  assert.equal(strayTab({ url: "", pendingUrl: "https://claude.ai/" }, "trabalho", "", ntp), true);
  assert.equal(strayTab({ url: "chrome://newtab/" }, "trabalho", "", ntp), true);
  assert.equal(strayTab({ url: `${ntp}#x` }, "trabalho", "", ntp), true);
  assert.equal(strayTab({ url: "" }, "trabalho", "", ntp), true);
  assert.equal(strayTab({ url: "https://claude.ai/" }, "trabalho", "trabalho", ntp), false);
  assert.equal(strayTab({ url: "https://claude.ai/" }, "trabalho", "outro", ntp), false);
  assert.equal(strayTab({ url: "https://claude.ai/" }, "", "", ntp), false);
  assert.equal(strayTab({ url: "chrome://settings/" }, "trabalho", "", ntp), false);
});

test("aba aberta por link de outra janela nasce sem endereço: espera ele antes de reabrir", () => {
  assert.equal(addressPending({ url: "" }), true);
  assert.equal(addressPending({ url: "", pendingUrl: "" }), true);
  assert.equal(addressPending({}), true);
  assert.equal(addressPending({ url: "", pendingUrl: "https://claude.ai/" }), false);
  assert.equal(addressPending({ url: "chrome://newtab/" }), false);
});

test("aba fora da sessão do espaço: vai pro espaço da sessão dela ou é reaberta", () => {
  const spaces = [{ id: "pessoal", session: "" }, { id: "gow", session: "gow" }, { id: "casa", session: "casa" }];
  const where = { 1: "gow", 2: "gow", 3: "pessoal", 4: "pessoal", 5: "casa", 6: "gow", 7: "gow" };
  const members = membership([{ tabId: 2, container: "gow" }, { tabId: 3, container: "casa" }, { tabId: 4, container: "velho" }, { tabId: 7, container: "velho" }]);
  const tabs = [
    { id: 1, url: "https://claude.ai/new" },
    { id: 2, url: "https://claude.ai/new" },
    { id: 3, url: "chrome://settings/" },
    { id: 4, url: "https://x.com/" },
    { id: 5, url: "chrome://settings/" },
    { id: 6, url: "chrome-extension://abc/newtab.html" },
    { id: 7, url: "https://mail.com/" },
  ];
  const fixes = sessionFixes(tabs, { sessionOfTab: (id) => members.get(id) ?? "", spaceOf: (id) => where[id], spaces, newTabUrl: "chrome-extension://abc/newtab.html" });
  assert.deepEqual(fixes.move, [{ id: 3, space: "casa" }]);
  assert.deepEqual(fixes.reopen.map((r) => [r.tab.id, r.session]), [[1, "gow"], [4, ""], [6, "gow"], [7, "gow"]]);
});

test("reabrir uma aba dividida desfaz e refaz a divisão inteira", () => {
  const tabs = [{ id: 3, index: 3, splitViewId: 5 }, { id: 2, index: 2, splitViewId: 5 }, { id: 4, index: 4, splitViewId: 6 }, { id: 8, index: 5, splitViewId: 6 }, { id: 9, index: 6 }];
  assert.deepEqual(splitsOf(tabs, new Set([3, 9])), [{ split: 5, tabs: [2, 3] }]);
  assert.deepEqual(splitsOf(tabs, new Set([9])), []);
});
