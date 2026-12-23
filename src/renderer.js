const $ = id => document.getElementById(id);
let busy = false;
function esc(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function filters(){return {search:$('search').value.trim(),state:$('state').value,type:$('type').value.trim()};}
function setStatus(msg){$('status').textContent=msg;}
async function refresh(){
  const [stats,states,rows]=await Promise.all([window.pioneer.stats(),window.pioneer.states(),window.pioneer.list(filters())]);
  $('total').textContent=stats.total.toLocaleString();$('states').textContent=stats.states;
  if(stats.lastImport){$('lastImport').textContent=new Date(stats.lastImport.started_at+'Z').toLocaleDateString();$('importStatus').textContent=stats.lastImport.status+' · '+stats.lastImport.imported+' records';}
  const selected=$('state').value;
  $('state').innerHTML='<option value="">All states</option>'+states.map(s=>`<option value="${esc(s)}">${esc(s)}</option>`).join('');
  $('state').value=selected;
  $('rows').innerHTML=rows.length?rows.map(r=>`<tr><td>${esc(r.facility_name)}</td><td>${esc([r.city,r.state,r.zip_code].filter(Boolean).join(', '))}</td><td>${esc(r.phone)}</td><td>${esc(r.hospital_type)}</td><td>${esc(r.facility_id)}</td></tr>`).join(''):'<tr><td colspan="5" class="empty">No matching records.</td></tr>';
  $('shown').textContent=rows.length.toLocaleString()+' records';
}
$('filterBtn').addEventListener('click',refresh);
$('search').addEventListener('keydown',e=>{if(e.key==='Enter')refresh();});
$('importBtn').addEventListener('click',async()=>{
  if(busy)return;busy=true;$('importBtn').disabled=true;setStatus('Connecting to CMS and importing the latest hospital dataset…');
  try{const r=await window.pioneer.importCms();setStatus(`Import complete: ${r.imported.toLocaleString()} hospital records saved. ${r.received} rows received.`);await refresh();}
  catch(e){setStatus('Import failed: '+e.message+' — your existing local data has been preserved.');}
  finally{busy=false;$('importBtn').disabled=false;}
});
$('exportBtn').addEventListener('click',async()=>{
  try{const r=await window.pioneer.exportCsv(filters());if(!r.cancelled)setStatus(`Exported ${r.count} records to ${r.filePath}`);}
  catch(e){setStatus('Export failed: '+e.message);}
});
refresh().catch(e=>setStatus('Database error: '+e.message));