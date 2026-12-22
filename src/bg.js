export const bg = (msg) =>
  new Promise((res, rej) => {
    try {
      chrome.runtime.sendMessage(msg, (r) => {
        if (chrome.runtime.lastError) rej(new Error(chrome.runtime.lastError.message));
        else if (r && r.error) rej(new Error(r.error));
        else res(r);
      });
    } catch (e) { rej(e); }
  });
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export class Cancelled extends Error { constructor() { super("cancelled"); this.cancelled = true; } }
