<div align="center">

# Claude Auto-Compress

**⚠️ this sh\*t's 100% AI ⚠️**

Too big for Claude? Not anymore.<br>
A browser extension that shrinks videos, audio and images under Claude's 30 MB upload limit, automatically.

</div>

## Install

1. [**Download the ZIP**](../../archive/refs/heads/main.zip) and unzip it.
2. Open `chrome://extensions` (or `brave://extensions`, `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and pick the `extension` folder.

Done. Reload claude.ai and drop in a big file.

## What it does

- Picks up files you select, drag in or paste on claude.ai. Anything under the limit is left alone.
- Compresses locally in your browser. Nothing leaves your machine ([privacy](PRIVACY.md)).
- Shows a small progress pill, then the upload just continues.
- If something fails, your original file goes through untouched.

Works in any Chromium browser (Chrome, Brave, Edge, Opera, Vivaldi).

<details>
<summary>Optional: faster GPU encoding</summary>

Install the tiny local helper (needs Python 3 + ffmpeg). The extension uses it automatically.

```bash
./install.sh      # Linux / macOS
./install.ps1     # Windows
./uninstall.sh    # remove
```
</details>

<details>
<summary>Build from source</summary>

```bash
npm install && npm run build
```
Built with [Mediabunny](https://github.com/Vanilagy/mediabunny) (MPL-2.0).
</details>

## License

MIT
