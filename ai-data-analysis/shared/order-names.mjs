export const listingPath = '/erp/sc/data/mws/listing';

export async function orderListings(client, sid, rows) {
  const skus = [...new Set(rows.map(row => row.sku).filter(Boolean))];
  const products = [];
  for (let start = 0; start < skus.length; start += 10) {
    const search_value = skus.slice(start, start + 10);
    let offset = 0;
    while (true) {
      const {data, total} = await client.read(listingPath, {sid, search_field:'seller_sku', search_value, exact_search:1, offset, length:100});
      if (!Array.isArray(data) || !Number.isSafeInteger(Number(total)) || total == null) throw Error('Listing 分页响应无效');
      for (const listing of data) {
        if ((listing.sid != null && String(listing.sid) !== sid) || !search_value.includes(listing.seller_sku)) continue;
        products.push({sid, asin:listing.asin, sku:listing.seller_sku, name:listing.local_name || listing.item_name,
          operatorName:[...new Set((listing.principal_info || []).map(person=>person.principal_name?.trim()).filter(Boolean))].join('、')});
      }
      offset += data.length;
      if (offset >= Number(total)) break;
      if (!data.length || offset >= 1000000) throw Error('Listing 分页不完整');
    }
  }
  return products;
}

export function attachOrderNames(rows, products) {
  const key = row => JSON.stringify([String(row.sid), row.asin, row.sku]);
  const index = new Map();
  for (const product of products || []) index.set(key(product), product);
  return rows.map(row => {
    const product = row.asin && row.sku && index.get(key(row));
    return {...row, productName:product?.name || row.productName || null,
      operatorName:product ? product.operatorName || null : row.operatorName || null};
  });
}
