import { Injectable, Logger } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import { MailService } from '../mail/mail.service';
import { RequestUser } from '../auth/auth';
import { badRequest, conflict, notFound } from '../common/errors';
import { decrypt, encrypt, KEY_VERSION, last4 } from '../common/crypto';
import { normalizeCountry } from '../common/geo';
import { realOrder } from '../common/live-orders';
import { TaxFormsSettings } from './tax-forms-settings';

/**
 * US tax documentation of the stores and Form 1099-K tracking.
 *
 * NEXOVAX collects the money of every sale and pays the stores, so for the IRS it is the one that reports
 * what each US store was paid (Form 1099-K) and has to know who is a US person:
 * - W-9: US citizen, resident or US entity (SSN, ITIN or EIN).
 * - W-8BEN: foreign individual. W-8BEN-E: foreign entity. Valid until the end of the third calendar year
 *   after signing; an expired one counts as no form.
 * The store signs the form here (electronic substitute form): the taxpayer number is encrypted at rest,
 * only its last 4 characters are ever shown, and the team can reveal it (audited) when filing.
 */
export type TaxFormType = 'W9' | 'W8BEN' | 'W8BENE';
export type TinType = 'SSN' | 'EIN' | 'ITIN' | 'FOREIGN';

export const TAX_FORM_TYPES: TaxFormType[] = ['W9', 'W8BEN', 'W8BENE'];
export const FORM_REVISIONS: Record<TaxFormType, string> = { W9: 'Rev. March 2024', W8BEN: 'Rev. October 2021', W8BENE: 'Rev. October 2021' };
export const CERTIFICATION_VERSIONS: Record<TaxFormType, string> = { W9: 'W9-2024-03-v1', W8BEN: 'W8BEN-2021-10-v1', W8BENE: 'W8BENE-2021-10-v1' };
/** Federal tax classification (W-9 line 3a). Every one but INDIVIDUAL needs an EIN. */
export const W9_CLASSIFICATIONS = ['INDIVIDUAL', 'C_CORPORATION', 'S_CORPORATION', 'PARTNERSHIP', 'TRUST_ESTATE', 'LLC_C', 'LLC_S', 'LLC_P', 'OTHER'] as const;
/** Chapter 3 status (W-8BEN-E line 4). */
export const W8BENE_CLASSIFICATIONS = ['CORPORATION', 'PARTNERSHIP', 'DISREGARDED_ENTITY', 'SIMPLE_TRUST', 'GRANTOR_TRUST', 'COMPLEX_TRUST', 'ESTATE', 'OTHER'] as const;
/** Chapter 4 (FATCA) status (W-8BEN-E line 5), the ones a store selling goods normally has. */
export const FATCA_STATUSES = ['ACTIVE_NFFE', 'PASSIVE_NFFE', 'EXCEPTED_NFFE', 'OTHER'] as const;

