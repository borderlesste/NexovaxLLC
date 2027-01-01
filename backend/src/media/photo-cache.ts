import { DEFAULT_CAPACITY } from '../capacity/capacity-settings';

const MB = 1024 * 1024;
export type CachedPhoto = { buf: Buffer; type: string };

/** Small in-memory LRU for hot catalog images. */
export class PhotoCache {
  private readonly map = new Map<string, CachedPhoto>();
  private used = 0;
  constructor(private maxBytes: number) {}

  get bytes() {
    return this.used;
  }

  /** Limit in megabytes (Admin → Capacidad): with a smaller one the oldest photos leave at once. */
  limit(mb: number) {
    this.maxBytes = mb * MB;
    this.trim();
  }

  get(k: string) {
    const v = this.map.get(k);
    if (v) {
      this.map.delete(k);
      this.map.set(k, v);
    }
    return v;
  }

  set(k: string, v: CachedPhoto) {
    this.drop(k); // two visitors can ask for the same photo at once: its size counts only once
    this.map.set(k, v);
    this.used += v.buf.length;
    this.trim();
  }

  private drop(k: string) {
    const old = this.map.get(k);
    if (!old) return;
    this.map.delete(k);
    this.used -= old.buf.length;
  }

  private trim() {
    while (this.used > this.maxBytes && this.map.size) this.drop(this.map.keys().next().value!);
  }
}

/** The one of this server: its size follows the setting platform.capacity (CapacityService). */
export const photoCache = new PhotoCache(DEFAULT_CAPACITY.photoCacheMb * MB);
