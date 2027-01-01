import type { Role } from './auth';
import { t } from './i18n';

/**
 * What each staff role may do in the admin panel. Mirrors the API's @Roles guards
 * (backend/src/admin, returns, support): the API is the authority, this only decides
 * what the panel shows. ADMIN and SUPER_ADMIN may do everything.
 */
const RULES = {
  dashboard: ['SUPPORT', 'MODERATOR'],
  products: ['MODERATOR'],
  moderation: ['MODERATOR'],
  categories: ['MODERATOR'],
  'categories.edit': [],
  sellers: ['MODERATOR'],
  'sellers.create': [],
  /** Admin → Métodos de cobro: verify or reject the stores' payout methods. Administrators only. */
  'payoutAccounts.verify': [],
  /** «Identidad verificada» documents and decisions: administrators only. */
  identity: [],
  /** Admin → Hubs: pickup point applications (identity documents), limits and status. Administrators only. */
  hubs: [],
  orders: ['SUPPORT', 'MODERATOR'],
  'orders.tracking': ['SUPPORT'],
  'orders.refundWithoutReturn': [],
  'orders.cancel': ['SUPPORT'],
  'cancellations.refund': [],
  tickets: ['SUPPORT', 'MODERATOR'],
  returns: ['SUPPORT'],
  'returns.refund': [],
  'returns.policy': [],
  finance: [],
  paymentIncidents: [],
  commissions: [],
  /** Admin → Solicitudes de retiro: approve, pay out or reject seller payouts. Administrators only. */
  payoutRequests: [],
  /** Admin → Referencias bancarias: every bank reference of money in and out. Administrators only. */
  bankReferences: [],
  /** Admin → Pagados: history of every payment the marketplace has made. Administrators only. */
  paidHistory: [],
  /** Admin → Pagos por lote: batch limits and company data for bank files (finance.payout_batches). Administrators only. */
  payoutBatches: [],
  users: [],
  settings: [],
  policies: [],
  /** Admin → Búsquedas: what buyers search for (and don't find). */
  searchStats: [],
  /** Admin → Captación: seller recruitment links, message templates and the recruited-stores report. */
  recruitment: [],
  /** Admin → Capacidad: health of the platform and limits of each plan. Administrators only. */
  capacity: [],
} satisfies Record<string, Role[]>;

export type Permission = keyof typeof RULES;

export const ROLE_NAMES: Record<Role, string> = {
  CUSTOMER: 'Cliente', SELLER: 'Vendedor', SUPPORT: 'Soporte', MODERATOR: 'Moderador', ADMIN: 'Administrador', SUPER_ADMIN: 'Super administrador',
};

export const isAdminRole = (roles: Role[]) => roles.includes('ADMIN') || roles.includes('SUPER_ADMIN');

export function can(roles: Role[] | undefined, perm: Permission) {
  if (!roles) return false;
  if (isAdminRole(roles)) return true;
  return (RULES[perm] as Role[]).some((r) => roles.includes(r));
}

