export type ManagementCollectionState = {
  total: number;
  visible: number;
  showEmpty: boolean;
  showRefreshing: boolean;
};

export function managementCollectionState({
  initialTotal,
  initialVisible,
  removedCount,
}: {
  initialTotal: number;
  initialVisible: number;
  removedCount: number;
}): ManagementCollectionState {
  const total = Math.max(0, initialTotal - removedCount);
  const visible = Math.max(0, initialVisible - removedCount);

  return {
    total,
    visible,
    showEmpty: total === 0,
    showRefreshing: total > 0 && visible === 0,
  };
}
