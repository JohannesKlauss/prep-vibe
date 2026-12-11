import type { NotePath } from "../../workspace/campaign-workspace";

function findCycle(
  start: NotePath,
  parents: ReadonlyMap<NotePath, NotePath>,
  visited: Set<NotePath>,
) {
  const chain = new Map<NotePath, number>();

  for (let path: NotePath | undefined = start; path !== undefined; path = parents.get(path)) {
    if (visited.has(path)) {
      const cycleStart = chain.get(path);

      return cycleStart === undefined ? [] : [...chain.keys()].slice(cycleStart);
    }

    chain.set(path, chain.size);
    visited.add(path);
  }

  return [];
}

function cycleMembers(parents: ReadonlyMap<NotePath, NotePath>) {
  const visited = new Set<NotePath>();
  const cyclic = new Set<NotePath>();

  for (const start of parents.keys()) {
    for (const member of findCycle(start, parents, visited)) cyclic.add(member);
  }

  return cyclic;
}

function indexChildren(parents: ReadonlyMap<NotePath, NotePath>) {
  const children = new Map<NotePath, NotePath[]>();

  for (const [child, parent] of parents) {
    const siblings = children.get(parent);

    if (siblings) siblings.push(child);
    else children.set(parent, [child]);
  }

  return children;
}

function selfAndDescendants(path: NotePath, children: ReadonlyMap<NotePath, readonly NotePath[]>) {
  const descendants = new Set<NotePath>();
  const pending = [path];

  for (let next: NotePath | undefined; (next = pending.pop()) !== undefined;) {
    if (descendants.has(next)) continue;

    descendants.add(next);

    for (const child of children.get(next) ?? []) pending.push(child);
  }

  return descendants;
}

export function indexParentEdges(parents: ReadonlyMap<NotePath, NotePath>) {
  const cyclic = cycleMembers(parents);
  const children = indexChildren(parents);

  return {
    formsCycle: (path: NotePath) => cyclic.has(path),
    childrenOf: (path: NotePath) => children.get(path)?.filter((child) => !cyclic.has(child)) ?? [],
    selfAndDescendants: (path: NotePath) => selfAndDescendants(path, children),
  };
}
