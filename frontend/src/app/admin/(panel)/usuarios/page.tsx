'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Search, Shield, UserCog } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { fmtDate } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Avatar, Checkbox, Dialog, Empty, Pagination, Spinner } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { t } from '@/lib/i18n';
import { AccountDeletions } from '@/components/admin/account-deletions';
import { ReasonDialog } from '@/components/admin/reason-dialog';
import { useAuth } from '@/lib/auth';

const ROLES: [string, string][] = [['CUSTOMER', 'Comprador'], ['SELLER', 'Vendedor'], ['SUPPORT', 'Soporte'], ['MODERATOR', 'Moderador'], ['ADMIN', 'Administrador'], ['SUPER_ADMIN', 'Super admin']];
/** What each role really unlocks (enforced by the API, see backend/src/auth/auth.ts). */
const ROLE_HINTS: Record<string, string> = {
  CUSTOMER: 'Puede comprar y reservar preventas.',
  SELLER: 'Puede gestionar su tienda. Sin este rol, su tienda deja de estar disponible desde su cuenta.',
  SUPPORT: 'Panel: pedidos, reportes de soporte y devoluciones.',
  MODERATOR: 'Panel: productos, tiendas, categorías y moderación.',
  ADMIN: 'Todo el panel, salvo modificar cuentas de administradores.',
  SUPER_ADMIN: 'Todo, incluidas las cuentas y roles de administradores.',
};
/** Account states (users.status): not the product labels of the shared status map. */
const ACCOUNT_STATUS: Record<string, [string, 'green' | 'amber' | 'red' | 'gray']> = {
  ACTIVE: ['Activa', 'green'],
  PENDING_VERIFICATION: ['Correo sin confirmar', 'amber'],
  SUSPENDED: ['Suspendida', 'red'],
  BLOCKED: ['Bloqueada', 'red'],
  CLOSED: ['Eliminada', 'gray'],
};
const AccountStatus = ({ status }: { status: string }) => {
  const [label, tone] = ACCOUNT_STATUS[status] ?? [status, 'gray'];
  return <Badge tone={tone}>{t(label)}</Badge>;
};

