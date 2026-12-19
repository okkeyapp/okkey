type NavRow = { id: string };

/** Insert the password-monitoring nav row (`id: "mon"`) after capsules (`id: "cap"`). */
export function mergePasswordMonitoringNavItem<T extends NavRow>(
  items: readonly T[],
  contribution: T,
): T[] {
  const without = items.filter((item) => item.id !== contribution.id && item.id !== "mon");
  const capsulesIndex = without.findIndex((item) => item.id === "cap");
  const next = [...without];
  const insertAt = capsulesIndex >= 0 ? capsulesIndex + 1 : without.length;
  next.splice(insertAt, 0, contribution);
  return next;
}
