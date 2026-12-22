// os espaços do perfil ficam no disco; os da janela anônima, só na memória, e
// somem quando a última janela anônima fecha
export const PRIVATE_KEY = "privateSpaces";

export async function readSpaces(incognito) {
  if (incognito) return (await chrome.storage.session.get(PRIVATE_KEY))[PRIVATE_KEY];
  return (await chrome.storage.local.get("spaces")).spaces;
}

export function writeSpaces(incognito, value) {
  return incognito ? chrome.storage.session.set({ [PRIVATE_KEY]: value }) : chrome.storage.local.set({ spaces: value });
}
