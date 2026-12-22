import { VERSION } from "./config.js";
import { setLang, t, isRtl, NAMES, LANG_CODES, pickLang } from "./i18n.js";
import { loadLastReport, submitReport } from "./report.js";

const $ = (id) => document.getElementById(id);
const store = chrome.storage.local;

async function bestCodec() {
  if (typeof VideoEncoder === "undefined") return null;
  for (const [n, c] of [["H.264", "avc1.640028"], ["VP9", "vp09.00.10.08"], ["AV1", "av01.0.04M.08"]]) {
    try { if ((await VideoEncoder.isConfigSupported({ codec: c, width: 1280, height: 720, bitrate: 2e6, framerate: 30 })).supported) return n; } catch {}
  }
  return null;
}

async function paint() {
  const s = await new Promise((r) => store.get(["lang", "enabled"], r));
  setLang(s.lang);
  document.documentElement.dir = isRtl() ? "rtl" : "ltr";
  $("lblLang").textContent = t("pLang");
  $("lblOn").textContent = t("pEnabled");
  $("lblLast").textContent = t("pLast");
  $("report").textContent = t("pReport");
  $("on").checked = s.enabled !== false;
  const sel = $("lang");
  if (!sel.options.length) {
    sel.add(new Option(t("pAuto"), "auto"));
    for (const c of LANG_CODES) sel.add(new Option(NAMES[c], c));
  } else sel.options[0].text = t("pAuto");
  sel.value = s.lang || "auto";

  const codec = await bestCodec();
  let helper = null;
  try { helper = await Promise.race([chrome.runtime.sendMessage({ op: "ping" }), new Promise((r) => setTimeout(r, 1200))]); } catch {}
  const hOk = helper && helper.ok && helper.ffmpeg && helper.encoders && helper.encoders.length;
  $("dot").className = "dot " + (codec || hOk ? "ok" : "bad");
  $("status").textContent = codec || hOk ? t("pReady") : t("pNoCodec");
  $("info").textContent = [codec && `WebCodecs: ${codec}`, hOk && `${t("pHelper")}: ${helper.encoders[0]}`, "v" + VERSION].filter(Boolean).join(" · ");
  const last = await loadLastReport();
  $("last").textContent = last ? (JSON.parse(last).error?.message || "—").slice(0, 160) : t("pNone");
  $("report").style.display = last ? "" : "none";
  $("report").onclick = async () => { await submitReport(last, (u) => chrome.tabs.create({ url: u })); };
}
$("lang").onchange = (e) => store.set({ lang: e.target.value }, paint);
$("on").onchange = (e) => store.set({ enabled: e.target.checked });
paint();
