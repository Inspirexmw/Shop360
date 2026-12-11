(function(){'use strict';
const oldMatches=window.shop360MatchingVariants;
if(typeof oldMatches==='function')window.shop360MatchingVariants=function(p,q){return oldMatches(p,q).filter(v=>!v.archived)};
const oldProductMatches=window.shop360ProductMatches;
if(typeof oldProductMatches==='function')window.shop360ProductMatches=function(p,q){return(p?.variants||[]).some(v=>!v.archived)&&oldProductMatches(p,q)};
const oldInventory=window.renderInventory;
if(typeof oldInventory==='function')window.renderInventory=function(){
 const originalProducts=state.products;
 state.products=originalProducts.filter(p=>(p.variants||[]).some(v=>!v.archived)).map(p=>Object.assign({},p,{variants:(p.variants||[]).filter(v=>!v.archived)}));
 try{oldInventory()}finally{state.products=originalProducts}
 document.querySelectorAll('.inv-product').forEach(card=>{
  const button=card.querySelector('button[onclick^="viewProduct("]');
  const id=Number((button?.getAttribute('onclick')||'').match(/viewProduct\((\d+)\)/)?.[1]);
  const p=productById(id);if(!p)return;
  const active=(p.variants||[]).filter(v=>!v.archived);
  if(!active.length){card.remove();return}
  const sku=card.querySelector('.inv-product-sku');
  if(sku){const first=active[0];sku.textContent='SKU '+(first.sku||'Not assigned')+' · '+active.length+' active variant'+(active.length===1?'':'s')}
 });
};
if(typeof window.variantOptions==='function'){
 const oldOptions=window.variantOptions;
 window.variantOptions=function(p){return(p?.variants||[]).filter(v=>!v.archived).map(v=>'<option value="'+esc(v.sku)+'">'+esc(v.color||'')+' · Size '+esc(v.size??'')+' ('+esc(v.sku)+')</option>').join('')};
}
const oldBarcode=window.addPosBarcodeToCart;
if(typeof oldBarcode==='function')window.addPosBarcodeToCart=function(value){
 const code=normalizeBarcode(value);
 for(const p of state.products||[]){
  const v=(p.variants||[]).find(x=>normalizeBarcode(x.barcode)===code);
  if(v?.archived){toast('This variant has been moved out of the active product catalogue.');return false}
 }
 return oldBarcode(value);
};
const oldView=window.viewProduct;
if(typeof oldView==='function')window.viewProduct=function(id){
 oldView(id);
 const p=productById(id),table=document.querySelector('#modalBody table');
 if(!p||!table||!table.tBodies[0])return;
 [...table.tBodies[0].rows].forEach(row=>{
  const sku=row.cells[0]?.textContent?.trim(),v=(p.variants||[]).find(x=>x.sku===sku);
  if(!v||v.archived)row.remove();
 });
};
function migrateLegacyVariantPrices(){
 if(!stateReady){setTimeout(migrateLegacyVariantPrices,250);return}
 state.migrations=Array.isArray(state.migrations)?state.migrations:[];
 const key='product-level-selling-price-v1';
 if(state.migrations.includes(key))return;
 (state.products||[]).forEach(p=>(p.variants||[]).forEach(v=>{if(Object.prototype.hasOwnProperty.call(v,'sellingPrice'))delete v.sellingPrice}));
 state.migrations.push(key);
 // No persist(): page-load migration saves are already handled by load(), and a
 // standalone full-state save here would race other sessions. The cleanup is
 // idempotent, so it simply repeats until the marker comes from a normal save.
}
setTimeout(migrateLegacyVariantPrices,0);
})();