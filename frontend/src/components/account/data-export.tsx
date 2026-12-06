'use client';
import { useState } from 'react';
import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get } from '@/lib/api';
import { t } from '@/lib/i18n';
import { Button } from '@/components/ui/button';

/**
 * «Descargar mis datos»: a JSON copy of the account's personal data (profile, addresses, orders,
 * reviews, messages, accepted policies…). Right of access and portability (GDPR, CCPA and similar laws).
 */
export function DataExportCard() {
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    try {
      const data = await get('/me/data-export');
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `nexovax-mis-datos-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success(t('Descargamos una copia de tus datos.'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card mt-6 p-6" data-data-export>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-xl">
          <h2 className="text-lg font-bold">{t('Descargar mis datos')}</h2>
          <p className="mt-1 text-sm text-muted">{t('Obtén una copia de tus datos personales (perfil, direcciones, pedidos, opiniones, conversaciones, notificaciones, tu tienda y políticas aceptadas) en un archivo JSON.')}</p>
        </div>
        <Button variant="outline" size="sm" loading={busy} onClick={download} data-data-export-download><Download /> {t('Descargar')}</Button>
      </div>
    </div>
  );
}
