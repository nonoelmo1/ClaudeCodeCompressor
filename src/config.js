export const VERSION = "2.0.0";
// Where "Send report" opens a pre-filled GitHub issue.
export const GITHUB_REPO = "nonoelmo1/ClaudeCodeCompressor";
// Optional: an HTTPS endpoint that accepts the report as JSON via POST (also add it to host_permissions).
// Leave empty to use pre-filled GitHub issues only.
export const REPORT_ENDPOINT = "";
export const LIMIT = 29_900_000; // compress anything bigger than this (Claude's limit is 30 MB)
export const TARGET = 28_000_000; // aim a bit below the limit
export const HELPER_URL = "http://127.0.0.1:47615";
