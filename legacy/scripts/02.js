(function(){
  if (window.__shop360MobileNavReady) return;
  window.__shop360MobileNavReady = true;
  const sidebar = document.querySelector('.sidebar');
  if (!sidebar) return;

  const items = [
    ['dashboard','Dashboard'],['pos','POS'],['inventory','Inventory'],['sales','Sales'],
    ['daily','Daily'],['suppliers','Suppliers'],
    ['customers','Customers'],['layaway','Lay-by'],['finance','Finance'],
    ['reports','Reports'],['team','Team'],['audit','Audit'],['settings','Settings']
  ];

  function sourceFor(key){
    if(key==='inventory:products') return sidebar.querySelector('.nav-subnav button[data-page="inventory"]');
    if(key==='inventory') return sidebar.querySelector('.nav-group[data-nav-group="inventory"] > .nav-group-toggle');
    if(key==='finance') return sidebar.querySelector('.finance-nav-group > .nav-group-toggle');
    if(key==='settings') return sidebar.querySelector('.side-bottom button[onclick*="openSettings"]');
    if(key.startsWith('finance:')) return sidebar.querySelector('[data-page="finance"][data-fin-tab="'+key.split(':')[1]+'"]');
    return sidebar.querySelector('.nav button[data-page="'+key+'"]:not([data-fin-tab])');
  }

  function isFormOpen(){
    const b=document.getElementById('modalBackdrop');
    return !!b && b.classList.contains('show');
  }

  // A form is dirty when any field differs from the value it was rendered with.
  function isFormDirty(){
    const body=document.getElementById('modalBody');
    if(!body) return false;
    return [...body.querySelectorAll('input,select,textarea')].some(el=>{
      if(el.disabled || el.type==='hidden' || el.type==='button' || el.type==='submit' || el.type==='file') return false;
      if(el.type==='checkbox' || el.type==='radio') return el.checked!==el.defaultChecked;
      if(el.tagName==='SELECT') return [...el.options].some(o=>o.selected!==o.defaultSelected);
      return el.value!==el.defaultValue;
    });
  }

  function activate(key){
    const source=sourceFor(key); if(!source) return;
    source.click();
    if(key.startsWith('finance:')){
      const group=document.getElementById('financeNavGroup');
      if(group) group.classList.add('is-open');
    }
  }

  // Mobile Inventory opens a focused bottom sheet, never the desktop sidebar.
  const inventoryMenu=document.createElement('div');
  inventoryMenu.className='mobile-inventory-overlay';
  inventoryMenu.id='mobileInventoryMenu';
  inventoryMenu.innerHTML='<div class="mobile-inventory-backdrop" data-inventory-close></div><section class="mobile-inventory-sheet" role="dialog" aria-modal="true" aria-labelledby="mobileInventoryTitle" tabindex="-1"><div class="mobile-inventory-sheet-head"><div><span class="mobile-inventory-kicker">SHOP MANAGEMENT</span><h2 id="mobileInventoryTitle">Inventory</h2><p>Choose an inventory section</p></div><button type="button" class="mobile-inventory-close" aria-label="Close Inventory menu" data-inventory-close>×</button></div><div class="mobile-inventory-grid"></div></section>';
  document.body.appendChild(inventoryMenu);
  const inventoryGrid=inventoryMenu.querySelector('.mobile-inventory-grid');
  const inventoryPages=[
    ['inventory:products','Products'],
    ['orders','Stock Orders'],
    ['receiving','Stock Log'],
    ['barcodes','Barcode Management']
  ];
  const inventoryIcons={
    'inventory:products':'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="8" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/><rect x="13" y="13" width="8" height="8" rx="1.5"/></svg>',
    'orders':'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3h8l4 4v14H7z"/><path d="M15 3v5h4M10 12h6M10 16h6"/></svg>',
    'receiving':'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5"/><path d="M4 17v3h16v-3"/></svg>',
    'barcodes':'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5v14M6 5v14M9 5v14M13 5v14M15 5v14M19 5v14M21 5v14"/></svg>'
  };
  inventoryPages.forEach(([key,label])=>{
    const source=sourceFor(key);
    if(!source) return;
    const button=document.createElement('button');
    button.type='button';
    button.className='mobile-inventory-option';
    button.innerHTML='<span class="mobile-inventory-option-icon">'+inventoryIcons[key]+'</span><span class="mobile-inventory-option-copy"><b></b><small>Open section</small></span><span class="mobile-inventory-option-arrow" aria-hidden="true">→</span>';
    button.querySelector('b').textContent=label;
    button.addEventListener('click',()=>{
      closeMobileInventoryMenu();
      requestNavigate(key);
    });
    inventoryGrid.appendChild(button);
  });

  function closeMobileInventoryMenu(){
    inventoryMenu.classList.remove('show');
    const trigger=nav && nav.querySelector('[data-mobile-key="inventory"]');
    if(trigger) trigger.setAttribute('aria-expanded','false');
  }

  function openMobileInventoryMenu(){
    if(!window.matchMedia('(max-width: 900px)').matches){
      requestNavigate('inventory');
      return;
    }
    const isOpen=inventoryMenu.classList.contains('show');
    if(isOpen){ closeMobileInventoryMenu(); return; }
    inventoryMenu.classList.add('show');
    const trigger=nav && nav.querySelector('[data-mobile-key="inventory"]');
    if(trigger) trigger.setAttribute('aria-expanded','true');
    window.requestAnimationFrame(()=>inventoryMenu.querySelector('.mobile-inventory-sheet').focus());
  }

  inventoryMenu.addEventListener('click',e=>{
    if(e.target.closest('[data-inventory-close]')) closeMobileInventoryMenu();
  });
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape' && inventoryMenu.classList.contains('show')){
      closeMobileInventoryMenu();
      const trigger=nav && nav.querySelector('[data-mobile-key="inventory"]');
      if(trigger) trigger.focus();
    }
  });

  // Mobile Finance opens a focused bottom sheet with the existing Finance sections.
  const financeMenu=document.createElement('div');
  financeMenu.className='mobile-finance-overlay';
  financeMenu.id='mobileFinanceMenu';
  financeMenu.innerHTML='<div class="mobile-finance-backdrop" data-finance-close></div><section class="mobile-finance-sheet" role="dialog" aria-modal="true" aria-labelledby="mobileFinanceTitle" tabindex="-1"><div class="mobile-finance-sheet-head"><div><span class="mobile-finance-kicker">MONEY MANAGEMENT</span><h2 id="mobileFinanceTitle">Finance</h2><p>Choose a finance section</p></div><button type="button" class="mobile-finance-close" aria-label="Close Finance menu" data-finance-close>×</button></div><div class="mobile-finance-grid"></div></section>';
  document.body.appendChild(financeMenu);
  const financeGrid=financeMenu.querySelector('.mobile-finance-grid');
  const financePages=[
    ['finance:cash','Cashbook'],
    ['finance:exp','Expenses'],
    ['finance:rec','Reconciliation'],
    ['finance:xfer','Account transfers']
  ];
  financePages.forEach(([key,label])=>{
    const source=sourceFor(key);
    if(!source) return;
    const button=document.createElement('button');
    button.type='button';
    button.className='mobile-finance-option';
    const icon=source.querySelector('.subnav-ico svg') || source.querySelector('svg');
    button.innerHTML='<span class="mobile-finance-option-icon"></span><span class="mobile-finance-option-copy"><b></b><small>Open section</small></span><span class="mobile-finance-option-arrow" aria-hidden="true">→</span>';
    if(icon) button.querySelector('.mobile-finance-option-icon').innerHTML=icon.outerHTML;
    button.querySelector('b').textContent=label;
    button.addEventListener('click',()=>{
      closeMobileFinanceMenu();
      requestNavigate(key);
    });
    financeGrid.appendChild(button);
  });

  function closeMobileFinanceMenu(){
    financeMenu.classList.remove('show');
    const trigger=nav && nav.querySelector('[data-mobile-key="finance"]');
    if(trigger) trigger.setAttribute('aria-expanded','false');
  }

  function openMobileFinanceMenu(){
    if(!window.matchMedia('(max-width: 900px)').matches){
      requestNavigate('finance:cash');
      return;
    }
    const isOpen=financeMenu.classList.contains('show');
    if(isOpen){ closeMobileFinanceMenu(); return; }
    financeMenu.classList.add('show');
    const trigger=nav && nav.querySelector('[data-mobile-key="finance"]');
    if(trigger) trigger.setAttribute('aria-expanded','true');
    window.requestAnimationFrame(()=>financeMenu.querySelector('.mobile-finance-sheet').focus());
  }

  financeMenu.addEventListener('click',e=>{
    if(e.target.closest('[data-finance-close]')) closeMobileFinanceMenu();
  });
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape' && financeMenu.classList.contains('show')){
      closeMobileFinanceMenu();
      const trigger=nav && nav.querySelector('[data-mobile-key="finance"]');
      if(trigger) trigger.focus();
    }
  });

  // "Discard changes?" prompt.
  let discardCallback=null;
  const confirmBox=document.createElement('div');
  confirmBox.id='m-discard'; confirmBox.className='m-confirm';
  confirmBox.innerHTML='<div class="m-confirm-card" role="alertdialog" aria-modal="true" aria-labelledby="m-discard-title"><h3 id="m-discard-title">Discard changes?</h3><p>This form has unsaved changes.</p><div class="m-confirm-actions"><button type="button" class="btn secondary" data-keep>Keep editing</button><button type="button" class="btn primary" data-discard>Discard</button></div></div>';
  document.body.appendChild(confirmBox);
  function hideConfirm(){ confirmBox.classList.remove('show'); discardCallback=null; }
  confirmBox.addEventListener('click',e=>{
    if(e.target.closest('[data-discard]')){
      const cb=discardCallback; hideConfirm(); if(cb) cb();
    } else if(e.target.closest('[data-keep]') || e.target===confirmBox){
      hideConfirm();
    }
  });
  function askDiscard(onDiscard){
    discardCallback=onDiscard;
    confirmBox.classList.add('show');
  }

  // Every tab goes through here. A dirty form asks before it is discarded.
  function requestNavigate(key){
    if(!isFormOpen()){ activate(key); return; }
    if(!isFormDirty()){ closeModal(); activate(key); return; }
    askDiscard(()=>{ closeModal(); activate(key); });
  }

  const nav=document.createElement('nav');
  nav.className='mobile-bottom-nav';
  nav.id='shop360-mobile-bottom-nav';
  nav.setAttribute('aria-label','Main navigation');

  items.forEach(([key,label])=>{
    const source=sourceFor(key); if(!source) return;
    const button=document.createElement('button');
    button.type='button'; button.className='mobile-nav-item';
    button.dataset.mobileKey=key; button.setAttribute('aria-label',label); button.title=label;
    const iconSource=source.querySelector('.ico');
    const icon=source.querySelector('.ico svg') || source.querySelector('svg');
    const iconWrap=document.createElement('span'); iconWrap.className='mobile-nav-icon';
    if(iconSource){const s=getComputedStyle(iconSource);iconWrap.style.color=s.color;iconWrap.style.backgroundColor=s.backgroundColor;}
    if(icon) iconWrap.innerHTML=icon.outerHTML;
    else iconWrap.innerHTML='<span class="mobile-nav-dot"></span>';
    const text=document.createElement('span'); text.className='mobile-nav-label'; text.textContent=label;
    button.append(iconWrap,text);
    button.addEventListener('click',()=>{
      if(key==='inventory'){ openMobileInventoryMenu(); return; }
      if(key==='finance'){ openMobileFinanceMenu(); return; }
      requestNavigate(key);
    });
    nav.appendChild(button);
  });
  document.body.appendChild(nav);

  function syncActive(){
    const active=sidebar.querySelector('.nav button.active[data-page]');
    const financeActive=sidebar.querySelector('.nav-subnav button.active, .nav-subnav button.on, .nav-subnav button[aria-current="page"]');
    let key=active ? active.dataset.page : 'dashboard';
    if(key==='finance'){
      const selected=financeActive || sidebar.querySelector('.nav-subnav button[style*="font-weight"]');
      if(selected && selected.dataset.finTab) key='finance:'+selected.dataset.finTab;
      else key='finance:cash';
    }
    nav.querySelectorAll('.mobile-nav-item').forEach(b=>b.classList.toggle('active',b.dataset.mobileKey===(key.startsWith('finance:')?'finance':key)));
  }
  new MutationObserver(syncActive).observe(sidebar,{subtree:true,attributes:true,attributeFilter:['class','aria-current','style']});
  syncActive();

  // Closing a dirty form with Cancel, the X or the backdrop asks first.
  // Capture phase, so the inline onclick handlers wait for the user's decision.
  document.addEventListener('click',e=>{
    if(!isFormOpen() || !isFormDirty()) return;
    const t=e.target;
    if(!(t instanceof Element)) return;
    const backdropEl=document.getElementById('modalBackdrop');
    const btn=t.closest('button');
    const isX=!!t.closest('#modalBackdrop .modal-head .close');
    const isCancel=!!(btn && btn.closest('#modalBackdrop #modalBody .form-actions') && /^\s*cancel\s*$/i.test(btn.textContent));
    const isBackdrop=t===backdropEl;
    if(!(isX||isCancel||isBackdrop)) return;
    e.stopImmediatePropagation(); e.preventDefault();
    askDiscard(()=>closeModal());
  },true);

  // Top bar hides while a form is open (CSS). Nothing else to sync.
  const backdrop=document.getElementById('modalBackdrop');
  function syncForm(){ document.body.classList.toggle('m-form-open',isFormOpen()); }
  if(backdrop) new MutationObserver(syncForm).observe(backdrop,{attributes:true,attributeFilter:['class']});
  syncForm();

  document.addEventListener('keydown',e=>{
    if(e.key==='Escape' && confirmBox.classList.contains('show')) hideConfirm();
  });
})();
