'use strict';
const el=id=>document.getElementById(id);
const nf=new Intl.NumberFormat('vi-VN',{maximumFractionDigits:0});
const vnd=v=>nf.format(v)+' ₫';
const state={orders:[],shops:[],stats:[],range:null,ready:false,loading:false,connecting:false,page:1,tab:'day',syncedAt:'',warnings:[],configWarnings:[]};
const vnDate=()=>new Date(Date.now()+7*3600000).toISOString().slice(0,10);
function plusDay(day,n){const d=new Date(day+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)}
function td(text,cls){const n=document.createElement('td');n.textContent=text;if(cls)n.className=cls;return n}
function emptyRows(id,count,text){const tr=document.createElement('tr'),cell=td(text,'empty');cell.colSpan=count;tr.append(cell);el(id).replaceChildren(tr)}
function notice(message,type=''){el('notice').textContent=message;el('notice').className='notice '+type}
/* Pancake POS Open API -- no library, no backend needed if CORS is supported.
   Official documentation: https://pos.pages.fm/developers/api */
const BASE='https://pos.pages.fm/api/v1';
const MAX_PAGES=100, PAGE_SIZE=100;
const connections=new Map(); // each POS keeps its own API key for this browser session
const STATUS={0:'Mới',17:'Chờ xác nhận',11:'Chờ hàng',12:'Chờ in',13:'Đã in',20:'Đã đặt hàng',1:'Đã xác nhận',8:'Đang đóng hàng',9:'Chờ chuyển hàng',2:'Đã gửi hàng',3:'Đã nhận',16:'Đã thu tiền',4:'Đang hoàn',15:'Hoàn một phần',5:'Đã hoàn',6:'Đã hủy',7:'Đã xóa'};
const isObj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const id=x=>/^\d{1,20}$/.test(String(x??'').trim())?String(x).trim():'';
function list(r,k='data'){if(!Array.isArray(r[k]))throw Error('API không trả về danh sách '+k+'.');return r[k].filter(isObj)}
function validKey(x){const key=String(x??'').trim();if(!key||key.length>512)throw Error('Vui lòng nhập API Key hợp lệ.');return key}
function proxyURL(value){let raw=String(value??'').trim();if(!raw)return '';let u;try{u=new URL(raw)}catch{throw Error('URL proxy không hợp lệ.')}if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash)throw Error('Proxy phải là URL HTTPS không kèm thông tin đăng nhập.');return u.href}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function posGet(key,proxy,path,params={}){
  const u=new URL(BASE+path);
  u.searchParams.set('api_key',key);
  for(const [k,v] of Object.entries(params))u.searchParams.set(k,String(v));
  const url=proxy||u.href;
  for(let i=0;i<2;i++){
    let r;
    const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),25000);
    try{
      const options={method:proxy?'POST':'GET',mode:'cors',credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',signal:ctrl.signal};
      if(proxy){options.headers={'Content-Type':'application/json'};options.body=JSON.stringify({key,path,params})}
      r=await fetch(url,options);
      if([429,500,502,503,504].includes(r.status)&&i===0){await sleep(1800);continue}
      if(!r.ok){
        const msg={401:'API Key không hợp lệ.',403:'API Key thiếu quyền hoặc bị từ chối.',404:'Không tìm thấy cửa hàng hoặc endpoint.',429:'Vượt giới hạn gọi API.'};
        throw Error('HTTP '+r.status+': '+(msg[r.status]||'Máy chủ không xử lý được yêu cầu.'));
      }
      const data=await r.json();
      if(!isObj(data))throw Error('API trả dữ liệu không hợp lệ.');
      if(data.success===false){const c=String(data.error_code??'');throw Error('Pancake từ chối yêu cầu'+(/^\d{1,8}$/.test(c)?' (mã '+c+')':'')+'. Kiểm tra key và quyền đọc.')}
      return data;
    }catch(e){
      if(e.name==='AbortError')throw Error('API phản hồi quá chậm. Thử lại sau.');
      if(e instanceof TypeError)throw Error(proxy?'Không kết nối được proxy. Kiểm tra URL và cấu hình CORS.':'Trình duyệt không gọi được Pancake (mạng hoặc CORS). Thử proxy API riêng ở Thiết lập nâng cao.');
      if(e instanceof SyntaxError)throw Error('Máy chủ không trả JSON hợp lệ.');
      throw e;
    }finally{clearTimeout(timer)}
  }
}
function publicShop(s){const {key,proxy,...result}=s;return result}
async function connectPOS(body){
  const key=validKey(body.key),proxy=proxyURL(body.proxy),manual=String(body.shop_id??'').trim();
  if(manual&&!id(manual))throw Error('ID POS phải là số.');
  const oldWarnings=[],warnings=[],result=[];
  let shops=[];
  try{const r=await posGet(key,proxy,'/shops');shops=list(r,Array.isArray(r.shops)?'shops':'data')}
  catch(e){if(!manual)throw Error(e.message+' Có thể thử nhập ID POS.');oldWarnings.push('Không đọc được danh sách POS; thử ID nhập tay.')}
  if(manual){const matched=shops.filter(s=>id(s.id??s.shop_id)===manual);shops=matched.length?matched:[{id:manual,name:'POS '+manual}]}
  if(!shops.length)throw Error('Không có POS được cấp quyền.');
  if(shops.length>30)warnings.push('Bản thử nghiệm giới hạn 30 POS mỗi lần kết nối.');
  const queue=shops.slice(0,30);
  await Promise.all(Array.from({length:Math.min(3,queue.length)},async()=>{
    while(queue.length){
      const s=queue.shift(),i=id(s.id??s.shop_id);if(!i)continue;
      try{await posGet(key,proxy,'/shops/'+i+'/orders',{page_size:1,page_number:1})}catch(e){warnings.push('POS '+i+': '+e.message);continue}
      let sources=[],warning='';
      try{const r=await posGet(key,proxy,'/shops/'+i+'/order_source');sources=list(r).map(x=>({id:String(x.id??''),parent:String(x.parent_id??''),name:String(x.name??''),alias:String(x.alias_name??x.name??'')}))}
      catch(e){warning='Không đọc được nguồn đơn: '+e.message}
      const c=s.currency??s.currency_code??s.settings?.currency??'VND';
      const shop={id:i,name:String(s.name??s.shop_name??s.display_name??'POS '+i),currency:String(isObj(c)?c.code??'VND':c).toUpperCase(),sources,warning,key,proxy};
      connections.set(i,shop);result.push(publicShop(shop))
    }
  }));
  if(!result.length)throw Error(warnings.join('; ')||'Không tìm thấy POS có quyền đọc đơn hàng.');
  return {shops:result,warnings:[...oldWarnings,...warnings]};
}
function tokens(v){
  if(Array.isArray(v))return v.flatMap(tokens);
  if(isObj(v))return ['id','name','parent_id','account_id'].flatMap(k=>tokens(v[k]));
  if(v===null||v===undefined)return [];
  const s=String(v).trim();if(!s)return [];
  if(s[0]==='['||s[0]==='{'){try{return tokens(JSON.parse(s))}catch{}}
  return s.split(/[,;:\|\s]+/).filter(Boolean)
}
function normalizeOrder(o,s){
  const t=tokens(o.order_sources).concat(tokens(o.order_source)),sources=s.sources;
  const explicit=['-3','shopee'].includes(String(o.marketplace_id??'').toLowerCase())||t.includes('-3')||String(o.source??'').toLowerCase()==='shopee';
  let matches=sources.filter(x=>x.parent==='-3'&&(t.includes(x.id)||t.includes(x.name)));
  if(explicit&&!matches.length){const candidates=['page_id','account','account_id','account_name','shop_account_id','marketplace_shop_id','ecommerce_shop_id','partner_shop_id'].map(k=>String(o[k]??''));matches=sources.filter(x=>x.parent==='-3'&&(candidates.includes(x.id)||candidates.includes(x.name)))}
  let channel='Chưa rõ',source='Chưa xác định nguồn',source_id='unknown';
  if(matches.length===1){const x=matches[0];channel='Shopee';source='Shopee · '+(x.alias||x.name);source_id=x.id}
  else if(explicit){channel='Shopee';source='Shopee · Chưa xác định shop';source_id='unknown_shopee'}
  else{const others=sources.filter(x=>t.includes(x.id)||t.includes(x.name));if(others.length){const x=others[others.length-1];channel='Khác';source=x.alias||x.name;source_id=x.id}}
  let ts=NaN;
  if(typeof o.inserted_at==='number')ts=o.inserted_at>1e12?o.inserted_at:o.inserted_at*1000;
  else if(typeof o.inserted_at==='string'){const v=o.inserted_at;ts=Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(v)?v:v+'Z')}
  const d=new Date(ts+7*3600000),created=Number.isFinite(d.getTime())?d.toISOString().replace('Z','+07:00'):'';
  const n=v=>v!==null&&v!==undefined&&v!==''&&typeof v!=='boolean'&&Number.isFinite(Number(v))?Number(v):null;
  let amount=n(o.total_price),basis='total_price';
  if(amount===null){amount=n(o.buyer_paid_amount);basis=amount===null?'missing':'buyer_paid_amount'}
  let currency=String(isObj(o.currency)?o.currency.code:o.currency??s.currency??'VND').toUpperCase();
  if(currency==='VND100'){if(amount!==null)amount/=100;currency='VND'}
  const status=o.status===null||o.status===undefined?-999:Number(o.status);
  const rawItems=Array.isArray(o.items)?o.items:null;
  const items=rawItems?rawItems.filter(isObj).map((item,index)=>{
    const v=isObj(item.variation_info)?item.variation_info:{};
    const variation=String(item.variation_id??v.id??v.display_id??item.sku??v.sku??'').trim();
    const product=String(item.product_id??v.product_id??'');
    const name=String(v.name??item.product_name??item.name??v.detail??variation??product??'').trim()||'Chưa rõ tên sản phẩm';
    const quantity=n(item.quantity);
    return {sku:variation,product,name,qty:quantity!==null&&quantity>=0?quantity:null,bonus:item.is_bonus_product===true,index};
  }):null;
  const tags=Array.isArray(o.tags)?[...new Set(o.tags.map(t=>isObj(t)?String(t.name??t.id??''):String(t??'')).filter(Boolean))]:null;
  return {id:String(o.marketplace_order_id??o.order_sn??o.order_id??o.id??o.system_id??''),pos_id:String(o.id??''),pos_shop:s.id,pos_name:s.name,channel,source,source_id,created,day:created.slice(0,10),status,status_name:STATUS[status]??String(o.status_name??'Chưa rõ'),canceled:[6,7].includes(status),returned:[4,5,15].includes(status),amount,basis,currency,items,tags};
}
function parseDate(s){if(typeof s!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(s))return NaN;const t=Date.parse(s+'T00:00:00Z');return Number.isFinite(t)&&new Date(t).toISOString().slice(0,10)===s?t:NaN}
async function dataPOS({start,end}){
  const a=parseDate(start),b=parseDate(end);
  if(!Number.isFinite(a)||!Number.isFinite(b)||b<a||b-a>99*86400000)throw Error('Khoảng ngày không hợp lệ (tối đa 100 ngày).');
  const shops=[...connections.values()];if(!shops.length)throw Error('Chưa kết nối cửa hàng nào.');
  const queue=[...shops],orders=[],warnings=[],stats=[];let finished=0;
  await Promise.all(Array.from({length:Math.min(3,queue.length)},async()=>{
    while(queue.length){
      const shop=queue.shift(),seen=new Set();let complete=false,pages=0,count=0,missing=0,previousOldest='';
      if(shop.warning)warnings.push(shop.name+': '+shop.warning);
      for(let page=1;page<=MAX_PAGES;page++){
        let r,rows;
        try{r=await posGet(shop.key,shop.proxy,'/shops/'+shop.id+'/orders',{page_number:page,page_size:PAGE_SIZE,option_sort:'inserted_at_desc'});rows=list(r)}
        catch(e){warnings.push(shop.name+': trang '+page+' — '+e.message);break}
        pages=page;const days=[];
        for(const raw of rows){const o=normalizeOrder(raw,shop);if(!o.day){missing++;continue}days.push(o.day);if(o.day<start||o.day>end)continue;const oid=o.pos_id||o.id;if(oid&&seen.has(oid))continue;if(oid)seen.add(oid);orders.push(o);count++}
        const total=Number(r.total_pages??0),actualPageSize=Number(r.page_size??PAGE_SIZE);
        if(!rows.length||(total>0&&page>=total)||(!total&&rows.length<actualPageSize)){complete=true;break}
        if(days.length===rows.length&&days.every(d=>d<start)&&days.every((d,i)=>!i||days[i-1]>=d)&&(!previousOldest||previousOldest>=days[0])){complete=true;break}
        if(days.length)previousOldest=days.reduce((min,d)=>d<min?d:min,days[0]);
      }
      if(!complete)warnings.push(shop.name+': dữ liệu có thể chưa đủ (đã đọc '+pages+' trang, tối đa '+MAX_PAGES+').');
      if(missing)warnings.push(shop.name+': bỏ '+missing+' đơn không có ngày tạo hợp lệ.');
      stats.push({id:shop.id,name:shop.name,count,complete,pages});
      finished++;notice('Đang đồng bộ '+finished+'/'+shops.length+' POS…');
    }
  }));
  orders.sort((x,y)=>y.created.localeCompare(x.created));
  return {orders,warnings,stats,shops:shops.map(publicShop),synced_at:new Date(Date.now()+7*3600000).toISOString().replace('Z','+07:00')}
}
async function api(path,body){
  if(path==='connect')return connectPOS(body);
  if(path==='data')return dataPOS(body);
  if(path==='shops')return {shops:[...connections.values()].map(publicShop)};
  if(path==='disconnect'){connections.delete(String(body.shop_id));return {ok:true}}
  throw Error('Thao tác không được hỗ trợ.');
}


