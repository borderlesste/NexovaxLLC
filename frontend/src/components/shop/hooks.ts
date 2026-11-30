'use client';
import { t } from '@/lib/i18n';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { errorMessage, get, post, put } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { guestCart } from '@/lib/guest-cart';

export function useRequireAuth() {
  const { session } = useAuth();
  const router = useRouter();
  return (next?: string) => {
    if (session) return true;
    toast.info(t('Inicia sesión para continuar.'));
    router.push(`/auth/iniciar-sesion?next=${encodeURIComponent(next ?? window.location.pathname + window.location.search)}`);
    return false;
  };
}

export function useAddToCart() {
  const qc = useQueryClient();
  const { session } = useAuth();
  const m = useMutation({
    mutationFn: (v: { variantId: string; quantity: number; buyNow?: boolean }) => post('/cart/items', v),
    onSuccess: (cart, v) => {
      qc.setQueryData(['cart'], cart);
      qc.invalidateQueries({ queryKey: ['me'] });
      if (!v.buyNow) toast.success(t('Producto agregado al carrito.'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return {
    ...m,
    /**
     * Adds `quantity` on top of what the cart holds. With `buyNow` ("Comprar ahora") it only makes sure the
     * cart holds at least `quantity`: a product already in the cart is not added again before checkout.
     */
    add: (variantId: string, quantity = 1, opts?: { buyNow?: boolean }) => {
      const buyNow = !!opts?.buyNow;
      // Without an account the product goes to the browser's guest cart; paying asks to sign in.
      if (!session) {
        if (buyNow) guestCart.atLeast(variantId, quantity);
        else guestCart.add(variantId, quantity);
        qc.invalidateQueries({ queryKey: ['guest-cart'] });
        if (!buyNow) toast.success(t('Producto agregado al carrito.'));
        return Promise.resolve({ guest: true });
      }
      return m.mutateAsync({ variantId, quantity, ...(buyNow ? { buyNow: true } : {}) }).catch(() => null);
    },
  };
}

/**
 * "Comprar ahora": takes the buyer to the checkout with this product, never adding units on top of
 * what is already in the cart (only "Agregar al carrito" adds). If the line is missing it is added
 * with the chosen quantity; if it has fewer units than chosen it is raised to that quantity; if it
 * already has as many or more it is left as it is. Works the same for the guest and account carts.
 * Returns how many units were added (0 when the cart already had them), or null on error.
 */
export function useBuyNow() {
  const qc = useQueryClient();
  const { session } = useAuth();
  const [pending, setPending] = useState(false);
  const buy = async (variantId: string, quantity = 1): Promise<number | null> => {
    if (!session) {
      const line = guestCart.lines().find((l) => l.variantId === variantId);
      if (line && line.quantity >= quantity) return 0;
      if (line) guestCart.set(variantId, quantity);
      else guestCart.add(variantId, quantity);
      qc.invalidateQueries({ queryKey: ['guest-cart'] });
      return quantity - (line?.quantity ?? 0);
    }
    setPending(true);
    try {
      // Always the server's current cart, not a cached copy: another tab may have changed it.
      const cart = await qc.fetchQuery({ queryKey: ['cart'], queryFn: () => get('/cart'), staleTime: 0 });
      const line = (cart?.groups ?? []).flatMap((g: any) => g.items).find((i: any) => i.variantId === variantId);
      if (line && line.quantity >= quantity) return 0;
      const next = line ? await put(`/cart/items/${line.id}`, { quantity }) : await post('/cart/items', { variantId, quantity });
      qc.setQueryData(['cart'], next);
      qc.invalidateQueries({ queryKey: ['me'] });
      return quantity - (line?.quantity ?? 0);
    } catch (e) {
      toast.error(errorMessage(e));
      return null;
    } finally {
      setPending(false);
    }
  };
  return { buy, isPending: pending };
}

export function useToggleFavorite() {
  const qc = useQueryClient();
  const requireAuth = useRequireAuth();
  const m = useMutation({
    mutationFn: (productId: string) => post<{ favorite: boolean }>(`/me/favorites/${productId}`),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['me'] });
      qc.invalidateQueries({ queryKey: ['favorites'] });
      toast.success(r.favorite ? 'Agregado a favoritos.' : t('Eliminado de favoritos.'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return { ...m, toggle: (id: string) => requireAuth() && m.mutate(id) };
}
