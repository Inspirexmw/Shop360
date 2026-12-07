// Shop360 product image management — private Cloudflare R2 storage.
(function () {
  if (window.__shop360ProductImagesLoaded) return;
  window.__shop360ProductImagesLoaded = true;
  var cache = new Map();
  var MAX_SOURCE = 15 * 1024 * 1024;
  var MAX_OUTPUT = 300 * 1024;
  function say(message) { if (typeof toast === "function") toast(message); else alert(message); }
  function escText(value) { return String(value == null ? "" : value).replace(/[&<>"']/g, function(c) { return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]; }); }
  function keyFor(p, v) { return (v && v.imageKey) || (p && p.mainImageKey) || ""; }

  async function readUrl(key) {
    var hit = cache.get(key);
    if (hit && hit.until > Date.now()) return hit.url;
    var r = await fetch("/api/product-images?key=" + encodeURIComponent(key), {credentials:"same-origin",cache:"no-store"});
    var j = await r.json().catch(function(){return {};});
    if (!r.ok || !j.url) throw new Error(j.error || "Could not load product image.");
    cache.set(key,{url:j.url,until:Date.now()+240000});
    return j.url;
  }
  function hydrateSlots(root) {
    (root || document).querySelectorAll(".shop360-image-slot[data-image-key]").forEach(async function(slot) {
      var key = slot.dataset.imageKey;
      if (!key || slot.dataset.loading === "1" || slot.dataset.loaded === "1") return;
      slot.dataset.loading = "1";
      try {
        var url = await readUrl(key), img = slot.querySelector("img");
        if (!img) return;
        img.onload = function(){img.style.display="block";var ph=slot.querySelector(".shop360-image-placeholder");if(ph)ph.style.display="none";};
        img.src = url; slot.dataset.loaded = "1";
      } catch(e) { console.warn("[Shop360] Image read failed:",e); }
      finally { slot.dataset.loading = "0"; }
    });
  }
  function setCardImage(host,key,alt) {
    if (!host) return;
    var old=host.querySelector(".shop360-card-image"), fallback=host.querySelector(".pos-product-emoji,.inv-product-emoji");
    if (!key) { if(old)old.remove();if(fallback)fallback.style.display="";return; }
    if(old && old.dataset.imageKey===key)return;
    if(old)old.remove();if(fallback)fallback.style.display="none";
    var img=document.createElement("img");img.className="shop360-card-image";img.alt=alt||"Product";img.loading="lazy";img.dataset.imageKey=key;host.insertBefore(img,host.firstChild);
    readUrl(key).then(function(url){img.src=url;}).catch(function(e){console.warn("[Shop360] Card image failed:",e);img.remove();if(fallback)fallback.style.display="";});
  }
  function hydrateInventory() {
    document.querySelectorAll("#inventoryProductGrid .inv-product-card[data-product-id]").forEach(function(card){
      var p=productById(card.dataset.productId),host=card.querySelector(".inv-product-visual");
      if(p&&host)setCardImage(host,p.mainImageKey||((p.variants||[]).find(function(v){return v.imageKey;})||{}).imageKey||"",productTitle(p));
    });
  }
  function hydratePos() {
    document.querySelectorAll("#posProducts .pos-product[data-product-id]").forEach(function(card){
      var p=productById(card.dataset.productId),host=card.querySelector(".pos-product-top"),sel=card.querySelector("select[id^='pos-sku-']");
      if(!p||!host)return;
      function update(){var v=sel?variantBySku(p,sel.value):null;setCardImage(host,keyFor(p,v),productTitle(p));}
      update();
      if(sel&&!sel.dataset.shop360ImageBound){sel.dataset.shop360ImageBound="1";sel.addEventListener("change",update);}
    });
  }
  async function optimise(file) {
    if(!file || !file.type || file.type.indexOf("image/")!==0)throw new Error("Choose an image file.");
    if(file.size>MAX_SOURCE)throw new Error("Choose an image smaller than 15 MB.");
    var bitmap;
    try { bitmap=await createImageBitmap(file); } catch(e) { throw new Error("This image cannot be opened. Choose a JPG, PNG or WebP photo."); }
    var scale=Math.min(1,1600/Math.max(bitmap.width,bitmap.height)),canvas=document.createElement("canvas");
    canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    var ctx=canvas.getContext("2d");if(!ctx)throw new Error("Image optimisation is not supported on this device.");
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);if(bitmap.close)bitmap.close();
    function blobAt(q){return new Promise(function(resolve,reject){canvas.toBlob(function(b){b?resolve(b):reject(new Error("Could not optimise image."));},"image/webp",q);});}
    var blob=await blobAt(.84);
    if(blob.type!=="image/webp")throw new Error("WebP conversion is not available in this browser.");
    for(var q of [.76,.68,.60,.52]){if(blob.size<=MAX_OUTPUT)break;blob=await blobAt(q);}
    if(blob.size>MAX_OUTPUT)throw new Error("Photo is still too large after optimisation. Try a smaller image.");
    return new File([blob],"shop360-product.webp",{type:"image/webp",lastModified:Date.now()});
  }
  async function upload(productId,file,sku) {
    var image=await optimise(file);
    var r=await fetch("/api/product-images",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({productId:String(productId),variantSku:sku||undefined,contentType:image.type})});
    var j=await r.json().catch(function(){return {};});
    if(!r.ok||!j.uploadUrl||!j.key)throw new Error(j.error||"Could not prepare image upload.");
    var put=await fetch(j.uploadUrl,{method:"PUT",headers:j.headers||{"Content-Type":image.type},body:image});
    if(!put.ok)throw new Error("Image upload failed ("+put.status+"). Check the R2 bucket CORS settings.");
    cache.delete(j.key);return j.key;
  }
  async function removeObject(productId,key) {
    if(!key)return;
    var r=await fetch("/api/product-images",{method:"DELETE",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({productId:String(productId),key:key})});
    var j=await r.json().catch(function(){return {};});
    if(!r.ok)throw new Error(j.error||"Could not remove stored image.");
    cache.delete(key);
  }
  function preview(input,file) {
    var host=input.closest(".shop360-image-control"),box=host&&host.querySelector(".shop360-local-preview");
    if(!box)return;
    if(box.dataset.url)URL.revokeObjectURL(box.dataset.url);
    if(!file){box.innerHTML="";return;}
    var url=URL.createObjectURL(file);box.dataset.url=url;box.innerHTML='<img src="'+url+'" alt="Selected image preview">';
  }
  function addMainPicker() {
    var chips=document.getElementById("aiChips");
    if(!chips||chips.querySelector("[data-new-main-image]"))return;
    var box=document.createElement("div");box.className="shop360-new-main-image";box.dataset.newMainImage="1";
    box.innerHTML='<div class="shop360-image-heading"><b>Product photo</b><span>Optional · default image</span></div><div class="shop360-image-control"><div class="shop360-local-preview"></div><div class="shop360-image-actions"><label class="btn secondary shop360-image-pick">Choose photo<input type="file" accept="image/*" data-new-main hidden></label><label class="btn secondary shop360-image-pick">Take photo<input type="file" accept="image/*" capture="environment" data-new-main hidden></label></div><small class="muted">Colour photos can be added separately below. Other colours use this default image.</small></div>';
    chips.appendChild(box);
  }
  function addColourPicker(block) {
    if(!block||block.querySelector("[data-new-colour-image]"))return;
    var box=document.createElement("div");box.className="shop360-new-colour-image";box.dataset.newColourImage="1";
    box.innerHTML='<div class="shop360-image-heading"><b>Colour photo</b><span>Optional · shared across sizes</span></div><div class="shop360-image-control"><div class="shop360-local-preview"></div><div class="shop360-image-actions"><label class="btn secondary shop360-image-pick">Choose photo<input type="file" accept="image/*" data-new-colour hidden></label><label class="btn secondary shop360-image-pick">Take photo<input type="file" accept="image/*" capture="environment" data-new-colour hidden></label></div></div>';
    block.appendChild(box);
  }
  function groupsFor(p) {
    var groups=new Map();
    (p.variants||[]).forEach(function(v){var c=String(v.color||"Unspecified");if(!groups.has(c))groups.set(c,[]);groups.get(c).push(v);});
    return Array.from(groups.entries());
  }
  function controlHtml(scope,pid,color,key) {
    var colorAttr=color==null?"":' data-color="'+escText(color)+'"';
    var current=key?'<div class="shop360-image-slot shop360-current-image" data-image-key="'+escText(key)+'"><span class="shop360-image-placeholder">▧</span><img alt="Current product image" style="display:none"></div>':"";
    return '<div class="shop360-image-control" data-image-scope="'+scope+'" data-product-id="'+escText(pid)+'"'+colorAttr+'>'+current+'<div class="shop360-local-preview"></div><div class="shop360-image-actions"><label class="btn secondary shop360-image-pick">Choose photo<input type="file" accept="image/*" data-image-file="'+scope+'" hidden></label><label class="btn secondary shop360-image-pick">Take photo<input type="file" accept="image/*" capture="environment" data-image-file="'+scope+'" hidden></label>'+(key?'<button type="button" class="tiny-btn" data-image-remove="'+scope+'">Remove image</button>':"")+'</div><small class="muted">Automatically resized and saved as WebP.</small></div>';
  }
  function managerHtml(p) {
    var colours=groupsFor(p).map(function(entry){
      var color=entry[0],vs=entry[1],key=(vs.find(function(v){return v.imageKey;})||{}).imageKey||"";
      return '<section class="shop360-existing-colour"><div class="shop360-image-heading"><b>'+escText(color)+'</b><span class="muted">'+vs.length+' size variant'+(vs.length===1?"":"s")+'</span></div>'+controlHtml("variant",p.id,color,key)+'</section>';
    }).join("");
    return '<div class="shop360-image-manager"><div class="shop360-image-heading"><div><b>Product images</b><p class="muted">Main image and individual colour photos.</p></div></div><section class="shop360-existing-main"><div class="shop360-image-heading"><b>Main product photo</b><span class="muted">Default image</span></div>'+controlHtml("main",p.id,null,p.mainImageKey||"")+'</section><div class="shop360-image-colours"><h4>Colour photos</h4>'+colours+'</div></div>';
  }
  function attachManager(p) {
    var body=document.getElementById("modalBody");if(!body||!p)return;
    var old=body.querySelector(".shop360-image-manager");if(old)old.remove();
    var wrap=document.createElement("div");wrap.innerHTML=managerHtml(p);
    var manager=wrap.firstElementChild,table=body.querySelector(".table-wrap");
    if(table)table.insertAdjacentElement("beforebegin",manager);else body.appendChild(manager);
    hydrateSlots(manager);
  }
  function waitForSaves() {
    return new Promise(function(resolve){
      var start=Date.now();
      (function check(){
        if(typeof savePending!=="undefined"&&typeof saveQueue!=="undefined"&&!savePending&&saveQueue.length===0)return resolve();
        if(Date.now()-start>12000)return resolve();
        setTimeout(check,60);
      })();
    });
  }
  async function saveNewImages(pid,mainFile,colourFiles) {
    var p=productById(pid);if(!p)return;
    var jobs=[];
    if(mainFile)jobs.push((async function(){p.mainImageKey=await upload(pid,mainFile);})());
    colourFiles.forEach(function(item){
      var first=(p.variants||[]).find(function(v){return String(v.color).toLowerCase()===item.color.toLowerCase();});
      if(!first)return;
      jobs.push((async function(){var key=await upload(pid,item.file,first.sku);(p.variants||[]).filter(function(v){return String(v.color).toLowerCase()===item.color.toLowerCase();}).forEach(function(v){v.imageKey=key;});})());
    });
    var results=await Promise.allSettled(jobs),failed=results.filter(function(x){return x.status==="rejected";});
    if(jobs.length){persist();renderAll();viewProduct(pid);}
    if(failed.length)say(failed.length+" image upload(s) did not finish. Retry from Product images.");
    else if(jobs.length)say("Product images uploaded and saved.");
  }
  async function updateImage(pid,scope,color,file) {
    var p=productById(pid);if(!p||!file)return;
    var vs=scope==="variant"?(p.variants||[]).filter(function(v){return String(v.color)===String(color);}):[];
    if(scope==="variant"&&!vs.length)throw new Error("Colour variant not found.");
    var first=vs[0],old=scope==="main"?(p.mainImageKey||""):((vs.find(function(v){return v.imageKey;})||{}).imageKey||"");
    var key=await upload(pid,file,first&&first.sku);
    if(scope==="main")p.mainImageKey=key;else vs.forEach(function(v){v.imageKey=key;});
    persist();await waitForSaves();
    var saved=productById(pid),savedKey=scope==="main"?(saved&&saved.mainImageKey):(((saved&&saved.variants)||[]).find(function(v){return String(v.color)===String(color)&&v.imageKey;})||{}).imageKey;
    if(savedKey!==key)throw new Error("The new image uploaded, but Shop360 could not save its reference. The previous image has been kept.");
    if(old&&old!==key){try{await removeObject(pid,old);}catch(e){console.warn("[Shop360] Previous image cleanup failed:",e);}}
    renderAll();viewProduct(pid);say(scope==="main"?"Main product photo updated.":"Colour photo updated.");
  }
  async function removeImage(pid,scope,color) {
    var p=productById(pid);if(!p)return;
    var vs=scope==="variant"?(p.variants||[]).filter(function(v){return String(v.color)===String(color);}):[];
    var key=scope==="main"?(p.mainImageKey||""):((vs.find(function(v){return v.imageKey;})||{}).imageKey||"");
    if(!key||!confirm("Remove this stored product image?"))return;
    if(scope==="main")delete p.mainImageKey;else vs.forEach(function(v){delete v.imageKey;});
    persist();await waitForSaves();
    var saved=productById(pid),stillReferenced=scope==="main"?(saved&&saved.mainImageKey===key):(((saved&&saved.variants)||[]).some(function(v){return String(v.color)===String(color)&&v.imageKey===key;}));
    if(stillReferenced)throw new Error("Shop360 could not save the removal. The stored image has been kept.");
    try{await removeObject(pid,key);}catch(e){say("Image reference removed, but storage cleanup failed: "+e.message);}
    renderAll();viewProduct(pid);say("Product image removed.");
  }
  function styles() {
    if(document.getElementById("shop360-product-image-styles"))return;
    var s=document.createElement("style");s.id="shop360-product-image-styles";
    s.textContent=".shop360-image-manager{margin:14px 0 18px;padding:14px;border:1px solid var(--line,#e5e9ef);border-radius:14px;background:var(--surface,#fff)}.shop360-image-heading{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:9px}.shop360-image-heading b{font-size:12px}.shop360-image-heading p{margin:3px 0 0;font-size:11px}.shop360-existing-main,.shop360-existing-colour,.shop360-new-main-image,.shop360-new-colour-image{padding:11px;margin:9px 0;border:1px solid var(--line,#e5e9ef);border-radius:11px;background:var(--surface-2,#f8fafc)}.shop360-image-colours{margin-top:12px}.shop360-image-colours h4{font-size:12px;margin:0 0 8px}.shop360-image-control{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.shop360-image-actions{display:flex;align-items:center;gap:7px;flex-wrap:wrap}.shop360-image-pick{position:relative;overflow:hidden;cursor:pointer}.shop360-image-pick input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}.shop360-current-image,.shop360-local-preview{width:76px;height:76px;flex:0 0 76px;border-radius:10px;overflow:hidden;background:var(--surface,#fff);border:1px solid var(--line,#e5e9ef)}.shop360-current-image img,.shop360-local-preview img{width:100%;height:100%;object-fit:cover}.shop360-image-slot{position:relative}.shop360-image-placeholder{position:absolute;inset:0;display:grid;place-items:center;color:var(--muted,#8491a2);font-size:22px}.shop360-image-control small{width:100%;font-size:10px}.shop360-new-main-image{margin:12px 0}.shop360-new-colour-image{margin:10px 0 2px;padding:9px}.shop360-card-image{display:block;object-fit:cover}.inv-product-visual{position:relative;overflow:hidden}.inv-product-visual>.shop360-card-image{position:absolute;inset:0;width:100%;height:100%;border-radius:inherit}.inv-product-visual .inv-product-category,.inv-product-visual .inv-more{position:relative;z-index:2}.pos-product-top{position:relative}.pos-product-top>.shop360-card-image{width:76px;height:76px;flex:0 0 76px;border-radius:12px}@media(max-width:640px){.shop360-image-manager{padding:10px}.shop360-image-actions{width:100%}.shop360-image-actions .btn{font-size:11px;padding:8px 10px}}";
    document.head.appendChild(s);
  }
  function bindEvents() {
    document.addEventListener("change",async function(e){
      var input=e.target;if(!(input instanceof HTMLInputElement)||input.type!=="file")return;
      var file=input.files&&input.files[0];if(!file)return;
      try{
        if(input.hasAttribute("data-new-main")||input.hasAttribute("data-new-colour")){preview(input,file);return;}
        var control=input.closest("[data-image-scope]");if(!control)return;
        preview(input,file);input.disabled=true;
        try{await updateImage(control.dataset.productId,input.dataset.imageFile,control.dataset.color||"",file);}
        finally{input.disabled=false;}
      }catch(err){say(err.message||"Image upload failed.");}
      finally{input.value="";}
    });
    document.addEventListener("click",async function(e){
      var button=e.target.closest("[data-image-remove]");if(!button)return;
      var control=button.closest("[data-image-scope]");if(!control)return;
      button.disabled=true;
      try{await removeImage(control.dataset.productId,button.dataset.imageRemove,control.dataset.color||"");}
      catch(err){say(err.message||"Could not remove image.");}
      finally{button.disabled=false;}
    });
  }
  function wrap() {
    if(typeof aiRender==="function"){var ar=aiRender;window.aiRender=function(){var r=ar.apply(this,arguments);addMainPicker();return r;};}
    if(typeof aiAddColor==="function"){var ac=aiAddColor;window.aiAddColor=function(){var r=ac.apply(this,arguments);var blocks=document.querySelectorAll("#aiColors .color-block");addColourPicker(blocks[blocks.length-1]);return r;};}
    if(typeof saveProduct==="function"){var sp=saveProduct;window.saveProduct=async function(e){
      var form=e&&e.currentTarget,main=form&&form.querySelector("[data-new-main]"),mainFile=main&&main.files&&main.files[0];
      var colours=form?Array.from(form.querySelectorAll("#aiColors .color-block")).map(function(b){return{color:(b.querySelector(".ai-color")||{}).value||"",file:(b.querySelector("[data-new-colour]")||{}).files&&b.querySelector("[data-new-colour]").files[0]};}).filter(function(x){return x.color.trim()&&x.file;}):[];
      var id=Math.max(0,...state.products.map(function(p){return Number(p.id)||0;}))+1;
      sp.apply(this,arguments);var p=productById(id);if(!p||(!mainFile&&!colours.length))return;
      say("Product saved. Uploading and optimising images…");await waitForSaves();await saveNewImages(id,mainFile,colours);
    };}
    if(typeof viewProduct==="function"){var vp=viewProduct;window.viewProduct=function(id){var r=vp.apply(this,arguments);var p=productById(id);if(p)attachManager(p);return r;};}
    if(typeof renderInventory==="function"){var ri=renderInventory;window.renderInventory=function(){var r=ri.apply(this,arguments);hydrateInventory();return r;};}
    if(typeof renderPosProducts==="function"){var rp=renderPosProducts;window.renderPosProducts=function(){var r=rp.apply(this,arguments);hydratePos();return r;};}
  }
  styles();bindEvents();wrap();
})();