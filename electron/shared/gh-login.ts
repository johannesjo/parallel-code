/** Logs the GitHub CLI in. It asks questions, so it needs a terminal. */
export const GH_LOGIN_COMMAND = 'gh auth login';

/** What every GitHub feature says while gh has no account it can use. */
export const GH_LOGGED_OUT_MESSAGE = `GitHub CLI is not logged in. Run "${GH_LOGIN_COMMAND}" in a terminal, then try again.`;

/** Whether an error says so, whatever IPC or the feature put before it. */
export function saysGhLoggedOut(message: string): boolean {
  return message.includes(GH_LOGGED_OUT_MESSAGE);
}
