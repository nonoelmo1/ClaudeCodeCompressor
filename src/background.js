// Relay between content script / popup and the optional local ffmpeg helper; also posts reports.
import { HELPER_URL, REPORT_ENDPOINT } from "./config.js";

async function api(path, opts = {}) {
  const r = await fetch(HELPER_URL + path, { ...opts, headers: { "X-CCC": "1", ...(opts.headers || {}) } });
  if (!r.ok) throw new Error((await r.text()) || `HTTP ${r.status}`);
  return r;
}
const toBlob = async (b64) => (await fetch(`data:application/octet-stream;base64,${b64}`)).blob();
const toB64 = (blob) => new Promise((res, rej) => {
  const fr = new FileReader();
  fr.onload = () => res(fr.result.slice(fr.result.indexOf(",") + 1));
  fr.onerror = () => rej(fr.error);
  fr.readAsDataURL(blob);
});

const ops = {
  ping: async () => (await api("/ping")).json(),
  put: async ({ id, b64 }) => { await api(`/put?id=${id}`, { method: "POST", body: await toBlob(b64) }); return { ok: true }; },
  run: async ({ id, kind, name, target }) => { await api("/run", { method: "POST", body: JSON.stringify({ id, kind, name, target }) }); return { ok: true }; },
  status: async ({ id }) => (await api(`/status?id=${id}`)).json(),
  get: async ({ id, offset, len }) => ({ b64: await toB64(await (await api(`/get?id=${id}&offset=${offset}&len=${len}`)).blob()) }),
  drop: async ({ id }) => { await api(`/job?id=${id}`, { method: "DELETE" }); return { ok: true }; },
  report: async ({ body }) => {
    if (!REPORT_ENDPOINT) throw new Error("no endpoint");
    const r = await fetch(REPORT_ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return { ok: true };
  },
};
chrome.runtime.onMessage.addListener((m, _s, send) => {
  (ops[m.op] ? ops[m.op](m) : Promise.reject(new Error("unknown op"))).then(send, (e) => send({ error: String(e.message || e) }));
  return true;
});