/** The jurat the signer accepts (official English text of each form's certification, as the IRS words it). */
export const CERTIFICATIONS: Record<TaxFormType, string> = {
  W9: `Under penalties of perjury, I certify that:
1. The number shown on this form is my correct taxpayer identification number (or I am waiting for a number to be issued to me); and
2. I am not subject to backup withholding because (a) I am exempt from backup withholding, or (b) I have not been notified by the Internal Revenue Service (IRS) that I am subject to backup withholding as a result of a failure to report all interest or dividends, or (c) the IRS has notified me that I am no longer subject to backup withholding; and
3. I am a U.S. citizen or other U.S. person; and
4. The FATCA code(s) entered on this form (if any) indicating that I am exempt from FATCA reporting is correct.
If I have been notified by the IRS that I am currently subject to backup withholding, item 2 above does not apply to me.
The Internal Revenue Service does not require your consent to any provision of this document other than the certifications required to avoid backup withholding.`,
  W8BEN: `Under penalties of perjury, I declare that I have examined the information on this form and to the best of my knowledge and belief it is true, correct, and complete. I further certify under penalties of perjury that:
• I am the individual that is the beneficial owner (or am authorized to sign for the individual that is the beneficial owner) of all the income or proceeds to which this form relates or am using this form to document myself for chapter 4 purposes;
• The person named on line 1 of this form is not a U.S. person;
• This form relates to: (a) income not effectively connected with the conduct of a trade or business in the United States; (b) income effectively connected with the conduct of a trade or business in the United States but is not subject to tax under an applicable income tax treaty; (c) the partner's share of a partnership's effectively connected taxable income; or (d) the partner's amount realized from the transfer of a partnership interest subject to withholding under section 1446(f);
• The person named on line 1 of this form is a resident of the treaty country listed on line 9 of the form (if any) within the meaning of the income tax treaty between the United States and that country; and
• For broker transactions or barter exchanges, the beneficial owner is an exempt foreign person as defined in the instructions.
Furthermore, I authorize this form to be provided to any withholding agent that has control, receipt, or custody of the income of which I am the beneficial owner or any withholding agent that can disburse or make payments of the income of which I am the beneficial owner. I agree that I will submit a new form within 30 days if any certification made on this form becomes incorrect.`,
  W8BENE: `Under penalties of perjury, I declare that I have examined the information on this form and to the best of my knowledge and belief it is true, correct, and complete. I further certify under penalties of perjury that:
• The entity identified on line 1 of this form is the beneficial owner of all the income or proceeds to which this form relates, is using this form to certify its status for chapter 4 purposes, or is submitting this form for purposes of section 6050W or 6050Y;
• The entity identified on line 1 of this form is not a U.S. person;
• This form relates to: (a) income not effectively connected with the conduct of a trade or business in the United States; (b) income effectively connected with the conduct of a trade or business in the United States but is not subject to tax under an income tax treaty; (c) the partner's share of a partnership's effectively connected taxable income; or (d) the partner's amount realized from the transfer of a partnership interest subject to withholding under section 1446(f); and
• For broker transactions or barter exchanges, the beneficial owner is an exempt foreign person as defined in the instructions.
Furthermore, I authorize this form to be provided to any withholding agent that has control, receipt, or custody of the income of which the entity on line 1 is the beneficial owner or any withholding agent that can disburse or make payments of the income of which the entity on line 1 is the beneficial owner. I agree that I will submit a new form within 30 days if any certification on this form becomes incorrect.
I certify that I have the capacity to sign for the entity identified on line 1 of this form.`,
};

export interface TaxFormInput {
  formType: TaxFormType;
  name: string;
  businessName?: string;
  taxClassification?: string;
  fatcaStatus?: string;
  countryCode?: string;
  addressLine1: string;
  addressLine2?: string;
  city: string;
  region?: string;
  postalCode?: string;
  addressCountryCode: string;
  tinType: TinType;
  tin: string;
  usTinType?: 'SSN' | 'EIN' | 'ITIN';
  usTin?: string;
  birthDate?: string;
  backupWithholding?: boolean;
  signerName: string;
  signerCapacity?: string;
  certify: boolean;
}

const CURRENT = `status in ('SUBMITTED','APPROVED')`;
const text = (v: string | undefined | null, max: number) => (v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);

/** A US taxpayer number: 9 digits; an ITIN starts with 9, an SSN never does (nor with 000 or 666). */
export function usTin(type: string, raw: string) {
  const d = (raw ?? '').replace(/[\s-]/g, '');
  if (!/^\d{9}$/.test(d)) throw badRequest('TIN_INVALID', 'El número de identificación fiscal de EE. UU. debe tener 9 dígitos.');
  if (type === 'ITIN' && !d.startsWith('9')) throw badRequest('TIN_INVALID', 'Un ITIN empieza por 9.');
  if (type === 'SSN' && (d.startsWith('9') || d.startsWith('000') || d.startsWith('666') || d.slice(3, 5) === '00' || d.slice(5) === '0000'))
    throw badRequest('TIN_INVALID', 'Ese número de Seguro Social no es válido.');
  if (type === 'EIN' && (d.startsWith('00') || d.slice(2) === '0000000')) throw badRequest('TIN_INVALID', 'Ese EIN no es válido.');
  return d;
}

