// Progress pill + error dialog, in a closed shadow root so the page can't see or style it.
import { t, isRtl } from "./i18n.js";
import { submitReport } from "./report.js";

let host, root, els;
const active = new Map();
const CSS = `
 *{box-sizing:border-box} .p{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:2147483647;display:flex;align-items:center;gap:10px;
  padding:9px 12px 9px 14px;border-radius:999px;background:#1f1e1d;color:#f0eee6;font:500 13px/1 system-ui,sans-serif;box-shadow:0 4px 18px #0006;max-width:92vw;white-space:nowrap}
 .s{width:14px;height:14px;border-radius:50%;border:2px solid #fff4;border-top-color:#d97757;animation:r .8s linear infinite;flex:none}
 .s.e{animation:none;border-color:#e5534b}.st{flex:none;font-variant-numeric:tabular-nums}
 .n{min-width:0;max-width:170px;overflow:hidden;text-overflow:ellipsis;opacity:.6}
 .b{width:60px;height:4px;border-radius:2px;background:#fff2;overflow:hidden;flex:none}.b i{display:block;height:100%;background:#d97757;width:0}
 button{font:inherit;color:inherit;background:#fff1;border:0;border-radius:999px;padding:5px 10px;cursor:pointer}button:hover{background:#fff3}
 .x{padding:3px 7px;opacity:.7}.pri{background:#d97757;color:#1f1e1d}.pri:hover{background:#e58a6b}
 .ov{position:fixed;inset:0;z-index:2147483647;background:#0007;display:flex;align-items:center;justify-content:center;font:14px/1.5 system-ui,sans-serif}
 .d{width:min(560px,92vw);max-height:86vh;overflow:auto;background:#1f1e1d;color:#f0eee6;border-radius:14px;padding:20px;box-shadow:0 12px 40px #000a}
 .d h2{margin:0 0 8px;font-size:17px}.d p{margin:8px 0}.d small{opacity:.7;display:block}
 textarea{width:100%;height:150px;margin-top:8px;background:#141413;color:#c9c5b8;border:1px solid #fff2;border-radius:8px;padding:8px;font:11px/1.4 ui-monospace,monospace;resize:vertical}
 .row{display:flex;gap:8px;margin-top:12px;justify-content:flex-end;flex-wrap:wrap}.msg{color:#8fd19e;margin-top:8px}
 @keyframes r{to{transform:rotate(1turn)}}`;

function ensure() {
  if (host) return;
  host = document.createElement("div");
  root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `<style>${CSS}</style><div class="p"><div class="s"></div><span class="st"></span><span class="n"></span><div class="b"><i></i></div><button class="det"></button><button class="x" title="">✕</button></div>`;
  els = { p: root.querySelector(".p"), st: root.querySelector(".st"), n: root.querySelector(".n"), bar: root.querySelector(".b i"),
    b: root.querySelector(".b"), s: root.querySelector(".s"), det: root.querySelector(".det"), x: root.querySelector(".x") };
  els.x.onclick = () => { const j = [...active.values()][0]; if (j) j.close(); };
  els.det.onclick = () => { const j = [...active.values()][0]; if (j && j.report) showDialog(j.report); };
}
function render() {
  ensure();
  if (!active.size) return host.remove();
  const j = [...active.values()][0];
  els.p.dir = isRtl() ? "rtl" : "ltr";
  els.st.textContent = t(j.key, j.vars);
  els.n.textContent = j.name;
  els.bar.style.width = Math.round(j.pct * 100) + "%";
  els.b.style.display = j.err ? "none" : "";
  els.s.className = "s" + (j.err ? " e" : "");
  els.det.textContent = t("details");
  els.det.style.display = j.report ? "" : "none";
  els.x.title = t("cancel");
  if (!host.isConnected) document.documentElement.appendChild(host);
}

/** onCancel is called when the user clicks ✕ while working. */
export function track(name, onCancel) {
  const k = Symbol();
  const job = { name, key: "prep", vars: null, pct: 0, err: false, report: null,
    close() { if (!job.err && onCancel) onCancel(); handle.end(); } };
  active.set(k, job);
  render();
  const handle = {
    set(key, pct, vars) { job.key = key; job.vars = vars; if (pct != null) job.pct = pct; render(); },
    end() { active.delete(k); render(); },
    fail(key, report) { job.key = key; job.err = true; job.report = report; render(); setTimeout(() => handle.end(), report ? 30000 : 6000); },
  };
  return handle;
}

export function showDialog(reportText) {
  ensure();
  const ov = document.createElement("div");
  ov.className = "ov";
  ov.dir = isRtl() ? "rtl" : "ltr";
  ov.innerHTML = `<div class="d"><h2></h2><p class="a"></p><small class="pv"></small><textarea readonly></textarea><div class="msg"></div>
    <div class="row"><button class="cl"></button><button class="cp"></button><button class="sn pri"></button></div></div>`;
  const q = (s) => ov.querySelector(s);
  q("h2").textContent = t("dlgTitle");
  q(".a").textContent = t("dlgText");
  q(".pv").textContent = t("dlgPrivacy");
  q("textarea").value = reportText;
  q(".cl").textContent = t("close");
  q(".cp").textContent = t("copy");
  q(".sn").textContent = t("send");
  q(".cl").onclick = () => ov.remove();
  ov.onclick = (e) => { if (e.target === ov) ov.remove(); };
  q(".cp").onclick = async () => { try { await navigator.clipboard.writeText(reportText); q(".msg").textContent = t("copied"); } catch {} };
  q(".sn").onclick = async () => {
    const r = await submitReport(reportText, (u) => window.open(u, "_blank", "noopener"));
    q(".msg").textContent = r === "issue" ? t("sent") : t("sent");
  };
  root.appendChild(ov);
}
