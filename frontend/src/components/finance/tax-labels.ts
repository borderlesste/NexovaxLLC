/** Labels of the US tax form options (values come from backend/src/seller/tax-forms.service.ts). Spanish source text, translated with t(). */
export const FORM_LABEL: Record<string, string> = { W9: 'W-9', W8BEN: 'W-8BEN', W8BENE: 'W-8BEN-E' };

export const W9_CLASSIFICATION_LABEL: Record<string, string> = {
  INDIVIDUAL: 'Persona física, empresario individual o LLC de un solo miembro',
  C_CORPORATION: 'Corporación C',
  S_CORPORATION: 'Corporación S',
  PARTNERSHIP: 'Sociedad (partnership)',
  TRUST_ESTATE: 'Fideicomiso o sucesión',
  LLC_C: 'LLC que tributa como corporación C',
  LLC_S: 'LLC que tributa como corporación S',
  LLC_P: 'LLC que tributa como sociedad',
  OTHER: 'Otra',
};

export const W8BENE_CLASSIFICATION_LABEL: Record<string, string> = {
  CORPORATION: 'Corporación',
  PARTNERSHIP: 'Sociedad (partnership)',
  DISREGARDED_ENTITY: 'Entidad no considerada (disregarded entity)',
  SIMPLE_TRUST: 'Fideicomiso simple',
  GRANTOR_TRUST: 'Fideicomiso del otorgante',
  COMPLEX_TRUST: 'Fideicomiso complejo',
  ESTATE: 'Sucesión',
  OTHER: 'Otra',
};

export const FATCA_LABEL: Record<string, string> = {
  ACTIVE_NFFE: 'NFFE activa (la mayoría de los negocios que venden productos)',
  PASSIVE_NFFE: 'NFFE pasiva',
  EXCEPTED_NFFE: 'NFFE exceptuada',
  OTHER: 'Otro',
};

export const TIN_LABEL: Record<string, string> = { SSN: 'SSN', EIN: 'EIN', ITIN: 'ITIN', FOREIGN: 'Número fiscal extranjero' };

export const FORM_STATUS: Record<string, { label: string; tone: 'green' | 'amber' | 'red' | 'gray' | 'violet' }> = {
  APPROVED: { label: 'Aprobado', tone: 'green' },
  SUBMITTED: { label: 'En revisión', tone: 'amber' },
  REJECTED: { label: 'Rechazado', tone: 'red' },
  EXPIRED: { label: 'Vencido', tone: 'red' },
  MISSING: { label: 'Sin formulario', tone: 'gray' },
  SUPERSEDED: { label: 'Reemplazado', tone: 'gray' },
};
