/** Kimi's project MCP/trust flow is only supported by the pinned Docker image. */
export function isAgentSupportedInMode(
  agentDefId: string | undefined,
  dockerMode = false,
): boolean {
  return dockerMode || agentDefId !== 'kimi';
}
