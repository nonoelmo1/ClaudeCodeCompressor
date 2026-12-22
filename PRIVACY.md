# Privacy

Claude Auto-Compress processes your files **locally**, in your browser (or, if you installed the optional helper, on your own machine via `127.0.0.1`). It has no analytics, no telemetry and no server of its own. Files are never uploaded anywhere by this extension — they go to claude.ai exactly as they would without it, only smaller.

It stores locally (`chrome.storage.local`): your language and on/off setting, a random salt used for file-name anonymization, and the last problem report.

A problem report is only created when a compression fails, is shown to you in full, and is only sent if you press "Send report". It contains an error/step log, anonymized file name (extension kept), file type and size, browser/OS version, CPU core count, GPU name and codec support. It never contains file contents or the original file name.