/** Admin sections by path prefix; the first match decides. A section with `pages` folds and unfolds in the menu. */
export const SECTIONS: { href: string; label: string; perm: Permission; pages?: { href: string; label: string }[] }[] = [
  { href: '/admin/dashboard', label: 'Dashboard', perm: 'dashboard' },
  { href: '/admin/productos', label: 'Productos', perm: 'products' },
  { href: '/admin/pedidos', label: 'Pedidos', perm: 'orders' },
  { href: '/admin/categorias', label: 'Categorías', perm: 'categories' },
  { href: '/admin/identidad', label: 'Verificación de identidad', perm: 'identity' },
  { href: '/admin/vendedores', label: 'Vendedores', perm: 'sellers' },
  {
    href: '/admin/hubs', label: 'Hubs', perm: 'hubs', pages: [
      { href: '/admin/hubs/solicitudes', label: 'Solicitudes' },
      { href: '/admin/hubs/hubs-aprobados', label: 'Hubs aprobados' },
      { href: '/admin/hubs/paquetes', label: 'Paquetes' },
      { href: '/admin/hubs/pagos', label: 'Pagos' },
      { href: '/admin/hubs/piloto', label: 'Piloto' },
      { href: '/admin/hubs/ajustes', label: 'Ajustes' },
    ],
  },
  { href: '/admin/moderacion', label: 'Moderación', perm: 'moderation' },
  { href: '/admin/reportes', label: 'Reportes y soporte', perm: 'tickets' },
  { href: '/admin/devoluciones', label: 'Devoluciones', perm: 'returns' },
  { href: '/admin/finanzas', label: 'Finanzas', perm: 'finance' },
  { href: '/admin/facturacion', label: 'Facturación', perm: 'finance' },
  { href: '/admin/incidencias-pago', label: 'Disputas y reembolsos', perm: 'paymentIncidents' },
  { href: '/admin/pagos-moncash', label: 'Pagos de MonCash', perm: 'paymentIncidents' },
  { href: '/admin/comisiones', label: 'Comisiones y payouts', perm: 'commissions' },
  { href: '/admin/metodos-cobro', label: 'Métodos de cobro', perm: 'payoutAccounts.verify' },
  { href: '/admin/solicitudes', label: 'Solicitudes de retiro', perm: 'payoutRequests' },
  { href: '/admin/pagados', label: 'Pagados', perm: 'paidHistory' },
  { href: '/admin/referencias-bancarias', label: 'Referencias bancarias', perm: 'bankReferences' },
  { href: '/admin/pagos-lote', label: 'Pagos por lote', perm: 'payoutBatches' },
  { href: '/admin/usuarios', label: 'Usuarios', perm: 'users' },
  { href: '/admin/busquedas', label: 'Búsquedas', perm: 'searchStats' },
  { href: '/admin/captacion', label: 'Captación de vendedores', perm: 'recruitment' },
  { href: '/admin/capacidad', label: 'Capacidad', perm: 'capacity' },
  {
    href: '/admin/configuracion', label: 'Configuración', perm: 'settings', pages: [
      { href: '/admin/configuracion/general', label: 'General' },
      { href: '/admin/configuracion/portada', label: 'Portada' },
      { href: '/admin/configuracion/impuestos', label: 'Impuestos' },
      { href: '/admin/configuracion/comisiones', label: 'Comisiones' },
      { href: '/admin/configuracion/envios', label: 'Envíos' },
      { href: '/admin/configuracion/pagos', label: 'Pagos' },
      { href: '/admin/configuracion/monedas', label: 'Monedas' },
      { href: '/admin/configuracion/notificaciones', label: 'Notificaciones' },
      { href: '/admin/configuracion/disputas', label: 'Disputas' },
      { href: '/admin/configuracion/ayuda', label: 'Ayuda y redes' },
      { href: '/admin/configuracion/seo', label: 'SEO' },
      { href: '/admin/configuracion/google', label: 'Google' },
      { href: '/admin/configuracion/seguridad', label: 'Seguridad' },
      { href: '/admin/configuracion/roles', label: 'Roles y permisos' },
      { href: '/admin/configuracion/verificacion', label: 'Verificación de producción' },
    ],
  },
  { href: '/admin/politicas', label: 'Políticas legales', perm: 'policies' },
];

const holds = (path: string) => (x: { href: string }) => path === x.href || path.startsWith(x.href + '/');
export const sectionFor = (path: string) => SECTIONS.find(holds(path));
/** The page of the menu, in the sections that have a list. */
export const pageFor = (path: string) => sectionFor(path)?.pages?.find(holds(path));

/** Plain-language summary of each staff role, shown on the "no permission" screen and in Settings → Roles. */
export const ROLE_SCOPE: Partial<Record<Role, { can: string[]; cannot: string[] }>> = {
  SUPPORT: {
    can: [
      'Ver el dashboard operativo (pedidos y colas de trabajo, sin cifras de ventas).',
      'Consultar pedidos y actualizar el seguimiento de los envíos.',
      'Cancelar compras antes del envío y resolver solicitudes de cancelación (el reembolso lo emite un administrador).',
      'Atender reportes y tickets de soporte: asignar, responder, cambiar estado y notas internas.',
      'Gestionar devoluciones: aprobar, rechazar, generar etiqueta, recibir e inspeccionar.',
    ],
    cannot: [
      'Emitir reembolsos ni reembolsos sin devolución (solo Administrador).',
      'Moderar productos, gestionar vendedores o categorías.',
      'Ver finanzas, comisiones, payouts, usuarios o la configuración.',
    ],
  },
  MODERATOR: {
    can: [
      'Ver el dashboard operativo (pedidos y colas de trabajo, sin cifras de ventas).',
      'Revisar, aprobar, rechazar y suspender productos.',
      'Revisar vendedores: aprobar, suspender o reactivar tiendas.',
      'Consultar categorías y sus atributos (solo lectura).',
      'Consultar pedidos y atender reportes y tickets de soporte.',
    ],
    cannot: [
      'Crear vendedores ni verificar sus métodos de cobro (solo Administrador).',
      'Crear, editar o archivar categorías y atributos (solo Administrador).',
      'Gestionar devoluciones o actualizar seguimientos de envío (rol Soporte).',
      'Ver finanzas, comisiones, payouts, usuarios o la configuración.',
    ],
  },
};

export const roleList = (roles: Role[]) =>
  roles.filter((r) => r !== 'CUSTOMER' && r !== 'SELLER').map((r) => t(ROLE_NAMES[r])).join(', ');
