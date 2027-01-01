'use client';
import Link from 'next/link';
import { Activity, CheckCircle2, Code2, CreditCard, Database, KeyRound, Languages, Layers, LayoutTemplate, Mail, Receipt, Send, Settings, Shield, ShieldCheck, Star, Store, Truck, UserPlus, Users, Wrench } from 'lucide-react';
import { cn } from '@/lib/utils';
import { t } from '@/lib/i18n';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input, Select } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/misc';
import { CountrySelect } from '@/components/shop/geo-fields';
import { DeliveryCountryCard } from '@/components/admin/delivery-country-card';
import { ProductTranslationEditor } from '@/components/admin/product-translation-editor';
import { ProductAiEditor } from '@/components/admin/product-ai-editor';
import { entityLabel, RECEIPT_TAX_ID_TYPES } from '@/lib/entities';
import { SettingsPage, useSettingsForm } from '@/components/admin/settings/settings-form';

function General() {
  const { s, d, set, rate, setRate } = useSettingsForm();
  const cur = s['marketplace.currency'];
  /** Empty box stays empty (the API then explains the allowed range); otherwise a number. */
  const numOrBlank = (v: string) => (v === '' || v === '.' ? '' : v.endsWith('.') || !Number.isFinite(Number(v)) ? v : Number(v));
  const setReco = (patch: Record<string, any>) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), recommendations: { ...(s['catalog.listing']?.recommendations ?? {}), ...patch } });
  const setSellerStats = (patch: Record<string, any>) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), sellerStats: { ...(s['catalog.listing']?.sellerStats ?? {}), ...patch } });
  const statsRowFields = (rows: [key: string, label: string, min: number, max: number][], hint = 'Por página. Entre {a} y {b}.') => rows.map(([k, label, a, b]) => (
    <Field key={k} label={t(label)} hint={t(hint, { a, b })}>
      <Input inputMode="numeric" value={String(s['catalog.listing']?.sellerStats?.[k] ?? '')} onChange={(e) => setSellerStats({ [k]: numOrBlank(e.target.value.replace(/[^\d]/g, '')) })} />
    </Field>
  ));
  const SYS_ICON: Record<string, any> = { API: Code2, PAYMENTS: CreditCard, STORAGE: Database, MODERATION: Layers, SHIPPING: Truck, EMAIL: Send };
  const allOk = d.system.every((x: any) => x.status === 'Operativo');
  const TONE: Record<string, any> = { Operativo: 'green', 'Modo prueba': 'amber', 'Con retraso': 'amber', 'Con fallas': 'amber', Desactivado: 'gray', 'Sin configurar': 'gray', Caído: 'red' };
  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <div className="space-y-5">
        <Card>
          <CardHeader icon={<Store />} title={t('Información del marketplace')} subtitle={t('Configura la información básica y la identidad de tu plataforma.')} />
          <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
            <Field label={t('Nombre del marketplace')} required><Input rule="businessName" value={s['marketplace.name']} onChange={(e) => set('marketplace.name', e.target.value)} /></Field>
            <Field label={t('URL base')} required><Input value={s['marketplace.base_url']} onChange={(e) => set('marketplace.base_url', e.target.value)} /></Field>
            <Field label={t('Moneda del marketplace')} required>
              <Select value={cur} onChange={(e) => set('marketplace.currency', e.target.value)}>
                {d.currencies.map((c: any) => <option key={c.code} value={c.code}>{c.code} – {c.name}</option>)}
              </Select>
            </Field>
            <Field label={t('Idioma predeterminado')} required>
              <Select value={s['marketplace.locale']} onChange={(e) => set('marketplace.locale', e.target.value)}><option value="es">Español</option><option value="en">English</option><option value="fr">Français</option><option value="ht">Kreyòl ayisyen</option><option value="pt">Português (Brasil)</option></Select>
            </Field>
            <CountrySelect label={t('País predeterminado')} value={s['marketplace.default_country']} onChange={(v) => set('marketplace.default_country', v)} />
            <Field label={t('Correo de soporte')} required><Input rule="email" icon={<Mail />} value={s['marketplace.support_email']} onChange={(e) => set('marketplace.support_email', e.target.value)} /></Field>
            <Field label={t('Comisión por venta')} required><Input rule="percent" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value.replace(/[^\d.]/g, ''))} suffix="%" /></Field>
          </div>
          <p className="px-5 pb-5 text-xs text-muted">{t('El marketplace opera en una sola moneda. Los pedidos anteriores conservan su moneda original. Los impuestos se configuran por país en Configuración → Impuestos.')}</p>
        </Card>
        <Card>
          <CardHeader icon={<LayoutTemplate />} title={t('Catálogo')} subtitle={t('Cómo se listan los productos en el catálogo, las categorías y la búsqueda.')} />
          <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
            <Field label={t('Productos por página')} required hint={t('Entre {a} y {b}. Al superar esta cantidad, el catálogo muestra páginas.', { a: 4, b: 60 })}>
              <Input inputMode="numeric" value={String(s['catalog.listing']?.pageSize ?? '')} onChange={(e) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), pageSize: Number(e.target.value.replace(/[^\d]/g, '')) || '' })} />
            </Field>
            <Field label={t('Fotos de los productos')} hint={t('Se aplica a las tarjetas de producto (portada, catálogo, búsqueda, relacionados, favoritos). En la página del producto la foto siempre se ve completa. Las fotos nunca se deforman.')}>
              <Select value={s['catalog.listing']?.imageFit ?? 'COVER'} onChange={(e) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), imageFit: e.target.value })}>
                <option value="COVER">{t('Llenar la tarjeta (recomendado)')}</option>
                <option value="CONTAIN">{t('Foto completa con márgenes blancos')}</option>
              </Select>
            </Field>
            <Field label={t('Ancho recomendado de las fotos')} hint={t('Píxeles. Ancho y alto recomendados definen la proporción que se sugiere a los vendedores.')}>
              <Input inputMode="numeric" suffix="px" value={String(s['catalog.listing']?.imageGuide?.recommendedWidth ?? '')} onChange={(e) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), imageGuide: { ...(s['catalog.listing']?.imageGuide ?? {}), recommendedWidth: Number(e.target.value.replace(/[^\d]/g, '')) || '' } })} />
            </Field>
            <Field label={t('Alto recomendado de las fotos')} hint={t('Píxeles. Ancho y alto recomendados definen la proporción que se sugiere a los vendedores.')}>
              <Input inputMode="numeric" suffix="px" value={String(s['catalog.listing']?.imageGuide?.recommendedHeight ?? '')} onChange={(e) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), imageGuide: { ...(s['catalog.listing']?.imageGuide ?? {}), recommendedHeight: Number(e.target.value.replace(/[^\d]/g, '')) || '' } })} />
            </Field>
            <Field label={t('Ancho mínimo de las fotos')} hint={t('Píxeles. Por debajo, el editor avisa al vendedor de que la foto puede verse borrosa.')}>
              <Input inputMode="numeric" suffix="px" value={String(s['catalog.listing']?.imageGuide?.minWidth ?? '')} onChange={(e) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), imageGuide: { ...(s['catalog.listing']?.imageGuide ?? {}), minWidth: Number(e.target.value.replace(/[^\d]/g, '')) || '' } })} />
            </Field>
            <Field label={t('Alto mínimo de las fotos')} hint={t('Píxeles. Por debajo, el editor avisa al vendedor de que la foto puede verse borrosa.')}>
              <Input inputMode="numeric" suffix="px" value={String(s['catalog.listing']?.imageGuide?.minHeight ?? '')} onChange={(e) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), imageGuide: { ...(s['catalog.listing']?.imageGuide ?? {}), minHeight: Number(e.target.value.replace(/[^\d]/g, '')) || '' } })} />
            </Field>
            <div className="flex items-start gap-3 rounded-xl border border-line p-4 sm:col-span-2">
              <span className="flex-1"><b className="block text-sm">{t('Optimizar fotos al subirlas')}</b><span className="text-xs text-muted">{t('El navegador del vendedor convierte las fotos a WebP y reduce las muy grandes antes de subirlas. Las subidas son más rápidas y no superan el límite de 8 MB. Nunca se agrandan ni se deforman.')}</span></span>
              <Switch checked={s['catalog.listing']?.imageCompression?.enabled !== false} onCheckedChange={(v) => ((patch: any) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), imageCompression: { ...(s['catalog.listing']?.imageCompression ?? {}), ...patch } }))({ enabled: v })} />
            </div>
            <Field label={t('Lado máximo de las fotos')} hint={t('Píxeles. El lado más largo se reduce a este tamaño; no puede ser menor que el tamaño recomendado.')}>
              <Input inputMode="numeric" suffix="px" value={String(s['catalog.listing']?.imageCompression?.maxSide ?? '')} onChange={(e) => ((patch: any) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), imageCompression: { ...(s['catalog.listing']?.imageCompression ?? {}), ...patch } }))({ maxSide: Number(e.target.value.replace(/[^\d]/g, '')) || '' })} />
            </Field>
            <Field label={t('Calidad de compresión')} hint={t('Entre 50 y 100. Con 85 la diferencia no se nota y el archivo pesa mucho menos.')}>
              <Input inputMode="numeric" suffix="%" value={String(s['catalog.listing']?.imageCompression?.quality ?? '')} onChange={(e) => ((patch: any) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), imageCompression: { ...(s['catalog.listing']?.imageCompression ?? {}), ...patch } }))({ quality: Number(e.target.value.replace(/[^\d]/g, '')) || '' })} />
            </Field>
            <div className="flex items-start gap-3 rounded-xl border border-line p-4 sm:col-span-2">
              <span className="flex-1"><b className="block text-sm">{t('Video del producto')}</b><span className="text-xs text-muted">{t('Los vendedores pueden subir un video por producto (MP4, WebM o MOV). El archivo va directo al almacenamiento, sin pasar por el servidor, y en la ficha solo se descarga cuando el comprador lo reproduce. Al desactivarlo no se pueden subir videos nuevos; los ya publicados se siguen mostrando.')}</span></span>
              <Switch checked={s['catalog.listing']?.video?.enabled !== false} onCheckedChange={(v) => ((patch: any) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), video: { ...(s['catalog.listing']?.video ?? {}), ...patch } }))({ enabled: v })} />
            </div>
            <Field label={t('Duración máxima del video')} hint={t('Segundos. Entre {a} y {b}.', { a: 5, b: 300 })}>
              <Input inputMode="numeric" suffix="s" value={String(s['catalog.listing']?.video?.maxSeconds ?? '')} onChange={(e) => ((patch: any) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), video: { ...(s['catalog.listing']?.video ?? {}), ...patch } }))({ maxSeconds: Number(e.target.value.replace(/[^\d]/g, '')) || '' })} />
            </Field>
            <Field label={t('Tamaño máximo del video')} hint={t('MB. Entre {a} y {b}. Supabase debe permitir ese tamaño (Storage → Settings → Upload file size limit).', { a: 1, b: 100 })}>
              <Input inputMode="numeric" suffix="MB" value={String(s['catalog.listing']?.video?.maxMb ?? '')} onChange={(e) => ((patch: any) => set('catalog.listing', { ...(s['catalog.listing'] ?? {}), video: { ...(s['catalog.listing']?.video ?? {}), ...patch } }))({ maxMb: Number(e.target.value.replace(/[^\d]/g, '')) || '' })} />
            </Field>
            <div className="sm:col-span-2 border-t border-line pt-4"><b className="block text-sm">{t('Recomendaciones')}</b><span className="text-xs text-muted">{t('Cómo se eligen los productos de «También te puede interesar», «Recomendado para ti» y «Completa tu compra».')}</span></div>
            <Field label={t('Candidatos entre los que se elige')} hint={t('Se muestran productos al azar entre los mejores candidatos, dando más probabilidad a los más relevantes, para que no salgan siempre los mismos. En la portada son al menos el triple de los que se muestran. Entre {a} y {b}.', { a: 4, b: 48 })}>
              <Input inputMode="numeric" value={String(s['catalog.listing']?.recommendations?.poolSize ?? '')} onChange={(e) => setReco({ poolSize: numOrBlank(e.target.value.replace(/[^\d]/g, '')) })} />
            </Field>
            <Field label={t('Peso de la misma categoría')} hint={t('Cuánto cuenta ser de la misma categoría frente a «vistos juntos». Más alto = productos más parecidos. Entre {a} y {b}.', { a: 0, b: 5 })}>
              <Input inputMode="decimal" value={String(s['catalog.listing']?.recommendations?.categoryWeight ?? '')} onChange={(e) => setReco({ categoryWeight: numOrBlank(e.target.value.replace(/[^\d.]/g, '')) })} />
            </Field>
            <Field label={t('Personas mínimas para relacionar dos productos')} hint={t('Dos productos solo se consideran «vistos juntos» si al menos este número de personas distintas vio ambos. Se aplica en el siguiente recálculo (cada 6 horas). Entre {a} y {b}.', { a: 1, b: 10 })}>
              <Input inputMode="numeric" value={String(s['catalog.listing']?.recommendations?.minCoViewers ?? '')} onChange={(e) => setReco({ minCoViewers: numOrBlank(e.target.value.replace(/[^\d]/g, '')) })} />
            </Field>
            <Field label={t('Días que cuenta lo ya visto')} hint={t('En la página del producto y el carrito, lo que el comprador abrió en estos días aparece menos. 0 = desactivado. Entre {a} y {b}.', { a: 0, b: 30 })}>
              <Input inputMode="numeric" value={String(s['catalog.listing']?.recommendations?.seenDays ?? '')} onChange={(e) => setReco({ seenDays: numOrBlank(e.target.value.replace(/[^\d]/g, '')) })} />
            </Field>
            <Field label={t('Rebaja de lo ya visto')} hint={t('Cuánto baja la puntuación de lo ya visto. 100 = solo aparece si no queda nada más.')}>
              <Input inputMode="numeric" suffix="%" value={String(s['catalog.listing']?.recommendations?.seenPenalty ?? '')} onChange={(e) => setReco({ seenPenalty: numOrBlank(e.target.value.replace(/[^\d]/g, '')) })} />
            </Field>
            <div className="sm:col-span-2 border-t border-line pt-4"><b className="block text-sm">{t('Listas del panel del vendedor')}</b><span className="text-xs text-muted">{t('Cuántas filas muestra cada lista del panel del vendedor antes de pasar de página. «Filas en las listas del vendedor» vale para Productos, Pedidos, Devoluciones, Cupones, Equipo, Facturas y los movimientos y retiros de Finanzas.')}</span></div>
            {statsRowFields([['productRows', 'Filas en «Por producto»', 5, 50], ['listRows', 'Filas en las demás listas', 3, 50], ['opportunityChips', 'Búsquedas en «Oportunidades»', 4, 60], ['inventoryRows', 'Filas en «Inventario»', 5, 50], ['movementRows', 'Filas en «Movimientos recientes»', 3, 50], ['flashRows', 'Filas en «Ofertas relámpago»', 5, 50], ['statementRows', 'Filas en «Estado de cuenta»', 5, 50], ['dashboardStockRows', 'Filas en «Inventario y disponibilidad»', 5, 50], ['dashboardActivityRows', 'Filas en «Actividad reciente»', 5, 50], ['sellerListRows', 'Filas en las listas del vendedor', 5, 50]])}
            <div className="sm:col-span-2 border-t border-line pt-4"><b className="block text-sm">{t('Listas de la cuenta del usuario')}</b><span className="text-xs text-muted">{t('Cuántas filas muestra cada lista de Mi cuenta antes de pasar de página. «Filas en las listas de la cuenta» vale para todas menos «Mis enlaces»; Favoritos muestra siempre filas completas, de 12 en 12 productos.')}</span></div>
            {statsRowFields([['accountListRows', 'Filas en las listas de la cuenta', 5, 50], ['sharedLinkRows', 'Filas en «Mis enlaces»', 5, 50]])}
            <div className="sm:col-span-2 border-t border-line pt-4"><b className="block text-sm">{t('Listas del panel del administrador')}</b><span className="text-xs text-muted">{t('Cuántas filas muestran Verificación de identidad, Devoluciones, Disputas y reembolsos, Comisiones y payouts, Métodos de cobro, Solicitudes de retiro, Referencias bancarias y Pagados antes de pasar de página.')}</span></div>
            {statsRowFields([['adminListRows', 'Filas en las listas del administrador', 5, 50]])}
            <div className="sm:col-span-2 border-t border-line pt-4"><b className="block text-sm">{t('Página del pedido')}</b><span className="text-xs text-muted">{t('Cuántos eventos, los más recientes, muestra «Historial de eventos» antes de pulsar «Ver todo».')}</span></div>
            {statsRowFields([['orderEventRows', 'Eventos en «Historial de eventos»', 3, 50]], 'Entre {a} y {b}.')}
          </div>
        </Card>
        <ProductTranslationEditor value={s['catalog.translation']} onChange={(v) => set('catalog.translation', v)} />
        <ProductAiEditor value={s['catalog.ai_assistant']} onChange={(v) => set('catalog.ai_assistant', v)} />
        <Card>
          <CardHeader icon={<Receipt />} title={t('Recibos')} subtitle={t('Qué tiendas muestran su identificación fiscal en el recibo del comprador.')} />
          <div className="grid grid-cols-1 gap-3 p-5 sm:grid-cols-3">
            {RECEIPT_TAX_ID_TYPES.map((code) => {
              const list: string[] = s['receipts.seller_tax_id']?.entityTypes ?? [];
              return (
                <div key={code} className="flex items-center gap-3 rounded-xl border border-line p-4">
                  <span className="flex-1 text-sm font-semibold">{entityLabel(code)}</span>
                  <Switch
                    checked={list.includes(code)}
                    onCheckedChange={(v) => set('receipts.seller_tax_id', { entityTypes: v ? [...list.filter((c) => c !== code), code] : list.filter((c) => c !== code) })}
                  />
                </div>
              );
            })}
          </div>
          <p className="px-5 pb-5 text-xs text-muted">{t('La identificación fiscal de personas físicas, empresas individuales / autónomos y «Otro» nunca se muestra, porque puede ser un documento personal (SSN, Cédula, CPF). Solo la ve el comprador en su recibo; vendedores y personal no la reciben en el detalle del pedido.')}</p>
        </Card>
        <DeliveryCountryCard
          value={s['geo.delivery'] ?? { ipDetection: true, showSelector: true, countries: [] }}
          defaultCountry={s['marketplace.default_country']}
          onChange={(v) => set('geo.delivery', v)}
        />
        <Card>
          <CardHeader icon={<Settings />} title={t('Opciones del marketplace')} subtitle={t('Controla las funcionalidades principales de tu plataforma.')} />
          <div className="grid grid-cols-1 gap-3 p-5 sm:grid-cols-2">
            {[['features.featured_products', Star, t('Producto destacado'), t('Permite destacar productos en la portada.')], ['features.seller_registration', UserPlus, t('Registro de vendedores'), t('Permite el registro de nuevos vendedores en la plataforma.')], ['features.mandatory_moderation', Shield, t('Moderación obligatoria'), t('Revisa y aprueba productos y cambios antes de publicarlos.')], ['features.email_notifications', Mail, t('Notificaciones por email'), t('Envía notificaciones automáticas a vendedores y clientes.')], ['features.maintenance_mode', Wrench, t('Modo mantenimiento'), t('Cierra el sitio temporalmente: solo los administradores pueden entrar y usarlo.')], ['features.browser_language', Languages, t('Idioma del navegador'), t('En la primera visita, muestra el sitio en el idioma del navegador si es uno de los cinco disponibles. La elección del visitante en el selector siempre tiene prioridad.')], ['features.mfa_staff_required', KeyRound, t('Verificación en dos pasos para el equipo'), t('Soporte, moderadores y administradores deben escribir el código de su app de autenticación para usar el panel del equipo.')], ['features.mfa_seller_payouts_required', KeyRound, t('Verificación en dos pasos para cobros de vendedores'), t('Los dueños de tienda deben escribir el código de su app de autenticación para cambiar métodos de cobro, datos fiscales y retiros.')], ['features.low_stock_notices', Layers, t('Aviso diario de stock bajo'), t('Cada mañana, el dueño de cada tienda recibe en la campana y por correo las variantes que llegaron a su stock mínimo.')], ['features.follower_new_product_notices', Users, t('Avisos a seguidores de tiendas'), t('Quien sigue una tienda recibe un aviso cuando publica un producto nuevo (como máximo uno por tienda y día).')], ['features.store_directory', Store, t('Directorio de tiendas'), t('Muestra la página pública «Vendedores» con el listado de tiendas y sus enlaces en el menú, el pie de página, la portada y las tiendas. Apagado, el listado no existe; la página de cada tienda sigue abierta.')]].map(([k, I, title, desc]: any) => (
              <div key={k} className="flex items-start gap-3 rounded-xl border border-line p-4"><span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600"><I className="size-5" /></span><span className="flex-1"><b className="block text-sm">{t(title)}</b><span className="text-xs text-muted">{t(desc)}</span></span><Switch checked={!!s[k]} onCheckedChange={(v) => set(k, v)} /></div>
            ))}
          </div>
        </Card>
      </div>
      <Card className="h-fit">
        <CardHeader icon={<Activity />} title={t('Estado del sistema')} subtitle={t('Monitorea la disponibilidad de los servicios principales.')} />
        <div className="space-y-3 p-5">
          {d.system.map((x: any) => { const I = SYS_ICON[x.code] ?? Activity; return (
            <div key={x.code} className="flex items-center gap-3 rounded-xl border border-line p-3"><span className="grid size-10 place-items-center rounded-xl bg-brand-50 text-brand-600"><I className="size-5" /></span><span className="flex-1"><b className="block text-sm">{t(x.name)}</b><span className="text-xs text-muted">{t(x.description)}</span>{x.detail && <span className="block text-xs text-muted" data-status-detail>{x.details?.length ? x.details.map((d: any) => t(d.text, d.vars)).join(' · ') : x.detail}</span>}</span><Badge tone={TONE[x.status] ?? 'amber'}>{t(x.status)}</Badge></div>
          ); })}
          <p className={cn('flex items-center gap-2 rounded-xl p-3 text-sm', allOk ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800')}>{allOk ? <CheckCircle2 className="size-4" /> : <ShieldCheck className="size-4" />} {allOk ? t('Todos los servicios están funcionando correctamente.') : t('Algunos servicios están en modo prueba o requieren configuración.')}</p>
          <Link href="/admin/configuracion/verificacion" className="block text-sm font-semibold text-brand-700 hover:underline">{t('Ver la verificación de producción completa')}</Link>
        </div>
      </Card>
    </div>
  );
}

export default function GeneralPage() {
  return <SettingsPage title={t('General')} wide><General /></SettingsPage>;
}
