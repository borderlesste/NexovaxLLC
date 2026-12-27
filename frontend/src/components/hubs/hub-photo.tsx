'use client';
import { useEffect, useRef, useState } from 'react';
import { Camera, ImageIcon } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, fetchBlobUrl } from '@/lib/api';
import { shrinkPhoto } from '@/lib/shrink-photo';
import { fmtDateTime } from '@/lib/utils';
import { hubPhotoLabel } from '@/lib/hubs';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/misc';

/** A private photo of the box, downloaded only when somebody asks to see it. */
export function HubPhotoButton({ path, kind, at }: { path: string; kind: string; at: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  const show = async () => {
    if (url) return setOpen(true);
    setBusy(true);
    try {
      setUrl(await fetchBlobUrl(path));
      setOpen(true);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button size="sm" variant="outline" onClick={show} loading={busy} data-hub-photo={kind}><ImageIcon /> {hubPhotoLabel(kind)}</Button>
      {url && (
        <Dialog open={open} onOpenChange={setOpen} size="lg" title={hubPhotoLabel(kind)} description={fmtDateTime(at)}>
          <img src={url} alt={hubPhotoLabel(kind)} className="max-h-[65dvh] w-full rounded-lg bg-surface object-contain" />
        </Dialog>
      )}
    </>
  );
}

/** Long side of the photos sent: the code written on the box stays legible. */
const MAX_SIDE = 2000;

/** Takes or picks one photo of the box; what to do with it is up to the caller. */
export function HubPhotoInput({ label, preview, busy, onPick }: { label: string; preview?: string | null; busy?: boolean; onPick: (f: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const pick = async (f?: File) => {
    if (input.current) input.current.value = '';
    if (!f) return;
    setReading(true);
    try { onPick(await shrinkPhoto(f, MAX_SIDE)); } finally { setReading(false); }
  };
  return (
    <div className="flex flex-wrap items-center gap-3">
      {preview && <img src={preview} alt="" className="size-24 rounded-lg border border-line bg-surface object-cover" />}
      <Button type="button" variant="secondary" onClick={() => input.current?.click()} loading={busy || reading} data-hub-photo-input><Camera /> {label}</Button>
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => void pick(e.target.files?.[0])} />
    </div>
  );
}
