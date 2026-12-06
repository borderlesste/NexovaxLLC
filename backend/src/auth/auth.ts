import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  SetMetadata,
  HttpStatus,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { config } from '../config';
import { DbService } from '../db/db.service';
import { AppError } from '../common/errors';

export type RoleCode = 'CUSTOMER' | 'SELLER' | 'SUPPORT' | 'MODERATOR' | 'ADMIN' | 'SUPER_ADMIN';

export interface RequestUser {
  id: string;
  email: string;
  status: string;
  roles: RoleCode[];
  /** Sellers the user owns or is an active member of (owners have every area). */
  sellers: { id: string; slug: string; status: string; isOwner: boolean; areas: SellerArea[] }[];
  sessionId?: string;
  /** Supabase assurance level of this session: aal2 = the second factor (authenticator code) was verified. */
  aal?: 'aal1' | 'aal2';
  /**
   * Set by MfaGuard when the team requires two-step verification and this session has not passed it:
   * the account keeps its roles (so the panel can explain what is missing) but isStaff() refuses.
   */
  staffMfaPending?: boolean;
  /**
   * The user owns a store but their «Vendedor» role is off (revoked in Admin → Usuarios): the store is
   * left out of `sellers`, so no seller endpoint works for them until the role is given back.
   */
  sellerRoleRevoked?: boolean;
}

/** Parts of the seller panel a team member can be given (permission codes seller.area.<area lower>). */
export const SELLER_AREAS = ['PRODUCTS', 'ORDERS', 'MESSAGES', 'MARKETING', 'FINANCE', 'STATS', 'SETTINGS'] as const;
export type SellerArea = (typeof SELLER_AREAS)[number];

export const IS_PUBLIC = 'rd:isPublic';
export const ROLES = 'rd:roles';
const FRESH_USER = 'rd:freshUser';
export const REQUIRE_MFA = 'rd:requireMfa';
/** Money destinations of a store (payout accounts, withdrawals, legal identity): second factor required when enabled. */
export const RequireMfa = () => SetMetadata(REQUIRE_MFA, true);
/** Route is reachable without a token (a valid token still populates the user). */
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Resolve account status and permissions from the shared database for this request. */
export const FreshUser = () => SetMetadata(FRESH_USER, true);
/** Requires at least one of the given roles. ADMIN/SUPER_ADMIN satisfy staff roles. */
export const Roles = (...roles: RoleCode[]) => SetMetadata(ROLES, roles);

export const CurrentUser = createParamDecorator((_d: unknown, ctx: ExecutionContext) => {
  return ctx.switchToHttp().getRequest().user as RequestUser | undefined;
});

const jwks = createRemoteJWKSet(new URL(`${config.supabaseUrl}/auth/v1/.well-known/jwks.json`), {
  cacheMaxAge: 10 * 60 * 1000,
});

const userCache = new Map<string, { at: number; user: RequestUser }>();
const USER_CACHE_MS = 15_000;

export function invalidateUserCache(userId: string) {
  userCache.delete(userId);
}

export function isStaff(u: RequestUser | undefined, ...roles: RoleCode[]) {
  if (!u || u.staffMfaPending) return false;
  if (u.roles.includes('SUPER_ADMIN') || u.roles.includes('ADMIN')) return true;
  return roles.some((r) => u.roles.includes(r));
}

/** Account states that lock the user out of everything that needs a session. */
export const RESTRICTED_STATUSES = ['SUSPENDED', 'BLOCKED'];

/**
 * Buying (checkout, pre-order deposits) needs the «Comprador» role: Admin → Usuarios can take it away
 * to stop an account from purchasing while it keeps its other roles.
 */
export function requireBuyer(user: RequestUser) {
  if (!user.roles.includes('CUSTOMER'))
    throw new AppError('BUYER_ROLE_REQUIRED', 'Tu cuenta no tiene permiso para comprar. Contacta a soporte.', HttpStatus.FORBIDDEN);
}

export const ROLE_NAMES: Record<RoleCode, string> = {
  CUSTOMER: 'Cliente', SELLER: 'Vendedor', SUPPORT: 'Soporte', MODERATOR: 'Moderador', ADMIN: 'Administrador', SUPER_ADMIN: 'Super administrador',
};
const STAFF: RoleCode[] = ['SUPPORT', 'MODERATOR', 'ADMIN', 'SUPER_ADMIN'];

