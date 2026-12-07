window.XuhangBulk=function({post,refreshInventory,refreshSuppliers}={}){
 for(const [kind,id]of [['orders','orders'],['vouchers','inventory-rows'],['suppliers','suppliers']]){
 const tbody=document.getElementById(id);if(!tbody)continue;const table=tbody.closest('table'),panel=table.closest('section');
 const bar=document.createElement('div');bar.className='bulk-toolbar';const select=document.createElement('button'),count=document.createElement('span'),exportButton=document.createElement('button');for(const button of [select,exportButton]){button.type='button';button.className='secondary';}select.textContent='全选本页';exportButton.textContent='导出 CSV';bar.append(select,count,exportButton);panel.insertBefore(bar,table.parentElement);
 const filter=document.createElement('select');filter.setAttribute('aria-label','按操作筛选选择');filter.className='bulk-action-filter';const apply=document.createElement('button');apply.type='button';apply.className='secondary';apply.textContent='按条件勾选';const clear=document.createElement('button');clear.type='button';clear.className='secondary';clear.textContent='清空选择';bar.insertBefore(filter,exportButton);bar.insertBefore(apply,exportButton);bar.insertBefore(clear,exportButton);
 function matches(row){
 if(!filter.value)return true;
 if(kind==='vouchers'){
 const [key,...parts]=filter.value.split('|'),value=parts.join('|');
 if(key==='code')return row.dataset.voucherHasCode===value;
 if(key==='method')return row.dataset.voucherMethod===value;
 if(key==='plan')return row.dataset.voucherPlan===value;
 if(key==='type')return row.dataset.voucherMethod+':'+row.dataset.voucherPlan===value;
 if(key==='state')return row.dataset.voucherState===value;
 if(key==='day')return row.dataset.voucherDay===value;
 if(key==='void')return row.dataset.canVoid==='true';
 }
 return [...row.querySelectorAll('[data-bulk-action]')].some(button=>button.dataset.bulkAction===filter.value&&!button.disabled);
 }
 function options(){
 const current=filter.value;filter.replaceChildren();const values=[];
 const add=(parent,value,text)=>{const option=document.createElement('option');option.value=value;option.textContent=text;parent.append(option);values.push(value);};
 add(filter,'','全部记录');
 if(kind==='vouchers'){
 const group=(title,items)=>{const node=document.createElement('optgroup');node.label=title;for(const [value,text]of items)add(node,value,text);filter.append(node);};
 group('完整卡密 / 历史摘要',[['code|true','完整卡密'],['code|false','历史摘要']]);
 group('渠道 / 套餐',[['method|session','Session 充值'],['method|account','上号充值'],['plan|ChatGPT Plus','ChatGPT Plus'],['plan|ChatGPT Pro','ChatGPT Pro'],...['session','account'].flatMap(method=>['ChatGPT Plus','ChatGPT Pro'].map(plan=>['type|'+method+':'+plan,(method==='session'?'Session 充值':'上号充值')+' / '+plan]))]);
 group('签发时间（北京时间）',[...new Set([...tbody.rows].map(row=>row.dataset.voucherDay).filter(Boolean))].sort().reverse().map(day=>['day|'+day,day]));
 group('兑换状态 / 订单',[['state|unused','未兑换'],['state|used','已兑换（已绑定订单）'],['state|voided','已作废']]);
 group('操作',[['void|true','可作废卡密']]);
 }else{for(const action of new Set([...tbody.querySelectorAll('[data-bulk-action]')].filter(button=>!button.disabled).map(button=>button.dataset.bulkAction)))add(filter,action,action);}
 filter.value=values.includes(current)?current:'';
 }
 function choose(){for(const row of tbody.rows){const input=row.querySelector('[data-row-select]');if(input)input.checked=matches(row);}update();}
 filter.addEventListener('change',choose);apply.addEventListener('click',choose);clear.addEventListener('click',()=>{for(const input of tbody.querySelectorAll('[data-row-select]'))input.checked=false;update();});
 const supplierButtons=[];let supplierBusy=false;
 if(kind==='suppliers'){
 for(const [action,title]of [['disable','批量禁用'],['permissions','批量订单授权'],['rate','批量结算配置']]){
 const button=document.createElement('button');button.type='button';button.className='secondary';button.textContent=title;button.disabled=true;supplierButtons.push(button);bar.append(button);
 button.addEventListener('click',()=>{
 const chosen=[...tbody.rows].filter(row=>row.querySelector('[data-row-select]')?.checked).map(row=>({id:row.dataset.supplierId,name:row.cells[1].textContent,disabled:row.dataset.supplierDisabled==='true'}));if(!chosen.length||supplierBusy)return;
 const dialog=document.createElement('dialog'),heading=document.createElement('h2'),note=document.createElement('p'),form=document.createElement('form'),submit=document.createElement('button'),close=document.createElement('button'),report=document.createElement('div');heading.textContent=title;note.textContent='已选 '+chosen.length+' 个供应商：'+chosen.map(s=>s.name).join('、');submit.type='submit';submit.className='primary';submit.textContent='确认应用';close.type='button';close.className='secondary';close.textContent='关闭';const permissions=[],rates=[];
 if(action==='disable'){const text=document.createElement('p');text.textContent='禁用后供应商无法登录，现有登录会话将失效；已禁用账户会跳过。';form.append(text);}
 if(action==='permissions'){const text=document.createElement('p');text.textContent='保存将替换所有选中供应商的订单类型授权。全部不勾选将取消全部新订单权限。';form.append(text);for(const method of ['session','account'])for(const plan of ['ChatGPT Plus','ChatGPT Pro']){const label=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.value=method+':'+plan;label.append(input,document.createTextNode(' '+(method==='session'?'Session 充值':'上号充值')+' / '+plan));form.append(label);permissions.push(input);}}
 if(action==='rate'){
 const text=document.createElement('p');text.textContent='只更新勾选的订单类型，其余单价保持不变；新单价只影响之后完成的订单，不修改历史结算。';form.append(text);
 for(const method of ['session','account'])for(const plan of ['ChatGPT Plus','ChatGPT Pro']){const group=document.createElement('fieldset'),legend=document.createElement('legend'),enabled=document.createElement('input'),label=document.createElement('label'),amount=document.createElement('input'),currency=document.createElement('select');enabled.type='checkbox';legend.textContent=(method==='session'?'Session 充值':'上号充值')+' / '+plan;label.append(enabled,document.createTextNode(' 更新此类结算价'));amount.type='number';amount.min='0';amount.max='1000000';amount.step='0.01';amount.placeholder='单笔结算价';amount.disabled=true;currency.disabled=true;for(const code of ['CNY','USD']){const option=document.createElement('option');option.value=code;option.textContent=code;currency.append(option);}enabled.addEventListener('change',()=>{amount.disabled=currency.disabled=!enabled.checked;amount.required=enabled.checked;});group.append(legend,label,currency,amount);form.append(group);rates.push({enabled,amount,currency,type:method+':'+plan});}}
 form.append(submit,close);dialog.append(heading,note,form,report);document.body.append(dialog);dialog.showModal();close.addEventListener('click',()=>{dialog.close();dialog.remove();});dialog.addEventListener('cancel',event=>{if(supplierBusy)event.preventDefault();else dialog.remove();});
 form.addEventListener('submit',async event=>{event.preventDefault();if(supplierBusy)return;if(action==='rate'&&!rates.some(r=>r.enabled.checked)){report.textContent='请至少勾选一种订单类型。';return;}if(!window.confirm('确认将“'+title+'”应用到 '+chosen.length+' 个供应商？'))return;
 supplierBusy=true;for(const element of form.querySelectorAll('input,select,button'))element.disabled=true;update();report.replaceChildren();let success=0,failed=0,skipped=0;
 try{for(const supplier of chosen){const line=document.createElement('p');if(action==='disable'&&supplier.disabled){skipped++;line.textContent=supplier.name+'：已禁用，跳过';report.append(line);continue;}try{
 if(action==='disable')await post('suppliers',{action:'disable',id:supplier.id});
 if(action==='permissions')await post('suppliers',{action:'permissions',id:supplier.id,orderTypes:permissions.filter(input=>input.checked).map(input=>input.value)});
 if(action==='rate'){let saved=0;try{for(const rate of rates.filter(r=>r.enabled.checked)){await post('settlements',{action:'rate',supplierId:supplier.id,orderType:rate.type,amount:rate.amount.value,currency:rate.currency.value});saved++;}}catch(error){throw Error('已保存 '+saved+' 类，其余未完成：'+error.message);}}
 success++;line.textContent=supplier.name+'：成功';}catch(error){failed++;line.textContent=supplier.name+'：失败，'+error.message;}report.append(line);}
 note.textContent='成功 '+success+' 个，跳过 '+skipped+' 个，失败 '+failed+' 个。';await refreshSuppliers();}
 finally{supplierBusy=false;close.disabled=false;update();}
 });
 });
 }
 }
 let voidButton,voidBusy=false;
 if(kind==='vouchers'){
 voidButton=document.createElement('button');voidButton.type='button';voidButton.className='secondary bulk-void';voidButton.textContent='批量作废卡密';voidButton.disabled=true;bar.append(voidButton);
 const feedback=document.createElement('p');feedback.setAttribute('role','status');bar.after(feedback);
 voidButton.addEventListener('click',async()=>{
 if(voidBusy)return;const selected=[...tbody.rows].filter(row=>row.querySelector('[data-row-select]')?.checked),eligible=selected.filter(row=>row.dataset.canVoid==='true');
 if(!eligible.length){feedback.textContent='选中的卡密均已兑换或已作废，没有可作废卡密。';return;}
 if(!window.confirm('确认作废选中的 '+eligible.length+' 张未兑换卡密？作废后不可恢复。'))return;
 const references=eligible.map(row=>row.dataset.voucherReference);voidBusy=true;voidButton.disabled=true;let success=0,failed=0;feedback.textContent='正在批量作废…';
 try{for(const reference of references){try{await post('inventory',{action:'void',reference});success++;}catch(error){failed++;if(error.message)feedback.textContent='部分记录未能作废：'+error.message;}}
 await refreshInventory();feedback.textContent='批量作废完成：成功 '+success+' 张，跳过 '+(selected.length-eligible.length)+' 张，失败 '+failed+' 张。';}
 finally{voidBusy=false;update();}
 });
 }
 const heading=document.createElement('th'),all=document.createElement('input');all.type='checkbox';all.setAttribute('aria-label','全选本页');heading.append(all);table.tHead.rows[0].insertBefore(heading,table.tHead.rows[0].firstChild);
 function update(){const checks=[...tbody.querySelectorAll('[data-row-select]')],chosen=checks.filter(c=>c.checked);count.textContent='已选 '+chosen.length+' / '+checks.length;all.checked=checks.length>0&&chosen.length===checks.length;all.indeterminate=chosen.length>0&&chosen.length<checks.length;select.textContent=all.checked?'取消全选':'全选本页';exportButton.textContent=chosen.length?'导出选中记录':'导出当前页';exportButton.disabled=!checks.length;if(voidButton)voidButton.disabled=voidBusy||!chosen.length;for(const button of supplierButtons)button.disabled=supplierBusy||!chosen.length;}
 function decorate(){for(const row of tbody.rows){if(row.querySelector('[data-row-select]'))continue;const cell=document.createElement('td'),input=document.createElement('input');input.type='checkbox';input.dataset.rowSelect='';input.setAttribute('aria-label','选择此行');input.addEventListener('change',update);cell.append(input);row.insertBefore(cell,row.firstChild);}options();update();}
 all.addEventListener('change',()=>{for(const input of tbody.querySelectorAll('[data-row-select]'))input.checked=all.checked;update();});select.addEventListener('click',()=>{const checks=[...tbody.querySelectorAll('[data-row-select]')],checked=!checks.every(c=>c.checked);checks.forEach(c=>c.checked=checked);update();});new MutationObserver(decorate).observe(tbody,{childList:true});decorate();
 const quote=value=>{let text=String(value??'').replace(/\r?\n/g,' ');if(/^[\s]*[=+@-]/.test(text))text="'"+text;return '"'+text.replaceAll('"','""')+'"';};
 exportButton.addEventListener('click',()=>{const rows=[...tbody.rows],chosen=rows.filter(row=>row.querySelector('[data-row-select]')?.checked),output=chosen.length?chosen:rows;
 const headers=[...table.tHead.rows[0].cells].slice(1,-1).map(cell=>cell.textContent.trim());
 const lines=[headers,...output.map(row=>[...row.cells].slice(1,-1).map(cell=>cell.innerText.trim()))];
 const blob=new Blob(['\uFEFF'+lines.map(row=>row.map(quote).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=kind+'-'+new Date().toISOString().slice(0,10)+'.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 });
 }
};
