import { cartTotal } from '../lib/cart';
import { fetchItems } from '../lib/api';

export default async function Page() {
  const items = await fetchItems();
  return <main>합계: {cartTotal(items)}</main>;
}