/**
 * 403 that tells staff which of their roles falls short and which role the action needs
 * (e.g. «Tu rol (Soporte) no permite esta acción. Requiere: Moderador o Administrador.»).
 * Non-staff users get the generic message: the admin area's role map is not theirs to see.
 */
export function forbiddenFor(user: RequestUser, required: RoleCode[]) {
  const mine = user.roles.filter((r) => STAFF.includes(r));
  if (!mine.length) return new AppError('FORBIDDEN', 'No tienes permiso para acceder a esta sección.', HttpStatus.FORBIDDEN);
  const need = [...new Set<RoleCode>(required.includes('SUPER_ADMIN') ? ['SUPER_ADMIN'] : [...required.filter((r) => r !== 'SUPER_ADMIN'), 'ADMIN'])];
  const or = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} o ${xs[xs.length - 1]}` : xs[0]);
  return new AppError(
    'FORBIDDEN',
    `Tu rol (${mine.map((r) => ROLE_NAMES[r]).join(', ')}) no permite esta acción. Requiere: ${or(need.map((r) => ROLE_NAMES[r]))}.`,
    HttpStatus.FORBIDDEN,
    { yourRoles: mine, requiredRoles: need },
  );
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly db: DbService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const targets = [ctx.getHandler(), ctx.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets);
    const roles = this.reflector.getAllAndOverride<RoleCode[]>(ROLES, targets);

    const header: string | undefined = req.headers['authorization'];
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;

    if (token) {
      try {
        req.user = await this.resolveUser(token, this.reflector.getAllAndOverride<boolean>(FRESH_USER, targets));
      } catch (e) {
        if (!isPublic) throw e instanceof AppError ? e : new AppError('UNAUTHENTICATED', 'Tu sesión no es válida o expiró.', HttpStatus.UNAUTHORIZED);
      }
    }

    if (isPublic) {
      // A suspended or closed account browses public pages as a visitor: its session must not carry
      // into the public routes that act for a signed-in user (cart, guest flows, tracking...).
      if (req.user && (req.user.status === 'CLOSED' || RESTRICTED_STATUSES.includes(req.user.status))) req.user = undefined;
      return true;
    }
    const user: RequestUser | undefined = req.user;
    if (!user) throw new AppError('UNAUTHENTICATED', 'Debes iniciar sesión.', HttpStatus.UNAUTHORIZED);
    if (user.status === 'CLOSED') throw new AppError('ACCOUNT_CLOSED', 'Esta cuenta fue eliminada.', HttpStatus.UNAUTHORIZED);
    if (RESTRICTED_STATUSES.includes(user.status)) {
      throw new AppError('ACCOUNT_RESTRICTED', 'Tu cuenta está restringida. Contacta a soporte.', HttpStatus.FORBIDDEN);
    }
    if (roles?.length) {
      const ok =
        roles.some((r) => user.roles.includes(r)) ||
        (user.roles.includes('ADMIN') && !roles.includes('SUPER_ADMIN')) ||
        user.roles.includes('SUPER_ADMIN');
      if (!ok) throw forbiddenFor(user, roles);
    }
    return true;
  }

  private async resolveUser(token: string, fresh = false): Promise<RequestUser> {
    const { payload } = await jwtVerify(token, jwks, {
      issuer: `${config.supabaseUrl}/auth/v1`,
      audience: 'authenticated',
    });
    // Supabase anonymous sign-ins also carry aud=authenticated: they are not marketplace accounts.
    if (payload.is_anonymous === true) throw new AppError('UNAUTHENTICATED', 'Debes iniciar sesión.', HttpStatus.UNAUTHORIZED);
    const sub = String(payload.sub);
    const cached = fresh ? undefined : userCache.get(sub);
    const aal = payload.aal === 'aal2' ? 'aal2' : 'aal1';
    if (cached && Date.now() - cached.at < USER_CACHE_MS) return { ...cached.user, sessionId: String(payload.session_id ?? ''), aal };

    const row = await this.db.one<{ id: string; email: string; status: string; email_verified_at: string | null }>(
      `select id, email::text as email, status, email_verified_at from public.users where id = $1`,
      [sub],
    );
    if (!row) throw new AppError('PROFILE_NOT_PROVISIONED', 'Tu cuenta aún no está activa en el marketplace.', HttpStatus.UNAUTHORIZED);
    if (!row.email_verified_at && !config.authAutoConfirm)
      throw new AppError('EMAIL_NOT_VERIFIED', 'Confirma tu correo electrónico para continuar.', HttpStatus.FORBIDDEN);
    const roles = await this.db.many<{ code: RoleCode }>(
      `select r.code from public.user_roles ur join public.roles r on r.id = ur.role_id
        where ur.user_id = $1 and ur.revoked_at is null and (ur.expires_at is null or ur.expires_at > now()) and r.is_active`,
      [sub],
    );
    const sellers = await this.db.many<{ id: string; slug: string; status: string; is_owner: boolean; areas: string[] | null }>(
      `select s.id, s.slug, s.status, (s.owner_user_id = $1) as is_owner,
              (select array_agg(upper(substr(p.code, 13)) order by p.code)
                 from public.seller_members m
                 join public.seller_member_permissions g on g.seller_member_id = m.id and g.revoked_at is null
                 join public.permissions p on p.id = g.permission_id and p.is_active and p.code like 'seller.area.%'
                where m.seller_id = s.id and m.user_id = $1 and m.status = 'ACTIVE') as areas
         from public.sellers s
        where s.owner_user_id = $1
           or exists (select 1 from public.seller_members m where m.seller_id = s.id and m.user_id = $1 and m.status = 'ACTIVE')
        order by (s.owner_user_id = $1) desc, s.created_at`,
      [sub],
    );
    const roleCodes = roles.map((r) => r.code);
    // A store owner acts as a seller only while the «Vendedor» role is on (same rule as the database's RLS).
    const sellerRoleRevoked = !roleCodes.includes('SELLER') && sellers.some((s) => s.is_owner);
    const user: RequestUser = {
      id: row.id,
      email: row.email,
      status: row.status,
      roles: roleCodes,
      ...(sellerRoleRevoked ? { sellerRoleRevoked } : {}),
      sellers: sellers.filter((s) => !s.is_owner || roleCodes.includes('SELLER')).map((s) => ({
        id: s.id,
        slug: s.slug,
        status: s.status,
        isOwner: s.is_owner,
        areas: s.is_owner ? [...SELLER_AREAS] : ((s.areas ?? []).filter((a) => (SELLER_AREAS as readonly string[]).includes(a)) as SellerArea[]),
      })),
    };
    if (!fresh) userCache.set(sub, { at: Date.now(), user });
    // Best-effort login timestamp.
    this.db
      .exec(`update public.users set last_login_at = now() where id = $1 and (last_login_at is null or last_login_at < now() - interval '10 minutes')`, [sub])
      .catch(() => undefined);
    return { ...user, sessionId: String(payload.session_id ?? ''), aal };
  }
}

/**
 * Resolves the seller the current user acts for (owner or active member). With `area`, a team
 * member must also have been given that part of the panel (owners have all of them).
 */
export function requireSeller(user: RequestUser, sellerId?: string, area?: SellerArea) {
  const s = sellerId ? user.sellers.find((x) => x.id === sellerId) : user.sellers[0];
  if (!s && user.sellerRoleRevoked)
    throw new AppError('SELLER_ROLE_REVOKED', 'Tu permiso de vendedor está desactivado. Contacta a soporte.', HttpStatus.FORBIDDEN);
  if (!s) throw new AppError('NO_SELLER', 'Aún no tienes una tienda. Crea tu tienda para continuar.', HttpStatus.FORBIDDEN);
  if (area && !s.isOwner && !s.areas.includes(area))
    throw new AppError('SELLER_AREA_FORBIDDEN', 'No tienes permiso para esta sección de la tienda. Pídeselo al propietario.', HttpStatus.FORBIDDEN);
  return s;
}

/** Whether the user can act for this seller in an area (owner, or member given that area). */
export function sellerCan(user: RequestUser, sellerId: string | null | undefined, area: SellerArea) {
  const s = sellerId ? user.sellers.find((x) => x.id === sellerId) : undefined;
  return !!s && (s.isOwner || s.areas.includes(area));
}

/**
 * Like requireSeller, but only the store owner passes. Team members can sell and ship,
 * but money destinations and withdrawals stay with the owner (a member must not be able
 * to add their own bank account and withdraw the store's balance).
 */
export function requireSellerOwner(user: RequestUser, sellerId?: string, message = 'Solo el propietario de la tienda puede gestionar los métodos de cobro y los retiros.') {
  const s = requireSeller(user, sellerId);
  if (!s.isOwner) throw new AppError('SELLER_OWNER_REQUIRED', message, HttpStatus.FORBIDDEN);
  return s;
}
