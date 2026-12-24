import { t } from './i18n';
import type { Tone } from './status';
import { fmtDay } from './utils';

/** Pickup points («Hubs»): labels shared by Mi cuenta → Hub and Admin → Hubs (API codes in backend/src/hubs/hub-program.ts). */
export const HUB_FILE_KINDS = ['EXTERIOR', 'INTERIOR', 'ID_DOCUMENT', 'CONTACT_PHOTO'] as const;
export type HubFileKind = (typeof HUB_FILE_KINDS)[number];
export const HUB_IDENTITY_KINDS: HubFileKind[] = ['ID_DOCUMENT', 'CONTACT_PHOTO'];
export const HUB_CHANGE_REASONS = ['PHOTOS', 'DOCUMENT', 'ADDRESS', 'CONTACT', 'HOURS_CAPACITY', 'OTHER'] as const;
export const HUB_REJECT_REASONS = ['UNVERIFIED', 'MISMATCH', 'REQUIREMENTS', 'AREA_COVERED', 'OTHER'] as const;

export type HubFile = { id: string; kind: HubFileKind; name: string; mime: string; size: number };
export type HoursRange = { day: number; open: string; close: string };

export const hubFileLabel = (k: string) =>
  ({
    EXTERIOR: t('Exterior del local'),
    INTERIOR: t('Interior del local'),
    ID_DOCUMENT: t('Documento de identidad del responsable'),
    CONTACT_PHOTO: t('Foto del responsable'),
  })[k] ?? k;

export const hubFileHint = (k: string) =>
  ({
    EXTERIOR: t('La fachada completa, con la entrada y el letrero si lo hay.'),
    INTERIOR: t('El lugar donde guardarías los paquetes.'),
    ID_DOCUMENT: t('Cédula, pasaporte o licencia vigente. Incluye el frente y el reverso.'),
    CONTACT_PHOTO: t('Una foto reciente del rostro, sin gafas de sol ni gorra.'),
  })[k] ?? '';

export const hubReasonLabel = (c?: string | null) =>
  ({
    PHOTOS: t('Las fotos del local no se ven bien o faltan.'),
    DOCUMENT: t('El documento de identidad no se lee bien, está vencido o falta una parte.'),
    ADDRESS: t('La dirección está incompleta o no pudimos ubicarla.'),
    CONTACT: t('No pudimos hablar contigo en el teléfono que indicaste.'),
    HOURS_CAPACITY: t('Hay que corregir el horario o la capacidad.'),
    UNVERIFIED: t('No pudimos confirmar la información del punto.'),
    MISMATCH: t('Los datos de la solicitud no coinciden con lo que comprobamos.'),
    REQUIREMENTS: t('El local no reúne lo necesario para guardar paquetes.'),
    AREA_COVERED: t('Ya tenemos suficientes Hubs en esa zona.'),
    OTHER: t('Otro motivo.'),
  })[c ?? ''] ?? '';

/** What the person reads: the reason, or only the note when the reason is «other». */
export const hubReasonText = (reason?: string | null, note?: string | null) => [reason === 'OTHER' ? '' : hubReasonLabel(reason), note?.trim() ?? ''].filter(Boolean).join(' ');

export const hubApplicationStatus = (s?: string | null): [string, Tone] =>
  (({
    PENDING: [t('En revisión'), 'amber'],
    CHANGES_REQUESTED: [t('Por corregir'), 'blue'],
    APPROVED: [t('Aprobada'), 'green'],
    REJECTED: [t('Rechazada'), 'red'],
    CANCELLED: [t('Retirada'), 'gray'],
  }) as Record<string, [string, Tone]>)[s ?? ''] ?? ['—', 'gray'];

export const hubStatus = (s?: string | null): [string, Tone] =>
  (({ ACTIVE: [t('Activo'), 'green'], SUSPENDED: [t('Suspendido'), 'amber'], CLOSED: [t('Cerrado'), 'gray'] }) as Record<string, [string, Tone]>)[s ?? ''] ?? ['—', 'gray'];

export const hubCheckLabel = (c: string) =>
  ({
    CALLED: t('Hablé con el responsable en el teléfono que indicó.'),
    ADDRESS: t('Comprobé que la dirección existe y que el punto está ahí.'),
    PHOTOS: t('Las fotos corresponden al local y muestran dónde se guardarán los paquetes.'),
    IDENTITY: t('El documento está vigente y coincide con la foto y el nombre del responsable.'),
  })[c] ?? c;

