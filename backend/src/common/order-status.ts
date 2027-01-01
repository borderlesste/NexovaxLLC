/** Cancellation still to be settled of a seller order (REQUESTED or APPROVED), if any. */
const OPEN_CANCELLATION = `(select x.status from public.nx_order_cancellations x where x.seller_order_id = so.id and x.status in ('REQUESTED','APPROVED') limit 1)`;

/**
 * The one status people see of a seller order (aliases `so` and `o`). The label of each row, the tabs and their
 * counters all come from here, so an order is in one tab only, the one its label says: an unpaid order is not
 * «Pagado» nor «Por preparar», and a cancelled one is not «Pendiente de pago».
 */
export const ORDER_STATUS_SQL = `case
    when so.lifecycle_status = 'CANCELLED' then 'CANCELLED'
    when ${OPEN_CANCELLATION} = 'REQUESTED' then 'CANCEL_REQUESTED'
    when ${OPEN_CANCELLATION} = 'APPROVED' then 'CANCELLING'
    when o.payment_status = 'PENDING' then 'PENDING_PAYMENT'
    when so.fulfillment_status = 'UNFULFILLED' then 'PAID'
    when so.fulfillment_status in ('PARTIALLY_FULFILLED','FULFILLED') then 'PREPARING'
    when so.fulfillment_status in ('PARTIALLY_SHIPPED','SHIPPED','PARTIALLY_DELIVERED') then 'SHIPPED'
    else so.fulfillment_status end`;
