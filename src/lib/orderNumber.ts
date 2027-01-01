// The one short order number people see: in lists, on order pages and in
// emails. Links always use the full ID. Short numbers can repeat, so search
// shows every match instead of picking one.
export function orderNumber(orderId: string) {
  return orderId.slice(-8).toUpperCase();
}
