import { PRIVATE_GATEWAY } from "@/env/private"

// Read Frog's listings in the AI clients' own directories, the pages the website's MCP page links
// to (apps/www/src/lib/mcp/directory-links.ts in the monorepo).
export const CHATGPT_DIRECTORY_URL = PRIVATE_GATEWAY
  ? ""
  : "https://chatgpt.com/plugins/plugin_asdk_app_6a9e3034e4e48191b7588522549c6e8d"
export const CLAUDE_DIRECTORY_URL = PRIVATE_GATEWAY ? "" : "https://claude.ai/directory/read-frog"
