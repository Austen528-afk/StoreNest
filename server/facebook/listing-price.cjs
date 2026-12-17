"use strict";
module.exports = function listingPrice(item) {
  const money=value=>"R"+Number(value).toFixed(2);
  if (item.item_type!=="service") return money(item.price);
  const {price_range_min:min,price_range_max:max}=item;
  if (min!=null && max!=null && Number(min)!==Number(max)) return money(min)+" – "+money(max);
  const value=min ?? max ?? (Number(item.price)>0 ? item.price : null);
  return value==null ? "Request a quote" : money(value);
};
