import { t } from './i18n';
import type { Tone } from './status';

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
    LIMITS: t('Límites cambiados'), SUSPEND: t('Hub suspendido'), REACTIVATE: t('Hub reactivado'), CLOSE: t('Hub cerrado'),
  })[a] ?? a;
