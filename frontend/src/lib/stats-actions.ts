/** Where each button of Vendedor → Estadísticas → «Sugerencias» goes. A test checks that every page exists. */
export type StatsAction = 'COUPON' | 'PRICE' | 'EDIT' | 'STOCK';
/** `?ir=` of the product editor: what the seller came to do (see components/seller/product-editor-guide). */
export type EditorGoal = 'precio' | 'publicacion';

const editor = (id: string, goal: EditorGoal) => `/vendedor/productos/${id}/editar?ir=${goal}`;

export function statsActionHref(action: StatsAction, productId: string): string {
  switch (action) {
    case 'COUPON': return `/vendedor/cupones?producto=${productId}`;
    case 'PRICE': return editor(productId, 'precio');
    case 'EDIT': return editor(productId, 'publicacion');
    case 'STOCK': return `/vendedor/inventario?producto=${productId}`;
  }
}
