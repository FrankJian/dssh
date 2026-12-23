// Transcribed from the user's 2026-12-10 screenshot; not a raw PTY recording.
// The startup banner is absent and the selected row uses U+276F (❯).
export const claudeQuestionPanel = [
  '❯ 使用 askuserquestion 向我提个问题，中午吃了什么',
  '  Thought for 3s',
  '────────────────────────────────────────────────────',
  '□ 午餐',
  '',
  '中午吃了什么？',
  '',
  '❯ 1. 米饭/面食',
  '     中餐主食为主，比如米饭配菜、面条、饺子等',
  '  2. 快餐/外卖',
  '     汉堡、披萨、便当或点的外卖',
  '  3. 沙拉/轻食',
  '     沙拉、三明治、水果等清淡饮食',
  '  4. 还没吃',
  '     中午还没吃，或者打算晚点再吃',
  '  5. Type something.',
  '────────────────────────────────────────────────────',
  '',
  '  6. Chat about this',
  '',
  'Enter to select · ↑/↓ to navigate · Esc to cancel',
].join('\r\n');

// Structural footer and NBSP composer transcribed from the local 2.1.357 screen.
// Conversation text, paths and model/account configuration are omitted.
export const claudeCompletedTurn = [
  'Claude Code v2.1.357',
  '',
  '✻ Cogitated for 1s · done 8:34 PM',
  '',
  '────────────────────────────────────────────────────',
  '❯\u00a0 ',
  '────────────────────────────────────────────────────',
  '  ⏵⏵ auto mode on (shift+tab to cycle)',
].join('\r\n');
