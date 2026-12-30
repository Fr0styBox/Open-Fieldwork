export function removesLastAdministrator(
  current: { role: string; active: boolean },
  change: { role?: string; active?: boolean },
  activeAdministratorCount: number,
) {
  const removesAdministrator =
    current.role === 'ADMIN' &&
    current.active &&
    ((change.role !== undefined && change.role !== 'ADMIN') || change.active === false);
  return removesAdministrator && activeAdministratorCount <= 1;
}
