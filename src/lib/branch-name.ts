/** An existing branch that a leading path of `branchName` would collide with in git. */
export function findBranchPrefixConflict(
  branchName: string,
  existingBranches: string[],
): string | null {
  return existingBranches.find((branch) => branchName.startsWith(`${branch}/`)) ?? null;
}

export function branchPrefixConflictError(conflict: string): string {
  return `Branch "${conflict}" already exists, so task branches can't start with "${conflict}/". Choose a different branch prefix or pattern.`;
}
