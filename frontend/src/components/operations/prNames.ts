/**
 * prNames — how the pull request pages write a repository and a branch in a
 * row. One rule, so a change has the same name on both of them.
 */

/**
 * `qontinui/qontinui-coord` → `coord`: the owner, and its name repeated in
 * front of the repository, tell rows apart from nothing. The full name stays in
 * the title.
 */
export function repoShortName(repo: string): string {
  const slash = repo.indexOf("/");
  if (slash === -1) return repo;
  const prefix = `${repo.slice(0, slash)}-`;
  const name = repo.slice(slash + 1);
  return name.startsWith(prefix) && name.length > prefix.length
    ? name.slice(prefix.length)
    : name;
}

/**
 * A branch without the `agent/<device>-<allocation>/` prefix every allocated
 * branch carries. Those ids say nothing about the change and push what does
 * out of a truncated row. Any other branch is shown whole.
 */
export function branchTitle(branch: string): string {
  return branch.replace(/^agent\/[0-9a-f]+-[0-9a-f]+\/(?=.)/, "");
}
