/**
 * Carrier (Shippo) tracking events in the marketplace's words. The carrier writes its own English text
 * («ARRIVAL AT UNIT»); Shippo also classifies each event with a stable code (`substatus`), which is what
 * decides the sentence here. Events without a known code keep the text of the carrier.
 * https://docs.goshippo.com/tracking/tracking
 */
export interface TrackingEventRow {
  status: string;
  at: string;
  detail: string | null;
  city: string | null;
  substatus?: string | null;
}

const SENTENCES: Record<string, string> = {
  address_issue: 'Hay un problema con la dirección de entrega. Contacta a la transportadora.',
  contact_carrier: 'La transportadora necesita más información. Contáctala.',
  delayed: 'La entrega está retrasada.',
  delivery_attempted: 'La transportadora intentó entregar el paquete y no pudo.',
  delivery_rescheduled: 'La entrega fue reprogramada.',
  delivery_scheduled: 'La entrega está programada.',
  location_inaccessible: 'La transportadora no pudo acceder al lugar de entrega.',
  notice_left: 'La transportadora intentó entregar el paquete y dejó un aviso.',
  out_for_delivery: 'El paquete salió a entrega.',
  package_accepted: 'La transportadora recibió el paquete.',
  package_arrived: 'El paquete llegó a un centro de la transportadora.',
  package_damaged: 'El paquete está dañado. Contacta a la transportadora.',
  package_departed: 'El paquete salió de un centro de la transportadora.',
  package_forwarded: 'El paquete fue reenviado.',
  package_held: 'La transportadora tiene retenido el paquete. Contáctala.',
  package_processed: 'El paquete fue procesado en un centro de la transportadora.',
  package_processing: 'El paquete se está procesando en un centro de la transportadora.',
  pickup_available: 'El paquete está listo para recoger en la transportadora.',
  reschedule_delivery: 'Contacta a la transportadora para reprogramar la entrega.',
  delivered: 'La transportadora entregó el paquete.',
  return_to_sender: 'El paquete vuelve al remitente.',
  package_unclaimed: 'Nadie reclamó el paquete.',
  package_undeliverable: 'La transportadora no puede entregar el paquete.',
  package_disposed: 'La transportadora desechó el paquete.',
  package_lost: 'El paquete se perdió. Contacta a la transportadora.',
};
/** USPS texts that say more than their code: the post office, not a sorting center. */
const POST_OFFICE: [RegExp, string][] = [
  [/^(ARRIVAL AT UNIT|ARRIVED AT POST OFFICE)\b/i, 'El paquete llegó a la oficina de correos que hace la entrega.'],
  [/^DEPART(ED)? POST OFFICE\b/i, 'El paquete salió de la oficina de correos.'],
];
const LABEL_CREATED = 'La etiqueta está creada. La transportadora espera el paquete.';
const NOTICE = 'Aviso automático con los datos del envío. No es un movimiento del paquete.';
export const NOTICE_LABEL = 'Aviso de envío';

/** The carrier only received the data of the shipment: the package did not move, whatever status it came with. */
export const isDataNotice = (substatus: string | null | undefined) => substatus === 'information_received';

/** `label` is only set when the event must not read as its status; `notice` marks events that are not movements. */
export function carrierEventText(e: TrackingEventRow): { label?: string; detail: string | null; notice?: true } {
  if (isDataNotice(e.substatus))
    return e.status === 'PRE_TRANSIT' && !/^PRE-?SHIPMENT/i.test(e.detail ?? '') ? { detail: LABEL_CREATED } : { label: NOTICE_LABEL, detail: NOTICE, notice: true };
  const office = e.substatus ? POST_OFFICE.find(([re]) => re.test(e.detail ?? '')) : undefined;
  return { detail: office?.[1] ?? SENTENCES[e.substatus ?? ''] ?? e.detail };
}

/** The package is on its way: scanned by the carrier or moved on by the store after dispatching it. */
export const isPackageMoving = (e: TrackingEventRow) =>
  e.status === 'OUT_FOR_DELIVERY' || (e.status === 'IN_TRANSIT' && !isDataNotice(e.substatus) && !/^El vendedor despachó el paquete con /.test(e.detail ?? ''));
