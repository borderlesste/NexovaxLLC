// Page of the order: dates and steps of the progress bar, and the carrier events in the marketplace's words.
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { readFileSync } from 'fs';
import { join } from 'path';
import { carrierEventText, isPackageMoving } from '../src/common/carrier-events';
import { HUB_CARRIER } from '../src/hubs/hub-delivery';
import { OrdersService } from '../src/orders/orders.service';
import { ShippingService } from '../src/shipping/shipping.service';

const ev = (status: string, substatus: string | null, detail: string, at: string, city = '') => ({ status, substatus, detail, at, city });
/** What USPS sent for a real order, in the order it happened. */
const USPS = [
  ev('PRE_TRANSIT', 'information_received', 'SHIPPING LBL CREATED  USPS AWAITS ITEM', '2026-12-26T16:02:13Z', 'Reading'),
  ev('IN_TRANSIT', 'package_accepted', 'USPS IN POSSESSION OF ITEM', '2026-12-26T19:19:09Z', 'Reading'),
  ev('IN_TRANSIT', 'package_departed', 'DEPART POST OFFICE', '2026-12-26T23:24:04Z', 'Reading'),
  ev('IN_TRANSIT', 'package_processed', 'PROCESSED THROUGH USPS FACILITY', '2026-12-27T02:56:02Z'),
  ev('IN_TRANSIT', 'information_received', 'PRE-SHIPMENT INFO SENT  USPS AWAITS ITEM', '2026-12-27T07:27:16Z'),
  ev('IN_TRANSIT', 'package_arrived', 'ARRIVAL AT UNIT', '2026-12-27T17:07:57Z', 'Harrisburg'),
];
const order = { paid_at: '2026-12-26T14:52:31Z', fulfillment_status: 'SHIPPED', updated_at: '2026-12-27T17:30:00Z' };
const PREPARED = '2026-12-26T15:39:47Z';
const shipment = (events: any[], over: any = {}) => ({ shipped_at: '2026-12-26T16:02:13Z', delivered_at: null, actual_carrier_code: 'USPS', events, ...over });
const orders = new OrdersService(null!, null!, null!, null!, null!) as any;
const timeline = (o: any, ships: any[], prepared: string | null = PREPARED, pickup = false, hub = false) => {
  const r = orders.buildTimeline(o, ships, prepared, pickup, hub);
  return { current: r.current, at: Object.fromEntries(r.steps.map((s: any) => [s.code, s.at])), done: r.steps.filter((s: any) => s.done).map((s: any) => s.code), steps: r.steps };
};

describe('progress bar of an order', () => {
  it('dates «Preparando» when the store prepared it, not on the last change of the order', () => {
    expect(timeline(order, [shipment(USPS)]).at.PREPARING).toBe(PREPARED);
  });

  it('marks «Preparando» without a date when it is unknown', () => {
    const r = timeline({ ...order, fulfillment_status: 'FULFILLED' }, [], null);
    expect(r).toMatchObject({ current: 'PREPARING', done: ['CONFIRMED', 'PREPARING'] });
    expect(r.at.PREPARING).toBeNull();
    expect(r.steps[1]).not.toHaveProperty('reached');
  });

  it('forgets a preparation that was undone', () => {
    expect(timeline({ ...order, fulfillment_status: 'UNFULFILLED' }, [])).toMatchObject({ current: 'CONFIRMED', at: { PREPARING: null } });
  });

  it('goes to «En ruta» when the carrier has the package', () => {
    const r = timeline(order, [shipment(USPS)]);
    expect(r.current).toBe('OUT_FOR_DELIVERY');
    expect(r.at.OUT_FOR_DELIVERY).toBe('2026-12-26T19:19:09Z');
  });

  it('stays at «Enviado» with only the label, a data notice or the dispatch of the store', () => {
    for (const events of [[USPS[0]], [USPS[0], USPS[4]], [ev('IN_TRANSIT', null, 'El vendedor despachó el paquete con DHL.', '2026-12-26T16:02:13Z')]])
      expect(timeline(order, [shipment(events)]).current).toBe('SHIPPED');
  });

  it('follows the later updates of a store without automatic tracking', () => {
    const events = [ev('IN_TRANSIT', null, 'El vendedor despachó el paquete con DHL.', '2026-12-26T16:02:13Z'), ev('IN_TRANSIT', null, 'El paquete está en tránsito.', '2026-12-27T10:00:00Z')];
    expect(timeline(order, [shipment(events)])).toMatchObject({ current: 'OUT_FOR_DELIVERY', at: { OUT_FOR_DELIVERY: '2026-12-27T10:00:00Z' } });
  });

  it('keeps store pickup and Hub orders as they were', () => {
    const ready = ev('IN_TRANSIT', null, 'La tienda dejó el pedido listo para retirar.', '2026-12-26T16:02:13Z');
    expect(timeline(order, [shipment([ready], { actual_carrier_code: 'PICKUP' })], PREPARED, true).current).toBe('SHIPPED');
    const toHub = ev('IN_TRANSIT', null, 'La tienda envió el paquete al Hub.', '2026-12-26T16:02:13Z');
    const atHub = ev('OUT_FOR_DELIVERY', null, 'El paquete llegó al Hub y está listo para retirar.', '2026-12-27T16:02:13Z');
    const hub = (events: any[]) => timeline(order, [shipment(events, { actual_carrier_code: HUB_CARRIER })], PREPARED, false, true).current;
    expect(hub([toHub])).toBe('SHIPPED');
    expect(hub([toHub, atHub])).toBe('OUT_FOR_DELIVERY');
  });
});