/* Report UI: report date, date range, monthly view, products & tags. */
const TAB_CONFIG={
  day:['BÁO CÁO MỘT NGÀY','Số liệu ngày đã chọn'],
  range:['BÁO CÁO KHOẢNG NGÀY','Số liệu trong khoảng đã chọn'],
  month:['BÁO CÁO THEO THÁNG','Doanh số tháng đã chọn'],
  products:['BÁO CÁO SẢN PHẨM','Sản phẩm và thẻ đơn hàng']
};
const eligible=o=>!o.canceled&&!o.returned;
const validMoney=o=>eligible(o)&&o.amount!==null&&o.currency==='VND';
const sumMoney=rows=>rows.filter(validMoney).reduce((a,o)=>a+o.amount,0);
const validItems=o=>Array.isArray(o.items)&&o.items.length>0;
const soldItems=o=>(o.items||[]).filter(i=>!i.bonus);
const cleanName=s=>String(s??'').replace(/^Shopee\s*·\s*/i,'').trim();
const groupKey=(pos,source)=>JSON.stringify([String(pos),String(source)]);
function rangeForTab(){
  const today=vnDate();
  if(state.tab==='day'){const v=el('reportDate').value;return {start:v,end:v}}
  if(state.tab==='month'){
    const m=el('reportMonth').value;
    if(!/^\d{4}-\d{2}$/.test(m))return {start:'',end:''};
    const d=new Date(m+'-01T00:00:00Z');
    if(!Number.isFinite(d.getTime()))return {start:'',end:''};
    d.setUTCMonth(d.getUTCMonth()+1);d.setUTCDate(0);
    const last=d.toISOString().slice(0,10);
    return {start:m+'-01',end:m===today.slice(0,7)?today:last};
  }
  return {start:el('start').value,end:el('end').value}
}
function dateCaption(r=state.range||rangeForTab()){return r.start===r.end?'Ngày '+r.start:r.start+' – '+r.end}
function channelRows(){const channel=el('channel').value;return state.orders.filter(o=>channel==='ALL'||o.channel===channel)}
function selectedRows(){
  const selection=el('shopSelect').value;
  return channelRows().filter(o=>selection==='ALL'||groupKey(o.pos_shop,o.source_id)===selection);
}
function channelAllows(ch){return el('channel').value==='ALL'||el('channel').value===ch}
function getGroups(){
  const groups=new Map(),shopMap=new Map(state.shops.map(s=>[s.id,s]));
  const add=(pos,sourceId,name,channel)=>{
    const key=groupKey(pos,sourceId);
    if(!groups.has(key))groups.set(key,{key,pos,sourceId,name,channel,posName:shopMap.get(pos)?.name||'POS '+pos,rows:[]});
    return groups.get(key);
  };
  for(const shop of state.shops){
    const shopee=shop.sources.filter(x=>x.parent==='-3'&&x.id);
    if(channelAllows('Shopee'))for(const src of shopee)add(shop.id,src.id,cleanName(src.alias||src.name)||'Shopee '+src.id,'Shopee')
  }
  for(const o of channelRows())add(o.pos_shop,o.source_id,o.source_id==='unknown'?o.pos_name+' · Chưa rõ nguồn':cleanName(o.source)||o.pos_name,o.channel).rows.push(o);
  for(const shop of state.shops){
    if(channelAllows('Chưa rõ')&&!Array.from(groups.values()).some(g=>g.pos===shop.id))add(shop.id,'unknown',shop.name+' · Chưa rõ nguồn','Chưa rõ');
  }
  return [...groups.values()];
}
function refreshSelector(groups=getGroups()){
  const old=el('shopSelect').value,select=el('shopSelect');
  select.replaceChildren(new Option('Tổng cộng','ALL'));
  groups.sort((a,b)=>a.name.localeCompare(b.name,'vi')).forEach(g=>{
    select.add(new Option(g.name+(g.name===g.posName?'':' · '+g.posName),g.key))
  });
  select.value=groups.some(g=>g.key===old)?old:'ALL';
  const chosen=groups.find(g=>g.key===select.value);
  el('shopSubtitle').textContent=chosen?chosen.name+' · '+chosen.posName:'Tổng cộng · Tất cả cửa hàng';
}
function calc(rows){
  const valid=rows.filter(eligible);
  let qty=0,skuOrders=0,qtyKnown=0,skuKnown=0,missingQty=0,missingSku=0;
  for(const o of valid){
    if(!validItems(o)){missingQty++;missingSku++;continue}
    const items=soldItems(o),set=new Set();
    let qMissing=false,sMissing=false;
    for(const i of items){
      if(i.qty!==null){qty+=i.qty}else qMissing=true;
      if(i.sku)set.add(i.sku);else sMissing=true;
    }
    qtyKnown++;skuKnown++;
    if(qMissing)missingQty++;
    if(sMissing)missingSku++;
    skuOrders+=set.size;
  }
  return {count:valid.length,bad:rows.length-valid.length,amount:sumMoney(valid),moneyKnown:valid.filter(validMoney).length,qty,skuOrders,qtyKnown,skuKnown,missingQty,missingSku};
}
function countDisplay(value,known,missing,total){return !state.ready?'—':!total?'0':!known?'—':nf.format(value)+(missing?'*':'')}
function renderConnections(){
  el('connectionLabel').textContent=state.shops.length?state.shops.length+' POS đã kết nối':'Chưa kết nối';
  el('liveDot').classList.toggle('connected',state.shops.length>0);
  el('openConnect').textContent=state.shops.length?'Thêm / quản lý API':'Kết nối API';
  el('connectedShops').replaceChildren();
  if(!state.shops.length)el('connectedShops').textContent='Chưa có cửa hàng.';
  for(const s of state.shops){
    const row=document.createElement('div');row.className='connected-shop';
    const text=document.createElement('div'),b=document.createElement('b'),sub=document.createElement('small');
    b.textContent=s.name;sub.textContent='POS '+s.id+' · '+s.sources.filter(x=>x.parent==='-3').length+' nguồn Shopee';
    text.append(b,sub);
    const btn=document.createElement('button');btn.className='outline';btn.textContent='Ngắt';btn.disabled=state.loading||state.connecting;
    btn.addEventListener('click',async()=>{if(state.loading||state.connecting)return;await api('disconnect',{shop_id:s.id});state.shops=state.shops.filter(x=>x.id!==s.id);state.orders=state.orders.filter(x=>x.pos_shop!==s.id);state.stats=state.stats.filter(x=>x.id!==s.id);state.ready=state.stats.some(x=>x.pages>0);renderConnections();render();if(!state.shops.length){notice('Kết nối API để tải dữ liệu Pancake POS.');el('warnings').hidden=true;state.syncedAt='';render()}});
    row.append(text,btn);el('connectedShops').append(row)
  }
}
function render(){
  const groups=getGroups();refreshSelector(groups);
  const rows=selectedRows(),m=calc(rows);
  el('gmv').textContent=!state.ready?'—':m.moneyKnown?vnd(m.amount):m.count?'—':'0 ₫';
  el('qty').textContent=countDisplay(m.qty,m.qtyKnown,m.missingQty,m.count);
  el('skuOrders').textContent=countDisplay(m.skuOrders,m.skuKnown,m.missingSku,m.count);
  el('total').textContent=state.ready?nf.format(m.count):'—';
  el('qtyNote').textContent=m.missingQty?'* Có '+m.missingQty+' đơn thiếu số lượng':'Số lượng theo dòng sản phẩm';
  el('skuNote').textContent=m.missingSku?'* Có '+m.missingSku+' đơn thiếu SKU':'Số cặp đơn hàng – SKU';
  el('orderNote').textContent=state.ready?nf.format(m.bad)+' đơn hủy/hoàn không tính':'Không gồm đơn hủy, hoàn';
  el('updated').textContent='Đồng bộ mới nhất: '+(state.syncedAt?state.syncedAt.slice(0,19).replace('T',' '):'—');
  renderRanking(groups);
  renderTrend(rows);
  renderProducts(rows);
  renderOrders();
}
function renderRanking(groups){
  const all=groups.map(g=>({...g,metrics:calc(g.rows)}));
  const mode=el('sortShop').value,compare=(a,b)=>a.name.localeCompare(b.name,'vi');
  all.sort((a,b)=>mode==='orders'?b.metrics.count-a.metrics.count||compare(a,b):mode==='qty'?b.metrics.qty-a.metrics.qty||compare(a,b):mode==='name'?compare(a,b):b.metrics.amount-a.metrics.amount||b.metrics.count-a.metrics.count||compare(a,b));
  const q=el('shopSearch').value.trim().toLocaleLowerCase('vi');
  const selected=el('shopSelect').value;
  const readyPos=state.stats.filter(s=>s.complete).length;
  el('shopSummary').textContent=state.ready?dateCaption()+' · '+all.length+' nguồn cửa hàng · '+readyPos+'/'+state.shops.length+' POS đã tải đủ.':all.length?all.length+' nguồn cửa hàng đang kết nối.':'Chưa có dữ liệu cửa hàng.';
  const box=el('shopRows');box.replaceChildren();
  let shown=0;
  all.forEach((g,i)=>{
    if(q&&!(g.name+' '+g.posName+' '+g.sourceId).toLocaleLowerCase('vi').includes(q))return;
    shown++;
    const row=document.createElement('button');row.type='button';row.className='rank-row'+(selected===g.key?' selected':'');row.title='Xem báo cáo '+g.name;
    const rank=document.createElement('span');rank.className='rank-num';rank.textContent=i+1;
    const info=document.createElement('span');info.className='rank-info';const name=document.createElement('span');name.className='rank-name';name.textContent=g.name;
    const sub=document.createElement('span');sub.className='rank-sub';sub.textContent=state.ready?nf.format(g.metrics.count)+' đơn hàng'+(g.channel==='Shopee'?'':' · '+g.channel):'Đang chờ dữ liệu';
    info.append(name,sub);
    const amount=document.createElement('span');amount.className='rank-money';amount.textContent=!state.ready?'—':g.metrics.moneyKnown?vnd(g.metrics.amount):g.metrics.count?'—':'0 ₫';
    const st=state.stats.find(s=>s.id===g.pos);
    if(state.ready&&(!st||!st.complete)){const small=document.createElement('small');small.textContent='Chưa tải đủ';amount.append(small)}
    row.append(rank,info,amount);row.addEventListener('click',()=>{el('shopSelect').value=g.key;state.page=1;render();document.querySelector('.top')?.scrollIntoView({behavior:'smooth'})});
    box.append(row);
  });
  if(!shown){const empty=document.createElement('p');empty.className='empty';empty.textContent=q?'Không tìm thấy cửa hàng phù hợp.':'Chưa có cửa hàng để xếp hạng.';box.append(empty)}
}
function renderTrend(rows){
  const box=el('chart');box.replaceChildren();
  if(!state.ready||!state.range){box.className='chart-empty';box.textContent='Chưa có dữ liệu';return}
  const map=new Map();
  for(let d=state.range.start;d<=state.range.end&&map.size<100;d=plusDay(d,1))map.set(d,0);
  for(const o of rows)if(validMoney(o)&&map.has(o.day))map.set(o.day,map.get(o.day)+o.amount);
  const values=[...map],max=Math.max(1,...values.map(x=>x[1]));
  box.className='chart-area';
  values.forEach(([day,amount],i)=>{
    const c=document.createElement('div');c.className='barcol';c.title=day+' · '+vnd(amount);
    const b=document.createElement('div');b.className='bar';b.style.height=Math.max(amount>0?2:0.5,amount/max*100)+'%';
    const l=document.createElement('span');l.className='barlabel';l.textContent=i%Math.max(1,Math.ceil(values.length/15))===0?day.slice(8)+'/'+day.slice(5,7):'';
    c.append(b,l);box.append(c)
  });
}
function aggregateProducts(rows){
  const products=new Map(),tags=new Map();
  for(const o of rows.filter(eligible)){
    const perOrder=new Map();
    for(const item of soldItems(o)){
      // Do not merge different variants or unrelated SKU IDs from distinct POS accounts.
      const key=JSON.stringify([o.pos_shop,item.sku||item.product||item.name]);
      if(!perOrder.has(key))perOrder.set(key,{name:item.name,sku:item.sku||item.product||'',qty:0,known:0});
      const p=perOrder.get(key);if(item.qty!==null){p.qty+=item.qty;p.known++}
    }
    for(const [key,item] of perOrder){
      if(!products.has(key))products.set(key,{...item,qty:0,known:0,orders:0});
      const p=products.get(key);p.qty+=item.qty;p.known+=item.known;p.orders++
    }
    for(const tag of o.tags||[]){
      if(!tags.has(tag))tags.set(tag,{tag,count:0,amount:0,known:0});
      const t=tags.get(tag);t.count++;if(validMoney(o)){t.amount+=o.amount;t.known++}
    }
  }
  return {products:[...products.values()].sort((a,b)=>b.qty-a.qty||b.orders-a.orders),tags:[...tags.values()].sort((a,b)=>b.count-a.count)};
}
function renderProducts(rows){
  if(state.tab!=='products')return;
  const {products,tags}=aggregateProducts(rows),q=el('productSearch').value.trim().toLocaleLowerCase('vi');
  el('productSummary').textContent=state.ready?products.length+' SKU / sản phẩm có dữ liệu · '+dateCaption():'Chưa có dữ liệu.';
  const visible=products.filter(p=>(p.name+' '+p.sku).toLocaleLowerCase('vi').includes(q));
  el('productRows').replaceChildren();
  if(!visible.length)emptyRows('productRows',3,'Không có sản phẩm phù hợp hoặc API chưa trả dòng sản phẩm.');
  for(const p of visible){
    const tr=document.createElement('tr'),info=td(p.name),sub=document.createElement('small');
    sub.className='product-sku';sub.textContent=p.sku||'Chưa rõ mã SKU';info.append(sub);
    tr.append(info,td(p.known?nf.format(p.qty):'—','num'),td(nf.format(p.orders),'num'));el('productRows').append(tr)
  }
  el('tagRows').replaceChildren();
  if(!tags.length)emptyRows('tagRows',3,'Chưa có tag đơn hàng trong dữ liệu.');
  for(const t of tags){const tr=document.createElement('tr');tr.append(td(t.tag),td(nf.format(t.count),'num'),td(t.known?vnd(t.amount):'—','num'));el('tagRows').append(tr)}
}
function filteredOrders(){
  const q=el('search').value.trim().toLocaleLowerCase('vi');
  return selectedRows().filter(o=>!q||[o.id,o.pos_id,o.source,o.pos_name,o.status_name].some(s=>String(s).toLocaleLowerCase('vi').includes(q)));
}
function renderOrders(){
  const rows=filteredOrders(),pages=Math.max(1,Math.ceil(rows.length/25));state.page=Math.min(pages,Math.max(1,state.page));
  el('orderCount').textContent=nf.format(rows.length)+' đơn';el('pageText').textContent=state.page+' / '+pages;
  el('prev').disabled=state.page<=1;el('next').disabled=state.page>=pages;
  el('orderRows').replaceChildren();
  if(!rows.length){emptyRows('orderRows',5,'Không có đơn hàng');return}
  for(const o of rows.slice((state.page-1)*25,state.page*25)){
    const tr=document.createElement('tr'),cell=td(''),tag=document.createElement('span');
    tag.className='tag '+(o.canceled?'bad':o.returned?'orange':[3,16].includes(o.status)?'good':'');tag.textContent=o.status_name;cell.append(tag);
    tr.append(td(o.id||o.pos_id||'—'),td(o.created.slice(0,16).replace('T',' ')),td(o.source),cell,td(o.amount===null?'—':o.currency==='VND'?vnd(o.amount):nf.format(o.amount)+' '+o.currency,'num'));el('orderRows').append(tr)
  }
}
function setTab(tab,autoLoad=true){
  if(state.loading||state.connecting)return;
  state.tab=tab;
  for(const t of document.querySelectorAll('.tab')){const active=t.dataset.tab===tab;t.classList.toggle('active',active);t.setAttribute('aria-selected',String(active))}
  el('panelLabel').textContent=TAB_CONFIG[tab][0];el('reportTitle').textContent=TAB_CONFIG[tab][1];
  el('dayField').hidden=tab!=='day';el('startField').hidden=el('endField').hidden=!(tab==='range'||tab==='products');el('monthField').hidden=tab!=='month';
  el('reportDate').required=tab==='day';el('start').required=el('end').required=tab==='range'||tab==='products';el('reportMonth').required=tab==='month';
  el('rankingPanel').hidden=tab==='products';el('productsPanel').hidden=tab!=='products';el('trend').hidden=!(tab==='range'||tab==='month');
  const r=rangeForTab();
  if(autoLoad&&state.shops.length&&(!state.range||r.start!==state.range.start||r.end!==state.range.end)){sync();return}
  if(state.ready)notice(dateCaption()+' · Đã tải '+state.stats.filter(s=>s.complete).length+'/'+state.shops.length+' POS.');
  render()
}
function lockUI(locked){
  for(const id of ['refresh','connectBtn','reportDate','start','end','reportMonth','openConnect','shopSelect'])el(id).disabled=locked;
  for(const t of document.querySelectorAll('.tab'))t.disabled=locked;
  renderConnections();
}
async function sync(){
  if(state.loading||state.connecting)return;
  if(!state.shops.length){if(!el('connectDialog').open)el('connectDialog').showModal();return}
  const r=rangeForTab(),a=parseDate(r.start),b=parseDate(r.end);
  if(!Number.isFinite(a)||!Number.isFinite(b)||b<a||b-a>99*86400000){notice('Khoảng ngày không hợp lệ (tối đa 100 ngày).','error');return}
  const priorRange=state.range;state.loading=true;lockUI(true);el('refresh').textContent='Đang tải…';
  notice('Đang tải đơn hàng từ '+state.shops.length+' POS…');
  try{
    const d=await api('data',r);
    state.orders=d.orders;state.range=r;state.stats=d.stats;state.shops=d.shops;state.ready=d.stats.some(s=>s.pages>0);state.page=1;state.syncedAt=d.synced_at;
    const missing=d.orders.filter(o=>eligible(o)&&o.amount===null).length,fallback=d.orders.filter(o=>eligible(o)&&o.basis==='buyer_paid_amount').length,notVND=d.orders.filter(o=>eligible(o)&&o.currency!=='VND').length,unknown=d.orders.filter(o=>o.channel==='Chưa rõ'||o.source_id==='unknown_shopee').length;
    const warnings=[...d.warnings,...state.configWarnings,...state.warnings];
    if(missing)warnings.push(missing+' đơn hợp lệ thiếu giá trị tiền; chưa cộng vào GMV.');
    if(fallback)warnings.push(fallback+' đơn dùng buyer_paid_amount thay total_price.');
    if(notVND)warnings.push(notVND+' đơn không phải VND, chưa cộng vào GMV.');
    if(unknown)warnings.push(unknown+' đơn chưa xác định rõ nguồn/shop. Không tự gán vào cửa hàng khác.');
    el('warnings').hidden=!warnings.length;el('warnings').textContent=warnings.join('\n');state.warnings=[];
    const complete=d.stats.filter(s=>s.complete).length;
    notice(dateCaption(r)+' · Đã tải '+complete+'/'+state.shops.length+' POS · '+nf.format(d.orders.length)+' đơn.',complete===state.shops.length?'success':'error');
    renderConnections();render()
  }catch(e){notice(e.message+(priorRange?' · Tiếp tục hiển thị dữ liệu '+dateCaption(priorRange):''),'error')}
  finally{state.loading=false;lockUI(false);el('refresh').textContent='Xem số liệu'}
}
el('connectForm').addEventListener('submit',async e=>{
  e.preventDefault();if(state.loading||state.connecting)return;
  state.connecting=true;lockUI(true);el('connectMessage').className='message';el('connectMessage').textContent='Đang kiểm tra API Key và quyền đọc…';
  let connected=false;
  try{
    const r=await api('connect',{key:el('key').value,shop_id:el('shopId').value.trim(),proxy:el('proxyUrl').value.trim()});
    for(const s of r.shops){const i=state.shops.findIndex(x=>x.id===s.id);if(i>=0)state.shops[i]=s;else state.shops.push(s)}
    state.warnings.push(...r.warnings);el('key').value='';el('shopId').value='';el('connectMessage').textContent='Đã kết nối '+r.shops.length+' POS.';
    connected=true;renderConnections();render();el('connectDialog').close()
  }catch(e){el('connectMessage').className='message error';el('connectMessage').textContent=e.message}
  finally{state.connecting=false;lockUI(false)}
  if(connected)await sync()
});
el('openConnect').addEventListener('click',()=>{if(!el('connectDialog').open)el('connectDialog').showModal()});
el('closeModal').addEventListener('click',()=>el('connectDialog').close());
el('reportForm').addEventListener('submit',e=>{e.preventDefault();sync()});
for(const t of document.querySelectorAll('.tab'))t.addEventListener('click',()=>setTab(t.dataset.tab));
for(const id of ['reportDate','start','end','reportMonth'])el(id).addEventListener('change',()=>notice('Đã đổi thời gian. Bấm Xem số liệu để tải báo cáo mới.'));
el('shopSelect').addEventListener('change',()=>{state.page=1;render()});
el('channel').addEventListener('change',()=>{state.page=1;render()});
el('sortShop').addEventListener('change',()=>renderRanking(getGroups()));
el('shopSearch').addEventListener('input',()=>renderRanking(getGroups()));
el('productSearch').addEventListener('input',()=>renderProducts(selectedRows()));
el('search').addEventListener('input',()=>{state.page=1;renderOrders()});
el('prev').addEventListener('click',()=>{state.page--;renderOrders()});
el('next').addEventListener('click',()=>{state.page++;renderOrders()});
el('download').addEventListener('click',()=>{
  const rows=filteredOrders();if(!rows.length){notice('Không có đơn để xuất CSV.');return}
  const esc=x=>{let s=String(x??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"'};
  const header=['Mã đơn','Mã POS','Cửa hàng POS','Nguồn bán','Ngày tạo (VN)','Trạng thái','Giá trị','Tiền tệ','Trường API tiền'];
  const csv=[header,...rows.map(o=>[o.id,o.pos_shop,o.pos_name,o.source,o.created,o.status_name,o.amount,o.currency,o.basis])].map(r=>r.map(esc).join(',')).join('\r\n');
  const url=URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='VIFON_Shopee_'+vnDate()+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
});
setInterval(()=>{if(el('auto').checked&&state.shops.length)sync()},300000);
const today=vnDate();el('reportDate').value=today;el('start').value=plusDay(today,-6);el('end').value=today;el('reportMonth').value=today.slice(0,7);
setTab('day',false);renderConnections();
loadConfiguredShops();

async function loadConfiguredShops(){
  const config=globalThis.VIFON_CONFIG;
  if(!config||typeof config.shops!=='string')return;
  const lines=config.shops.split(/\r?\n/).map(s=>s.trim()).filter(s=>s&&!s.startsWith('#'));
  if(!lines.length)return;
  const entries=[],seen=new Set();
  for(const line of lines){
    const [key,shop_id='']=line.split('|').map(x=>x.trim());
    if(!key||key==='API_KEY_CUA_BAN')continue;
    const marker=JSON.stringify([key,shop_id]);if(seen.has(marker))continue;seen.add(marker);
    entries.push({key,shop_id,proxy:config.proxyUrl||''});
  }
  if(!entries.length)return;
  el('auto').checked=config.autoRefresh!==false;
  state.connecting=true;lockUI(true);state.configWarnings=[];
  let connected=0,failed=0;
  try{
    for(let i=0;i<entries.length;i++){
      notice('Đang tự kết nối API '+(i+1)+'/'+entries.length+' từ shops.js…');
      try{
        const r=await api('connect',entries[i]);
        for(const s of r.shops){
          const existing=state.shops.findIndex(x=>x.id===s.id);
          if(existing>=0)state.shops[existing]=s;else state.shops.push(s);
        }
        state.configWarnings.push(...r.warnings.map(w=>'Cấu hình '+(i+1)+': '+w));
        connected++;
      }catch(e){
        failed++;
        state.configWarnings.push('Cấu hình '+(i+1)+(entries[i].shop_id?' (POS '+entries[i].shop_id+')':'')+': '+String(e.message||'Không kết nối được.'));
      }
      renderConnections();
    }
  }finally{
    state.connecting=false;lockUI(false);render();
  }
  if(state.shops.length){
    notice('Đã kết nối '+connected+'/'+entries.length+' API · '+state.shops.length+' POS. Đang tải báo cáo…',failed?'error':'success');
    await sync();
  }else{
    el('warnings').hidden=false;el('warnings').textContent=state.configWarnings.join('\n');
    notice('Không tự kết nối được API từ shops.js. Kiểm tra các lỗi bên dưới hoặc thêm API thủ công.','error');
  }
}

