// Logging, anonymisation and problem reports. Nothing here ever includes file contents.
import { VERSION, GITHUB_REPO, REPORT_ENDPOINT } from "./config.js";

const store = chrome.storage.local;
const getStore = (k) => new Promise((r) => store.get(k, (v) => r(v[k])));
const setStore = (o) => new Promise((r) => store.set(o, r));

async function getSalt() {
  let s = await getStore("ccc_salt");
  if (!s) {
    s = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
    await setStore({ ccc_salt: s });
  }
  return s;
}
const fnv = (str) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
};
const splitName = (name) => {
  const m = /^(.*?)(\.[A-Za-z0-9]{1,8})?$/.exec(name);
  return { base: m[1] || name, ext: (m[2] || "").toLowerCase() };
};
/** "Family photos.png" -> "A7536B!.png" (extension kept, salted so aliases can't be linked across users). */
export async function anonName(name) {
  const { base, ext } = splitName(name);
  return fnv((await getSalt()) + base).slice(0, 6).toUpperCase() + "!" + ext;
}

async function webglRenderer() {
  try {
    const gl = new OffscreenCanvas(1, 1).getContext("webgl");
    const e = gl && gl.getExtension("WEBGL_debug_renderer_info");
    return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : "n/a";
  } catch { return "n/a"; }
}
async function codecMatrix() {
  const out = {};
  const v = { avc: "avc1.640028", vp9: "vp09.00.10.08", av1: "av01.0.04M.08", hevc: "hev1.1.6.L93.B0" };
  for (const [n, codec] of Object.entries(v)) {
    out["enc_" + n] = {};
    for (const hw of ["prefer-hardware", "prefer-software"]) {
      try {
        const r = await VideoEncoder.isConfigSupported({ codec, width: 1280, height: 720, bitrate: 2e6, framerate: 30, hardwareAcceleration: hw });
        out["enc_" + n][hw.replace("prefer-", "")] = !!r.supported;
      } catch { out["enc_" + n][hw.replace("prefer-", "")] = "error"; }
    }
  }
  for (const [n, codec] of Object.entries({ aac: "mp4a.40.2", opus: "opus", mp3: "mp3" })) {
    try { out["enc_audio_" + n] = !!(await AudioEncoder.isConfigSupported({ codec, sampleRate: 44100, numberOfChannels: 2, bitrate: 64000 })).supported; }
    catch { out["enc_audio_" + n] = "error"; }
  }
  return out;
}
export async function systemInfo(helper) {
  let uad = {};
  try { uad = await navigator.userAgentData.getHighEntropyValues(["platformVersion", "architecture", "bitness"]); } catch {}
  return {
    extension: VERSION, ua: navigator.userAgent, uaData: uad, lang: navigator.language,
    cores: navigator.hardwareConcurrency, memoryGB: navigator.deviceMemory, gpu: await webglRenderer(),
    screen: `${screen.width}x${screen.height}@${devicePixelRatio}`, codecs: typeof VideoEncoder === "undefined" ? "WebCodecs missing" : await codecMatrix(),
    helper: helper || null,
  };
}

/** One upload attempt: collects steps, then builds an anonymised report. */
export class Session {
  constructor(file, kind) {
    this.name = file.name;
    this.meta = { kind, ext: splitName(file.name).ext, mime: file.type, sizeBytes: file.size };
    this.steps = [];
    this.t0 = Date.now();
    this.error = null;
  }
  log(msg, data) {
    this.steps.push({ t: Date.now() - this.t0, msg, ...(data !== undefined ? { data } : {}) });
    console.debug("[claude-compress]", msg, data === undefined ? "" : JSON.stringify(data));
  }
  setError(e) { this.error = { message: String(e && e.message || e), stack: String(e && e.stack || "") }; this.log("ERROR", this.error.message); }
  async build(helper) {
    const alias = await anonName(this.name);
    const { base } = splitName(this.name);
    const scrub = (s) => {
      let r = String(s);
      for (const n of new Set([this.name, base, encodeURIComponent(this.name)])) if (n && n.length > 2) r = r.split(n).join(alias);
      return r.replace(/\/home\/[^/\s]+/g, "/home/~").replace(/\/Users\/[^/\s]+/g, "/Users/~").replace(/[A-Za-z]:\\Users\\[^\\\s]+/g, "C:\\Users\\~");
    };
    const rep = {
      time: new Date().toISOString(), file: { alias, ...this.meta },
      error: this.error && { message: scrub(this.error.message), stack: scrub(this.error.stack) },
      steps: this.steps.map((s) => JSON.parse(scrub(JSON.stringify(s)))),
      system: await systemInfo(helper),
    };
    return JSON.stringify(rep, null, 2);
  }
}

export const saveLastReport = (text) => setStore({ ccc_last: text });
export const loadLastReport = () => getStore("ccc_last");

/** Sends the report: POST to REPORT_ENDPOINT if configured, else copy + open a pre-filled GitHub issue. */
export async function submitReport(text, opener) {
  if (REPORT_ENDPOINT) {
    const r = await chrome.runtime.sendMessage({ op: "report", body: text });
    if (r && !r.error) return "sent";
  }
  try { await navigator.clipboard.writeText(text); } catch {}
  const body = "Describe what you were doing (optional):\n\n\n<details><summary>Report</summary>\n\n```json\n" +
    (text.length > 5500 ? text.slice(0, 5500) + "\n… (truncated – full report is in your clipboard, please paste it here)" : text) + "\n```\n</details>";
  const url = `https://github.com/${GITHUB_REPO}/issues/new?title=${encodeURIComponent("Compression problem")}&body=${encodeURIComponent(body)}`;
  opener(url);
  return "issue";
}