export const hubEventLabel = (a: string) =>
  ({
    SUBMIT: t('Solicitud enviada'), RESUBMIT: t('Solicitud corregida y enviada de nuevo'), CANCEL: t('Retirada por la persona'), VIEW_FILE: t('Archivo abierto'),
    PURGE_FILE: t('Archivo borrado'), CHECKS: t('Comprobaciones actualizadas'), REQUEST_CHANGES: t('Corrección pedida'), APPROVE: t('Aprobada'), REJECT: t('Rechazada'),
    EDIT: t('Datos cambiados'), LIMITS: t('Límites cambiados'), SUSPEND: t('Hub suspendido'), REACTIVATE: t('Hub reactivado'), CLOSE: t('Hub cerrado'),
  })[a] ?? a;

// ------------------------------------------------------------------ packages (codes in backend/src/hubs/hub-delivery.ts)
export const HUB_SIZES = ['S', 'M', 'L'] as const;
export type HubSize = (typeof HUB_SIZES)[number];
export type HubPlace = { name: string; countryCode: string; region?: string | null; city: string; sector: string; addressLine: string; reference?: string | null; phone?: string; hours?: HoursRange[] };

export const hubSizeLabel = (s?: string | null) => ({ S: t('Pequeño'), M: t('Mediano'), L: t('Grande') })[s ?? ''] ?? '—';
export const hubSizeHint = (s: HubSize) =>
  ({ S: t('Cabe en una caja de zapatos.'), M: t('Cabe en una caja de microondas.'), L: t('Más grande, pero una persona puede cargarlo.') })[s];

export const hubPackageStatus = (s?: string | null): [string, Tone] =>
  (({
    CREATED: [t('Por enviar'), 'amber'],
    SENT: [t('En camino al Hub'), 'blue'],
    AT_HUB: [t('Listo para retirar'), 'violet'],
    DELIVERED: [t('Entregado'), 'green'],
    TO_RETURN: [t('Por devolver a la tienda'), 'amber'],
    RETURNED: [t('Devuelto a la tienda'), 'gray'],
    CANCELLED: [t('Cancelado'), 'gray'],
    LOST: [t('Perdido'), 'red'],
  }) as Record<string, [string, Tone]>)[s ?? ''] ?? ['—', 'gray'];

/** Why the team has to look at a package. */
export const hubAttentionLabel = (r: string) =>
  ({ LOCKED: t('Bloqueado por códigos incorrectos'), DAMAGED: t('Llegó dañado'), NOT_COLLECTED: t('No lo retiraron'), LATE: t('No ha llegado al Hub') })[r] ?? r;

export const hubPhotoLabel = (k: string) => ({ DROPOFF: t('Foto de la tienda antes de enviarlo'), CHECKIN: t('Foto del Hub al recibirlo') })[k] ?? k;

export const hubPackageEventLabel = (a: string) =>
  ({
    CREATE: t('Paquete creado'), PHOTO: t('La tienda subió la foto de la caja'), SEND: t('La tienda lo envió al Hub'), CHECKIN: t('Recibido en el Hub'), CODE_WRONG: t('Código de retiro incorrecto'),
    RETURN_CODE_WRONG: t('Código de devolución incorrecto'), LOCK: t('Paquete bloqueado'), UNLOCK: t('Desbloqueado con un código nuevo'), DELIVER: t('Entregado al comprador'), REMIND: t('Recordatorio enviado al comprador'),
    EXPIRE: t('Pendiente de devolver a la tienda'), EXTEND: t('Plazo ampliado'), RETURN: t('Devuelto a la tienda'), LOST: t('Marcado como perdido'), CANCEL: t('Compra cancelada'),
    VIEW_FILE: t('Foto abierta'), PURGE_FILE: t('Foto borrada'),
  })[a] ?? a;

/** Street, neighborhood and city in one line. */
export const hubAddressLine = (h: Pick<HubPlace, 'addressLine' | 'sector' | 'city'>) => [h.addressLine, h.sector, h.city].filter(Boolean).join(', ');

/** A deadline ends with the day of the Hub, wherever the reader is. */
const HUB_TIMEZONE: Record<string, string> = { DO: 'America/Santo_Domingo', HT: 'America/Port-au-Prince' };
export const hubDay = (d: string | null | undefined, countryCode?: string | null) => (d ? fmtDay(d, { day: '2-digit', month: 'short', year: 'numeric', timeZone: HUB_TIMEZONE[countryCode ?? ''] }) : '—');