export default function UsersPage() {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [role, setRole] = useState('');
  const [page, setPage] = useState(1);
  const [edit, setEdit] = useState<any>(null);
  // Role or status change waiting for confirmation (its dialog replaces the account's while it is open).
  const [ask, setAsk] = useState<{ role: string; grant: boolean } | { status: 'ACTIVE' | 'SUSPENDED' } | null>(null);
  const [busy, setBusy] = useState(false);
  const { me } = useAuth();
  const iAmSuper = !!me?.roles.includes('SUPER_ADMIN');
  const editIsAdmin = !!edit && (edit.roles.includes('ADMIN') || edit.roles.includes('SUPER_ADMIN'));
  // Same hierarchy as the API: only a super admin touches administrator accounts or roles; nobody edits their own status.
  const roleLocked = (r: string) => busy || (!iAmSuper && (editIsAdmin || r === 'ADMIN' || r === 'SUPER_ADMIN'));
  const statusLocked = busy || !edit || edit.id === me?.id || (!iAmSuper && editIsAdmin) || !['ACTIVE', 'SUSPENDED'].includes(edit.status);
  const q = useQuery({ queryKey: ['admin-users', search, role, page], queryFn: () => get(`/admin/users?search=${encodeURIComponent(search)}&role=${role}&page=${page}`) });
  const toggle = async (r: string, grant: boolean) => {
    if (roleLocked(r)) return false;
    setBusy(true);
    try {
      await post(`/admin/users/${edit.id}/roles`, { role: r, grant });
      setEdit({ ...edit, roles: grant ? [...edit.roles, r] : edit.roles.filter((x: string) => x !== r) });
      qc.invalidateQueries({ queryKey: ['admin-users'] });
      toast.success(t('Roles actualizados.'));
      return true;
    } catch (e) { toast.error(errorMessage(e)); return false; } finally { setBusy(false); }
  };
  const setStatus = async (status: 'ACTIVE' | 'SUSPENDED', reason: string) => {
    if (statusLocked) return false;
    setBusy(true);
    try {
      await post(`/admin/users/${edit.id}/status`, { status, reason: reason || undefined });
      setEdit({ ...edit, status });
      qc.invalidateQueries({ queryKey: ['admin-users'] });
      toast.success(status === 'SUSPENDED' ? t('Cuenta suspendida: se cerró su acceso y no podrá iniciar sesión.') : t('Cuenta reactivada.'));
      return true;
    } catch (e) { toast.error(errorMessage(e)); return false; } finally { setBusy(false); }
  };
  return (
    <>
      <PageHeader crumbs={[{ label: t('Panel') }, { label: t('Usuarios') }]} title={t('Usuarios')} description={t('Consulta las cuentas y gestiona roles y permisos del equipo.')} />
      <AccountDeletions />
      <Card>
        <div className="flex flex-wrap gap-3 p-4">
          <Input icon={<Search />} placeholder={t('Buscar por nombre o correo...')} value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} className="max-w-sm" />
          <Select value={role} onChange={(e) => { setRole(e.target.value); setPage(1); }} className="w-48"><option value="">{t('Rol: Todos')}</option>{ROLES.map(([v, l]) => <option key={v} value={v}>{t(l)}</option>)}</Select>
        </div>
        {q.isLoading ? <div className="grid place-items-center py-10"><Spinner /></div> : queryFailed(q) ? <QueryError q={q} /> : !q.data?.items.length ? <Empty title={t('Sin usuarios')} /> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="bg-surface text-left text-xs font-semibold text-muted"><tr><th className="px-5 py-3">{t('Usuario')}</th><th>{t('Roles')}</th><th>{t('Pedidos')}</th><th>{t('Registro')}</th><th>{t('Último acceso')}</th><th>{t('Estado')}</th><th /></tr></thead>
              <tbody className="divide-y divide-line">{q.data.items.map((u: any) => (
                <tr key={u.id}><td className="px-5 py-3"><span className="flex items-center gap-3"><Avatar name={u.name} size={34} /><span><b>{u.name}</b><span className="block text-xs text-muted">{u.email}</span></span></span></td>
                  <td><span className="flex flex-wrap gap-1">{u.roles.map((r: string) => <Badge key={r} tone={['ADMIN', 'SUPER_ADMIN'].includes(r) ? 'red' : r === 'SELLER' ? 'green' : 'violet'}>{t(ROLES.find(([v]) => v === r)?.[1] ?? r)}</Badge>)}</span></td>
                  <td>{u.orders}</td><td className="text-muted">{fmtDate(u.createdAt)}</td><td className="text-muted">{fmtDate(u.lastLoginAt)}</td><td><AccountStatus status={u.status} /></td>
                  <td className="pr-5 text-right"><Button size="sm" variant="secondary" onClick={() => setEdit(u)}><UserCog /> {t('Gestionar')}</Button></td></tr>
              ))}</tbody>
            </table>
            <Pagination page={page} pageSize={25} total={q.data.total} onPage={setPage} label={t('usuarios')} />
          </div>
        )}
      </Card>
      {edit && !ask && (
        <Dialog open onOpenChange={(o) => !o && setEdit(null)} title={edit.name} description={edit.email}>
          <p className="mb-2 flex items-center gap-2 font-bold"><Shield className="size-4 text-brand-600" /> {t('Roles y permisos')}</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{ROLES.map(([v, l]) => (
            <div key={v} className={roleLocked(v) && !busy ? 'opacity-60' : undefined} title={roleLocked(v) && !busy ? t('Solo un super administrador puede cambiar este rol.') : undefined}>
              <Checkbox checked={edit.roles.includes(v)} disabled={roleLocked(v)} onChange={(g) => setAsk({ role: v, grant: g })} label={t(l)} />
              <p className="ml-6 text-xs text-muted">{t(ROLE_HINTS[v])}</p>
            </div>
          ))}</div>
          <div className="mt-5 flex items-center justify-between gap-3 border-t border-line pt-4"><span className="text-sm">{t('Estado de la cuenta:')}{' '}<AccountStatus status={edit.status} /></span>
            {edit.status === 'SUSPENDED' ? <Button size="sm" disabled={statusLocked} onClick={() => setAsk({ status: 'ACTIVE' })}>{t('Reactivar')}</Button> : <Button size="sm" variant="danger" disabled={statusLocked} onClick={() => setAsk({ status: 'SUSPENDED' })}>{t('Suspender cuenta')}</Button>}</div>
          <p className="mt-2 text-xs text-muted">{t('Suspender cierra sus sesiones, impide iniciar sesión y bloquea compras, ventas y el panel. Su tienda, si tiene una, se suspende aparte en Vendedores.')}</p>
        </Dialog>
      )}
      {edit && ask && 'role' in ask && (
        <ReasonDialog reason="none" danger={!ask.grant || ask.role === 'ADMIN' || ask.role === 'SUPER_ADMIN'} description={`${edit.name} · ${edit.email}`}
          title={t(ask.grant ? '¿Dar el rol {r}?' : '¿Quitar el rol {r}?', { r: t(ROLES.find(([v]) => v === ask.role)?.[1] ?? ask.role) })} confirmLabel={t('Confirmar')}
          onClose={() => setAsk(null)} onConfirm={() => toggle(ask.role, ask.grant)}>
          <p className="text-sm text-muted">{t(ROLE_HINTS[ask.role])}</p>
        </ReasonDialog>
      )}
      {edit && ask && 'status' in ask && (
        <ReasonDialog reason={ask.status === 'SUSPENDED' ? 'required' : 'optional'} danger={ask.status === 'SUSPENDED'} description={`${edit.name} · ${edit.email}`}
          title={ask.status === 'SUSPENDED' ? t('Suspender cuenta') : t('Reactivar cuenta')} confirmLabel={ask.status === 'SUSPENDED' ? t('Suspender cuenta') : t('Reactivar')}
          onClose={() => setAsk(null)} onConfirm={(reason) => setStatus(ask.status, reason)}>
          <p className="mb-3 text-sm text-muted">{t('El motivo queda registrado en la auditoría.')}</p>
        </ReasonDialog>
      )}
    </>
  );
}
