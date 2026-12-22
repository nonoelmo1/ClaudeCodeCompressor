// Intercepts uploads (file picker, drag&drop, paste) on Claude pages. Files above the limit are
// compressed first, then handed to the page as if the user had chosen them.
import { LIMIT, TARGET } from "./config.js";
import { setLang, t } from "./i18n.js";
import { Session, saveLastReport } from "./report.js";
import { track } from "./ui.js";
import { Cancelled } from "./bg.js";
import { compressImage } from "./engine-image.js";
import { compressVideo, compressAudio, webSupported } from "./engine-web.js";
import { helperInfo, compressViaHelper } from "./engine-helper.js";

const EXT = {
  video: /\.(mp4|mov|m4v|mkv|webm|avi|wmv|flv|mpe?g|3gp|ts|mts|m2ts|ogv)$/i,
  audio: /\.(mp3|wav|flac|m4a|aac|ogg|oga|opus|wma|aiff?|amr)$/i,
  image: /\.(png|jpe?g|webp|bmp|tiff?)$/i,
};
const kindOf = (f) => {
  const ty = f.type || "";
  if (ty.startsWith("video/")) return "video";
  if (ty.startsWith("audio/")) return "audio";
  if (ty.startsWith("image/") && ty !== "image/gif" && ty !== "image/svg+xml") return "image";
  if (!ty || ty === "application/octet-stream") for (const k of Object.keys(EXT)) if (EXT[k].test(f.name)) return k;
  return null;
};

// ───────────── settings ─────────────
let enabled = true;
const loadSettings = () => chrome.storage.local.get(["lang", "enabled"], (v) => { setLang(v.lang); enabled = v.enabled !== false; });
loadSettings();
chrome.storage.onChanged.addListener(loadSettings);
const needsWork = (f) => enabled && f.size > LIMIT && kindOf(f) !== null;

// ───────────── compression orchestrator ─────────────
async function compressOne(file) {
  const kind = kindOf(file);
  const ses = new Session(file, kind);
  const ctx = { cancelled: false, cancel: null, ses };
  const ui = track(file.name, () => { ctx.cancelled = true; ctx.cancel && ctx.cancel(); });
  const prog = (p) => ui.set("compress", 0.02 + p * 0.95, { p: Math.round(p * 100) });
  let helper = null;
  try {
    ses.log("start", { kind, size: file.size });
    let out;
    if (kind === "image") out = await compressImage(file, TARGET, prog, ses);
    else {
      helper = await helperInfo();
      const fast = helper && helper.ffmpeg && helper.encoders.some((e) => e !== "libx264");
      const engines = [];
      if (fast) engines.push("helper");
      if (webSupported()) engines.push("web");
      if (helper && !fast && helper.ffmpeg) engines.push("helper");
      if (!engines.length) throw new Error("no engine available (WebCodecs missing, helper offline)");
      ses.log("engines", engines);
      let last;
      for (const e of engines) {
        try {
          ses.log("engine start", e);
          out = e === "helper" ? await compressViaHelper(file, kind, TARGET, prog, ses, ctx)
            : kind === "audio" ? await compressAudio(file, TARGET, prog, ses, ctx)
            : await compressVideo(file, TARGET, prog, ses, ctx);
          break;
        } catch (err) {
          if (err && err.cancelled || ctx.cancelled) throw new Cancelled();
          ses.log("engine failed", { e, err: String(err && err.message || err) });
          last = err;
        }
      }
      if (!out) throw last;
    }
    ses.log("done", { out: out.size });
    ui.end();
    return out;
  } catch (e) {
    if (e && e.cancelled || ctx.cancelled) { ui.end(); return file; }
    ses.setError(e);
    console.warn("[claude-compress] failed:", e);
    const invalid = /invalidated/.test(String(e && e.message));
    let report = null;
    if (!invalid) { report = await ses.build(helper); saveLastReport(report); }
    ui.fail(invalid ? "reload" : "failed", report);
    return file; // hand the original on; the page shows its normal message
  }
}
async function processFiles(list) {
  const out = [];
  for (const f of list) out.push(needsWork(f) ? await compressOne(f) : f);
  return out;
}
const toDT = (files) => { const dt = new DataTransfer(); files.forEach((f) => dt.items.add(f)); return dt; };

// ───────────── interception ─────────────
let replaying = false;
const replay = (fn) => { replaying = true; try { fn(); } finally { replaying = false; } };
const isFileInput = (x) => x instanceof HTMLInputElement && x.type === "file";

const onPick = (e) => {
  if (replaying || !isFileInput(e.target) || !e.target.files) return;
  const files = [...e.target.files];
  if (!files.some(needsWork)) return;
  e.stopImmediatePropagation();
  if (e.type !== "change") return; // swallow the early "input" event, handle on "change"
  const input = e.target;
  const finish = (res) => {
    try { input.files = toDT(res).files; } catch {}
    replay(() => {
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };
  processFiles(files).then(finish, () => finish(files));
};
const onDrop = (e) => {
  if (replaying || !e.dataTransfer) return;
  const files = [...e.dataTransfer.files];
  if (!files.some(needsWork)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  const target = e.target, init = { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY };
  replay(() => target.dispatchEvent(new DragEvent("dragleave", init)));
  const finish = (res) => replay(() => target.dispatchEvent(new DragEvent("drop", { ...init, dataTransfer: toDT(res) })));
  processFiles(files).then(finish, () => finish(files));
};
const onPaste = (e) => {
  if (replaying || !e.clipboardData) return;
  const files = [...e.clipboardData.files];
  if (!files.some(needsWork)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  const target = e.target;
  const finish = (res) => replay(() => target.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: toDT(res) })));
  processFiles(files).then(finish, () => finish(files));
};
window.addEventListener("change", onPick, true);
window.addEventListener("input", onPick, true);
window.addEventListener("drop", onDrop, true);
window.addEventListener("paste", onPaste, true);
