export interface CartItem { price: number; qty: number }

/** 장바구니 합계 */
export function cartTotal(items: CartItem[]): number {
  return items.reduce((s, i) => s + i.price * i.qty, 0);
}