function foreignTin(raw: string) {
  const d = (raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (d.length < 4 || d.length > 30) throw badRequest('TIN_INVALID', 'Ingresa tu número de identificación fiscal de tu país.');
  return d;
}

const formatTin = (type: string, d: string) => (type === 'EIN' ? `${d.slice(0, 2)}-${d.slice(2)}` : type === 'FOREIGN' ? d : `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}`);
const masked = (type: string | null, l4: string | null) => (l4 ? (type === 'EIN' ? `••-•••${l4}` : type === 'FOREIGN' ? `•••• ${l4}` : `•••-••-${l4}`) : null);

@Injectable()
export class TaxFormsService {
  private readonly logger = new Logger(TaxFormsService.name);

  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly mail: MailService,
  ) {}

  private rules(): Promise<TaxFormsSettings> {
    return this.settings.get('finance.tax_forms');
  }

  // ------------------------------------------------------------------ validation
  async validate(input: TaxFormInput) {
    const type = input.formType;
    if (!TAX_FORM_TYPES.includes(type)) throw badRequest('TAX_FORM_TYPE_INVALID', 'Elige el formulario que te corresponde.');
    if (input.certify !== true) throw badRequest('TAX_CERTIFICATION_REQUIRED', 'Debes aceptar la certificación para firmar el formulario.');
    const name = text(input.name, 120);
    if (name.length < 2) throw badRequest('TAX_NAME_REQUIRED', 'Indica el nombre tal como aparece en tus documentos fiscales.');
    const signerName = text(input.signerName, 120);
    if (signerName.length < 2) throw badRequest('TAX_SIGNATURE_REQUIRED', 'Escribe tu nombre completo como firma.');
    const line1 = text(input.addressLine1, 200);
    const city = text(input.city, 100);
    if (line1.length < 3 || city.length < 2) throw badRequest('TAX_ADDRESS_REQUIRED', 'Indica la dirección completa (calle y ciudad).');
    const addressCountry = await normalizeCountry(this.db, input.addressCountryCode);
    const out = {
      formType: type,
      name,
      businessName: text(input.businessName, 120) || null,
      taxClassification: null as string | null,
      fatcaStatus: null as string | null,
      countryCode: 'US',
      line1,
      line2: text(input.addressLine2, 200) || null,
      city,
      region: text(input.region, 60) || null,
      postalCode: text(input.postalCode, 20) || null,
      addressCountry,
      tinType: input.tinType as TinType,
      tin: '',
      usTinType: null as string | null,
      usTin: null as string | null,
      birthDate: null as string | null,
      backupWithholding: false,
      signerName,
      signerCapacity: text(input.signerCapacity, 80) || null,
    };
    if (type === 'W9') {
      if (!W9_CLASSIFICATIONS.includes(input.taxClassification as any)) throw badRequest('TAX_CLASSIFICATION_INVALID', 'Elige la clasificación fiscal.');
      if (!['SSN', 'EIN', 'ITIN'].includes(input.tinType)) throw badRequest('TIN_TYPE_INVALID', 'Elige el tipo de número: SSN, ITIN o EIN.');
      if (input.taxClassification !== 'INDIVIDUAL' && input.tinType !== 'EIN')
        throw badRequest('TIN_EIN_REQUIRED', 'Una empresa, sociedad, LLC o fideicomiso firma con su EIN.');
      out.taxClassification = input.taxClassification!;
      out.tin = usTin(input.tinType, input.tin);
      out.backupWithholding = input.backupWithholding === true;
      return out;
    }
    // W-8: a foreign person or entity, resident outside the US.
    const country = await normalizeCountry(this.db, input.countryCode);
    if (country === 'US' || addressCountry === 'US')
      throw badRequest('TAX_FORM_W9_REQUIRED', 'Si eres ciudadano, residente o empresa de EE. UU., debes firmar el formulario W-9.');
    out.countryCode = country;
    if (input.tinType !== 'FOREIGN') throw badRequest('TIN_TYPE_INVALID', 'Indica tu número de identificación fiscal de tu país.');
    out.tin = foreignTin(input.tin);
    if (input.usTin?.trim()) {
      const allowed = type === 'W8BEN' ? ['SSN', 'ITIN'] : ['EIN'];
      if (!allowed.includes(input.usTinType ?? '')) throw badRequest('TIN_TYPE_INVALID', 'Tipo de número de EE. UU. inválido.');
      out.usTinType = input.usTinType!;
      out.usTin = usTin(input.usTinType!, input.usTin);
    }
    if (type === 'W8BEN') {
      const d = /^\d{4}-\d{2}-\d{2}$/.test(input.birthDate ?? '') ? new Date(`${input.birthDate}T00:00:00Z`) : null;
      const age = d ? (Date.now() - d.getTime()) / (365.25 * 86_400_000) : -1;
      if (!d || Number.isNaN(d.getTime()) || age < 16 || age > 120) throw badRequest('TAX_BIRTH_DATE_INVALID', 'Indica una fecha de nacimiento válida.');
      out.birthDate = input.birthDate!;
    } else {
      if (!W8BENE_CLASSIFICATIONS.includes(input.taxClassification as any)) throw badRequest('TAX_CLASSIFICATION_INVALID', 'Elige la clasificación fiscal.');
      if (!FATCA_STATUSES.includes(input.fatcaStatus as any)) throw badRequest('TAX_FATCA_INVALID', 'Elige el estado FATCA de la entidad.');
      if (!out.signerCapacity) throw badRequest('TAX_SIGNER_CAPACITY_REQUIRED', 'Indica tu cargo en la entidad.');
      out.taxClassification = input.taxClassification!;
      out.fatcaStatus = input.fatcaStatus!;
    }
    return out;
  }

  // ------------------------------------------------------------------ store side
  /** The store signs a new form; the previous one (if any) is superseded. */
  async submit(user: RequestUser, sellerId: string, input: TaxFormInput, meta: { ip?: string | null; userAgent?: string | null }) {
    const f = await this.validate(input);
    const id = await this.db.tx(async (c) => {
      await this.db.exec(`select pg_advisory_xact_lock(hashtext('nexovax:tax-form:' || $1::text))`, [sellerId], c);
      await this.db.exec(`update public.nx_seller_tax_forms set status = 'SUPERSEDED', updated_at = now() where seller_id = $1 and ${CURRENT}`, [sellerId], c);
      const row = await this.db.one<{ id: string }>(
        `insert into public.nx_seller_tax_forms (seller_id, form_type, form_revision, name, business_name, tax_classification, fatca_status, country_code,
                address_line1, address_line2, city, region, postal_code, address_country_code, tin_type, tin_ciphertext, tin_last4, encryption_key_version,
                us_tin_type, us_tin_ciphertext, us_tin_last4, birth_date, backup_withholding, signer_name, signer_capacity, signed_by, signer_ip,
                signer_user_agent, certification_version, expires_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22::date,$23,$24,$25,$26,$27,$28,$29,
                 case when $2 = 'W9' then null else make_timestamptz(extract(year from now() at time zone 'UTC')::int + 3, 12, 31, 23, 59, 59, 'UTC') end)
         returning id`,
        [sellerId, f.formType, FORM_REVISIONS[f.formType], f.name, f.businessName, f.taxClassification, f.fatcaStatus, f.countryCode,
         f.line1, f.line2, f.city, f.region, f.postalCode, f.addressCountry, f.tinType, encrypt(f.tin), last4(f.tin), KEY_VERSION,
         f.usTinType, f.usTin ? encrypt(f.usTin) : null, f.usTin ? last4(f.usTin) : null, f.birthDate, f.backupWithholding, f.signerName,
         f.signerCapacity, user.id, meta.ip ? String(meta.ip).slice(0, 64) : null, meta.userAgent ? String(meta.userAgent).slice(0, 300) : null,
         CERTIFICATION_VERSIONS[f.formType]],
        c,
      );
      return row!.id;
    });
    await this.audit(user.id, 'SELLER', 'TAX.FORM.SUBMITTED', id, { formType: f.formType, sellerId });
    return this.mine(sellerId);
  }

  /** What the store sees: its current form (never the full number), the last rejection and its progress to the 1099-K. */
  async mine(sellerId: string) {
    const rules = await this.rules();
    const [form, rejected] = await Promise.all([
      this.db.one(`select * from public.nx_seller_tax_forms where seller_id = $1 and ${CURRENT} order by created_at desc limit 1`, [sellerId]),
      this.db.one(
        `select review_note, reviewed_at, form_type from public.nx_seller_tax_forms where seller_id = $1 and status = 'REJECTED'
           and created_at > coalesce((select max(created_at) from public.nx_seller_tax_forms where seller_id = $1 and ${CURRENT}), '-infinity')
         order by created_at desc limit 1`,
        [sellerId],
      ),
    ]);
    const year = new Date().getUTCFullYear();
    const [ytd] = await this.yearTotals(year, sellerId);
    const status = this.statusOf(form);
    return {
      enabled: rules.enabled,
      payoutGate: rules.enabled ? rules.payoutGate : 'NONE',
      status,
      canWithdraw: this.gateOk(rules, status),
      form: form ? this.view(form) : null,
      rejected: rejected ? { note: rejected.review_note, at: rejected.reviewed_at, formType: rejected.form_type } : null,
      year,
      yearToDate: { gross: ytd?.gross ?? '0.00', transactions: ytd?.transactions ?? 0, currency: await this.settings.currency() },
      thresholds: { amount: rules.thresholdAmount, transactions: rules.thresholdTransactions },
      certifications: CERTIFICATIONS,
      revisions: FORM_REVISIONS,
      options: { w9Classifications: W9_CLASSIFICATIONS, w8beneClassifications: W8BENE_CLASSIFICATIONS, fatcaStatuses: FATCA_STATUSES },
    };
  }

  private statusOf(form: any): 'MISSING' | 'SUBMITTED' | 'APPROVED' | 'EXPIRED' {
    if (!form) return 'MISSING';
    if (form.expires_at && new Date(form.expires_at).getTime() <= Date.now()) return 'EXPIRED';
    return form.status;
  }

  private gateOk(rules: TaxFormsSettings, status: string) {
    if (!rules.enabled || rules.payoutGate === 'NONE') return true;
    return rules.payoutGate === 'APPROVED' ? status === 'APPROVED' : status === 'APPROVED' || status === 'SUBMITTED';
  }

  async canWithdraw(sellerId: string) {
    return this.assertCanWithdraw(sellerId).then(() => true, () => false);
  }

  /** Throws when the store can't withdraw yet because of its tax form (manual and scheduled payouts). */
  async assertCanWithdraw(sellerId: string, c?: PoolClient) {
    const rules = await this.rules();
    if (!rules.enabled || rules.payoutGate === 'NONE') return;
    const form = await this.db.one(`select status, expires_at from public.nx_seller_tax_forms where seller_id = $1 and ${CURRENT} order by created_at desc limit 1`, [sellerId], c);
    const status = this.statusOf(form);
    if (this.gateOk(rules, status)) return;
    if (status === 'EXPIRED')
      throw conflict('TAX_FORM_EXPIRED', 'Tu formulario W-8 venció: fírmalo de nuevo en Finanzas → Datos fiscales para poder retirar.');
    if (status === 'SUBMITTED')
      throw conflict('TAX_FORM_PENDING_REVIEW', 'Tus datos fiscales están en revisión: podrás retirar cuando el equipo los apruebe.');
    throw conflict('TAX_FORM_REQUIRED', 'Completa tus datos fiscales (formulario W-9 o W-8BEN) en Finanzas → Datos fiscales antes de retirar.');
  }

  private view(r: any, admin = false) {
    return {
      id: r.id,
      formType: r.form_type,
      revision: r.form_revision,
      status: this.statusOf(r) === 'EXPIRED' ? 'EXPIRED' : r.status,
      name: r.name,
      businessName: r.business_name,
      taxClassification: r.tax_classification,
      fatcaStatus: r.fatca_status,
      countryCode: r.country_code,
      address: { line1: r.address_line1, line2: r.address_line2, city: r.city, region: r.region, postalCode: r.postal_code, countryCode: r.address_country_code },
      tinType: r.tin_type,
      tinMasked: masked(r.tin_type, r.tin_last4),
      usTinType: r.us_tin_type,
      usTinMasked: masked(r.us_tin_type, r.us_tin_last4),
      birthDate: r.birth_date ? String(r.birth_date instanceof Date ? r.birth_date.toISOString().slice(0, 10) : r.birth_date).slice(0, 10) : null,
      backupWithholding: r.backup_withholding,
      signerName: r.signer_name,
      signerCapacity: r.signer_capacity,
      signedAt: r.signed_at,
      expiresAt: r.expires_at,
      reviewedAt: r.reviewed_at,
      reviewNote: r.review_note,
      ...(admin ? { signerIp: r.signer_ip, signerUserAgent: r.signer_user_agent, certificationVersion: r.certification_version, sellerId: r.seller_id } : {}),
    };
  }

  // ------------------------------------------------------------------ admin side
  async list(status?: string) {
    const st = ['SUBMITTED', 'APPROVED', 'REJECTED', 'EXPIRED', 'MISSING'].includes(status ?? '') ? status : 'SUBMITTED';
    if (st === 'MISSING') {
      const rows = await this.db.many(
        `select s.id as seller_id, coalesce(ssp.display_name, s.slug) as store, s.created_at
           from public.sellers s left join public.seller_store_profiles ssp on ssp.seller_id = s.id
          where s.status = 'ACTIVE' and not exists (select 1 from public.nx_seller_tax_forms f where f.seller_id = s.id and f.status in ('SUBMITTED','APPROVED') and (f.expires_at is null or f.expires_at > now()))
          order by s.created_at desc limit 500`,
      );
      return { status: st, rows: rows.map((r) => ({ sellerId: r.seller_id, store: r.store, since: r.created_at })) };
    }
    const where = st === 'EXPIRED' ? `f.status in ('SUBMITTED','APPROVED') and f.expires_at <= now()` : `f.status = $1 and (f.expires_at is null or f.expires_at > now() or f.status = 'REJECTED')`;
    const rows = await this.db.many(
      `select f.*, coalesce(ssp.display_name, s.slug) as store from public.nx_seller_tax_forms f
         join public.sellers s on s.id = f.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id
        where ${where} order by f.created_at ${st === 'SUBMITTED' ? 'asc' : 'desc'} limit 500`,
      st === 'EXPIRED' ? [] : [st],
    );
    return { status: st, rows: rows.map((r) => ({ ...this.view(r, true), store: r.store })) };
  }

  async detail(id: string) {
    const r = await this.db.one(
      `select f.*, coalesce(ssp.display_name, s.slug) as store from public.nx_seller_tax_forms f join public.sellers s on s.id = f.seller_id
         left join public.seller_store_profiles ssp on ssp.seller_id = s.id where f.id = $1`,
      [id],
    );
    if (!r) throw notFound('Formulario fiscal');
    const history = await this.db.many(
      `select id, form_type, status, signed_at, reviewed_at, review_note from public.nx_seller_tax_forms where seller_id = $1 and id <> $2 order by created_at desc limit 20`,
      [r.seller_id, id],
    );
    return {
      ...this.view(r, true),
      store: r.store,
      certification: CERTIFICATIONS[r.form_type as TaxFormType],
      history: history.map((h) => ({ id: h.id, formType: h.form_type, status: h.status, signedAt: h.signed_at, reviewedAt: h.reviewed_at, reviewNote: h.review_note })),
    };
  }

  async review(admin: RequestUser, id: string, decision: 'APPROVE' | 'REJECT', note?: string) {
    const n = text(note, 500);
    if (decision === 'REJECT' && n.length < 10) throw badRequest('TAX_REVIEW_NOTE_REQUIRED', 'Explica a la tienda qué debe corregir (mínimo 10 caracteres).');
    const r = await this.db.one<{ id: string; seller_id: string }>(
      `update public.nx_seller_tax_forms set status = $2, reviewed_by = $3, reviewed_at = now(), review_note = $4, updated_at = now()
        where id = $1 and status = 'SUBMITTED' returning id, seller_id`,
      [id, decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', admin.id, n || null],
    );
    if (!r) {
      const exists = await this.db.one(`select status from public.nx_seller_tax_forms where id = $1`, [id]);
      if (!exists) throw notFound('Formulario fiscal');
      throw conflict('TAX_FORM_NOT_PENDING', 'Este formulario ya fue revisado o reemplazado.');
    }
    await this.audit(admin.id, 'USER', decision === 'APPROVE' ? 'TAX.FORM.APPROVED' : 'TAX.FORM.REJECTED', id, { sellerId: r.seller_id });
    if ((await this.rules()).notifySellers) this.mail.fire(() => this.mail.taxFormReviewed(id));
    return this.detail(id);
  }

  /** Full taxpayer numbers, for filing. Every reveal is written to the audit log. */
  async revealTin(admin: RequestUser, id: string) {
    const r = await this.db.one(`select tin_type, tin_ciphertext, us_tin_type, us_tin_ciphertext, seller_id from public.nx_seller_tax_forms where id = $1`, [id]);
    if (!r) throw notFound('Formulario fiscal');
    await this.audit(admin.id, 'USER', 'TAX.TIN.REVEALED', id, { sellerId: r.seller_id }, true);
    return {
      tin: formatTin(r.tin_type, decrypt(r.tin_ciphertext)),
      usTin: r.us_tin_ciphertext ? formatTin(r.us_tin_type, decrypt(r.us_tin_ciphertext)) : null,
    };
  }

  /**
   * Gross payments and number of transactions per store in a calendar year (UTC), month by month: every paid
   * order of the store counts at the amount the buyer paid for it (products, shipping and tax), without
   * subtracting refunds, fees or commissions, as Form 1099-K asks. Test orders are left out.
   */
  async yearTotals(year: number, sellerId?: string) {
    const currency = await this.settings.currency();
    const months = Array.from({ length: 12 }, (_, i) => `coalesce(sum(sofs.customer_total) filter (where extract(month from o.paid_at at time zone 'UTC') = ${i + 1}),0)::numeric(18,2)::text`);
    const rows = await this.db.many(
      `select so.seller_id, count(*)::int as transactions, coalesce(sum(sofs.customer_total),0)::numeric(18,2)::text as gross,
              array[${months.join(',')}] as months
         from public.seller_orders so
         join public.orders o on o.id = so.order_id
         join public.seller_order_financial_snapshots sofs on sofs.seller_order_id = so.id
        where o.paid_at >= make_timestamptz($1, 1, 1, 0, 0, 0, 'UTC') and o.paid_at < make_timestamptz($1 + 1, 1, 1, 0, 0, 0, 'UTC')
          and sofs.currency_code = $2 and ${realOrder('o.id')} and ($3::uuid is null or so.seller_id = $3)
        group by so.seller_id`,
      [year, currency, sellerId ?? null],
    );
    return rows.map((r) => ({ sellerId: r.seller_id as string, transactions: Number(r.transactions), gross: r.gross as string, months: r.months as string[] }));
  }

  /** Where a store stands against the federal and state 1099-K thresholds. */
  classify(rules: TaxFormsSettings, t: { gross: string; transactions: number }, form: { formType?: string | null; status: string; region?: string | null; addressCountry?: string | null }) {
    const gross = Number(t.gross);
    const foreign = (form.formType === 'W8BEN' || form.formType === 'W8BENE') && (form.status === 'APPROVED' || form.status === 'SUBMITTED');
    const federal = gross > rules.thresholdAmount && t.transactions > rules.thresholdTransactions;
    const near = gross >= (rules.thresholdAmount * rules.warnAtPercent) / 100 && t.transactions >= (rules.thresholdTransactions * rules.warnAtPercent) / 100;
    const state = form.addressCountry === 'US' && form.region ? rules.stateThresholds.find((s) => s.state === form.region!.toUpperCase()) : undefined;
    const stateReportable = !!state && gross > state.amount && t.transactions > state.transactions;
    if (foreign) return { status: 'FOREIGN' as const, federal: false, state: null };
    return {
      status: federal ? ('REPORTABLE' as const) : stateReportable ? ('STATE_REPORTABLE' as const) : near ? ('NEAR' as const) : ('BELOW' as const),
      federal,
      state: stateReportable ? state!.state : null,
    };
  }

  /** The 1099-K tracker of a year (Admin → Finanzas → Impuestos). `includeTin` decrypts the numbers (audited). */
  async report1099k(admin: RequestUser, year: number, includeTin = false) {
    if (!Number.isInteger(year) || year < 2020 || year > new Date().getUTCFullYear()) throw badRequest('TAX_YEAR_INVALID', 'Año fiscal inválido.');
    const rules = await this.rules();
    const totals = await this.yearTotals(year);
    const ids = totals.map((t) => t.sellerId);
    const info = ids.length
      ? await this.db.many(
          `select s.id, coalesce(ssp.display_name, s.slug) as store, f.id as form_id, f.form_type, f.status, f.expires_at, f.name, f.business_name, f.tin_type, f.tin_last4,
                  f.tin_ciphertext, f.address_line1, f.address_line2, f.city, f.region, f.postal_code, f.address_country_code, r.filed_at, r.reference
             from public.sellers s left join public.seller_store_profiles ssp on ssp.seller_id = s.id
             left join lateral (select * from public.nx_seller_tax_forms x where x.seller_id = s.id and x.status in ('SUBMITTED','APPROVED') order by x.created_at desc limit 1) f on true
             left join public.nx_seller_tax_reports r on r.seller_id = s.id and r.tax_year = $2 and r.form_code = '1099K'
            where s.id = any($1::uuid[])`,
          [ids, year],
        )
      : [];
    const byId = new Map(info.map((i) => [i.id, i]));
    if (includeTin) await this.audit(admin.id, 'USER', 'TAX.1099K.EXPORTED_WITH_TIN', null, { year, stores: ids.length }, true);
    const rows = totals.map((t) => {
      const i = byId.get(t.sellerId) ?? {};
      const formStatus = this.statusOf(i.form_id ? i : null);
      const c = this.classify(rules, t, { formType: i.form_type, status: formStatus, region: i.region, addressCountry: i.address_country_code });
      return {
        sellerId: t.sellerId,
        store: i.store,
        formType: i.form_type ?? null,
        formStatus,
        payeeName: i.name ?? null,
        businessName: i.business_name ?? null,
        tinType: i.tin_type ?? null,
        tinMasked: masked(i.tin_type ?? null, i.tin_last4 ?? null),
        ...(includeTin ? { tin: i.tin_ciphertext ? formatTin(i.tin_type, decrypt(i.tin_ciphertext)) : null } : {}),
        address: i.form_id ? { line1: i.address_line1, line2: i.address_line2, city: i.city, region: i.region, postalCode: i.postal_code, countryCode: i.address_country_code } : null,
        gross: t.gross,
        transactions: t.transactions,
        months: t.months,
        ...c,
        filedAt: i.filed_at ?? null,
        filedReference: i.reference ?? null,
      };
    });
    const order = { REPORTABLE: 0, STATE_REPORTABLE: 1, NEAR: 2, BELOW: 3, FOREIGN: 4 } as const;
    rows.sort((a, b) => order[a.status] - order[b.status] || Number(b.gross) - Number(a.gross));
    return {
      year,
      currency: await this.settings.currency(),
      thresholds: { amount: rules.thresholdAmount, transactions: rules.thresholdTransactions, warnAtPercent: rules.warnAtPercent, states: rules.stateThresholds },
      counts: {
        reportable: rows.filter((r) => r.status === 'REPORTABLE' || r.status === 'STATE_REPORTABLE').length,
        near: rows.filter((r) => r.status === 'NEAR').length,
        missingForm: rows.filter((r) => r.formStatus === 'MISSING' || r.formStatus === 'EXPIRED').length,
        filed: rows.filter((r) => r.filedAt).length,
      },
      rows,
    };
  }

  /** The team records that the 1099-K of a store and year was filed (with the totals reported). */
  async markFiled(admin: RequestUser, sellerId: string, year: number, reference?: string) {
    if (!Number.isInteger(year) || year < 2020 || year > new Date().getUTCFullYear()) throw badRequest('TAX_YEAR_INVALID', 'Año fiscal inválido.');
    const [t] = await this.yearTotals(year, sellerId);
    if (!t) throw badRequest('TAX_NO_PAYMENTS', 'Esta tienda no tiene pagos en ese año.');
    await this.db.exec(
      `insert into public.nx_seller_tax_reports (seller_id, tax_year, form_code, gross_amount, transactions, currency_code, reference, filed_by)
       values ($1,$2,'1099K',$3,$4,$5,$6,$7)
       on conflict (seller_id, tax_year, form_code) do update set gross_amount = excluded.gross_amount, transactions = excluded.transactions,
              reference = excluded.reference, filed_by = excluded.filed_by, filed_at = now()`,
      [sellerId, year, t.gross, t.transactions, await this.settings.currency(), text(reference, 120) || null, admin.id],
    );
    await this.audit(admin.id, 'USER', 'TAX.1099K.FILED', null, { sellerId, year });
    return { ok: true };
  }

  async unmarkFiled(admin: RequestUser, sellerId: string, year: number) {
    await this.db.exec(`delete from public.nx_seller_tax_reports where seller_id = $1 and tax_year = $2 and form_code = '1099K'`, [sellerId, year]);
    await this.audit(admin.id, 'USER', 'TAX.1099K.UNFILED', null, { sellerId, year });
    return { ok: true };
  }

  // ------------------------------------------------------------------ reminders (daily job)
  /** Stores close to the 1099-K without a valid form, and W-8 forms about to expire or expired, get an e-mail (once). */
  async remind() {
    const rules = await this.rules();
    if (!rules.enabled || !rules.notifySellers) return 0;
    let sent = 0;
    const year = new Date().getUTCFullYear();
    for (const t of await this.yearTotals(year)) {
      const form = await this.db.one(`select form_type, status, expires_at, region, address_country_code from public.nx_seller_tax_forms where seller_id = $1 and ${CURRENT} order by created_at desc limit 1`, [t.sellerId]);
      const status = this.statusOf(form);
      if (status === 'APPROVED' || status === 'SUBMITTED') continue;
      const c = this.classify(rules, t, { status });
      if (c.status === 'BELOW') continue;
      this.mail.fire(() => this.mail.taxFormReminder(t.sellerId, 'THRESHOLD', `tax-form-threshold:${t.sellerId}:${year}`));
      sent++;
    }
    const expiring = await this.db.many(
      `select id, seller_id, expires_at <= now() as expired from public.nx_seller_tax_forms
        where ${CURRENT} and expires_at is not null and expires_at <= now() + make_interval(days => $1) and expires_at > now() - interval '30 days'`,
      [rules.renewalReminderDays],
    );
    for (const f of expiring) {
      const kind = f.expired ? 'EXPIRED' : 'EXPIRING';
      this.mail.fire(() => this.mail.taxFormReminder(f.seller_id, kind, `tax-form-${kind.toLowerCase()}:${f.id}`));
      sent++;
    }
    return sent;
  }

  private async audit(userId: string, actorType: 'USER' | 'SELLER', action: string, entityId: string | null, meta: Record<string, unknown>, strict = false) {
    try {
      await this.db.exec(
        `select public.record_audit_event('USER', $1::uuid, $2::uuid, 'API', $3, 'seller_tax_form', $4::uuid, null::text, null::uuid, null::uuid,
                null::text, null::text, null::text, null::jsonb, null::jsonb, $5::jsonb, '[]'::jsonb, null::bytea, null::bytea)`,
        [userId, actorType === 'SELLER' ? (meta.sellerId as string) : null, action, entityId, JSON.stringify(meta)],
      );
    } catch (e: any) {
      this.logger.warn(`tax audit ${action}: ${e?.message ?? e}`);
      // Revealing a full taxpayer number must leave a trace: no audit row, no number.
      if (strict) throw conflict('AUDIT_UNAVAILABLE', 'No se pudo registrar la consulta en la auditoría. Inténtalo de nuevo.');
    }
  }
}
