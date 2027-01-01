export async function fetchItems() {
  const r = await fetch('https://api.example.com/items');
  return r.json();
}
