// Synthetic independent transfer records for one order. The lab seeds
// separate receipt digests and checks the complete set again under lock.
export function correctionInventory(count, corrected = [1, count]) {
  const orderId = "oldreview", transferId = "tr_inventory", chargeId = "ch_oldreview";
  const destination = "acct_inventory";
  const original = { id:transferId, object:"transfer", amount:count*100+1, amount_reversed:count*100,
    reversed:false, currency:"usd", created:1, balance_transaction:"txn_inventory", livemode:false,
    destination, source_transaction:chargeId };
  const labels = [], corrections = [];
  const records = {original, deductions:[], repayments:[], reversals:[], fixes:[]};
  const affected = new Set(corrected);
  for (let i=1; i<=count; i++) {
    const packageId = "00000000-0000-4000-8000-"+String(i).padStart(12,"0");
    const reversalId = "trr_deduct"+i, repaymentId = "tr_repay"+i;
    const reversedCents = affected.has(i) ? 25 : 0;
    labels.push({packageId, reversalId, repaymentId, cents:100, currency:"usd"});
    const deduction = { id:reversalId, object:"transfer_reversal", transfer:transferId, created:2,
      amount:100, currency:"usd", source_refund:null, balance_transaction:"txn_deduct"+i,
      metadata:{orderId,reason:"label_cost_deduction"} };
    const repayment = { ...original, id:repaymentId, amount:100, amount_reversed:reversedCents,
      source_transaction:null, created:3, balance_transaction:"txn_repay"+i,
      metadata:{orderId,transferId,reversalId,reason:"postage_reimbursement"} };
    records.deductions.push(deduction);
    records.repayments.push(repayment);
    if (!reversedCents) continue;
    const repaymentReversalId = "trr_returned"+i, correctionId = "tr_corrected"+i;
    corrections.push({packageId, reversedCents, repaymentReversalId, correctionId});
    records.reversals.push({...deduction, id:repaymentReversalId, transfer:repaymentId,
      amount:reversedCents, created:4, balance_transaction:"txn_returned"+i});
    records.fixes.push({...repayment, id:correctionId, amount:reversedCents, amount_reversed:0,
      created:5, balance_transaction:"txn_corrected"+i,
      metadata:{reason:"postage_correction",orderId,packageId,repaymentId,repaymentReversalId}});
  }
  return {input:{orderId,transferId,chargeId,destination,live:false,labels,corrections},records};
}