describe('carrier events', () => {
  it('says what happened instead of the text of USPS', () => {
    expect(USPS.map((e) => carrierEventText(e).detail)).toEqual([
      'La etiqueta está creada. La transportadora espera el paquete.',
      'La transportadora recibió el paquete.',
      'El paquete salió de la oficina de correos.',
      'El paquete fue procesado en un centro de la transportadora.',
      'Aviso automático con los datos del envío. No es un movimiento del paquete.',
      'El paquete llegó a la oficina de correos que hace la entrega.',
    ]);
    expect(carrierEventText(USPS[4])).toMatchObject({ label: 'Aviso de envío', notice: true });
    expect(carrierEventText({ ...USPS[4], status: 'PRE_TRANSIT' })).toMatchObject({ label: 'Aviso de envío' });
    expect(carrierEventText(USPS[0])).not.toHaveProperty('label');
  });

  it('keeps the text of events without a known code', () => {
    for (const substatus of [null, 'other']) expect(carrierEventText(ev('IN_TRANSIT', substatus, 'CUSTOMS CLEARANCE', ''))).toEqual({ detail: 'CUSTOMS CLEARANCE' });
    expect(isPackageMoving(ev('EXCEPTION', null, '', ''))).toBe(false);
  });

  it('has every sentence in the five languages', () => {
    const src = readFileSync(join(__dirname, '../src/common/carrier-events.ts'), 'utf8').replace(/^\s*(\/\*\*|\*|\/\/).*$/gm, '');
    const texts = [...src.matchAll(/'([A-ZÁÉÍÓÚ][^']* [^']*)'/g)].map((m) => m[1]);
    expect(texts.length).toBeGreaterThanOrEqual(30);
    const dir = join(__dirname, '../../frontend/src/lib/i18n');
    const load = (...f: string[]) => Object.assign({}, ...f.map((x) => JSON.parse(readFileSync(join(dir, `${x}.json`), 'utf8'))));
    for (const dict of [load('en-1', 'en-2', 'en-3', 'en-4', 'en-5'), load('fr'), load('ht'), load('pt')]) expect(texts.filter((x) => !dict[x])).toEqual([]);
  });

  it('saves a data notice sent as TRANSIT as not yet in transit', async () => {
    const exec = jest.fn();
    const db = { tx: (run: any) => run({}), exec, one: jest.fn((sql: string) => Promise.resolve(sql.includes('for update') ? { status: 'READY_TO_SHIP', shipped_at: null, current_status: 'PRE_TRANSIT', platform_label: 'x' } : null)) };
    const svc = Object.assign(Object.create(ShippingService.prototype), { db, logger: { warn: jest.fn() } });
    const e = (substatus: string) => ({ status: 'IN_TRANSIT', providerStatus: 'TRANSIT', substatus, detail: 'x', at: '2026-12-27T07:27:16Z', objectId: substatus });
    await svc.applyTrack({ id: 't', shipment_id: 's', order_id: 'o' }, [e('information_received'), e('package_accepted')]);
    expect(exec.mock.calls.map(([, p]) => p[2])).toEqual(['PRE_TRANSIT', 'IN_TRANSIT']);
  });
});
