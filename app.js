'use strict';
const el=id=>document.getElementById(id);
const nf=new Intl.NumberFormat('vi-VN',{maximumFractionDigits:0});
const vnd=v=>nf.format(v)+' ₫';
const state={orders:[],shops:[],stats:[],range:null,ready:false,loading:false,connecting:false,page:1,tab:'day',syncedAt:'',warnings:[],configWarnings:[],productAttempted:new Set(),productNotes:[]};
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
/* Product fields from POS order lines and marketplace metadata. All reads are GET-only. */
const itemField=(...values)=>{
  for(const value of values){
    if(typeof value!=='string'&&typeof value!=='number')continue;
    const t=String(value).trim();
    if(t&&!/^(null|undefined|unknown|chưa rõ tên sản phẩm|chưa rõ|chưa liên kết sản phẩm|sản phẩm chưa liên kết|n\/a|-)$/i.test(t))return t;
  }
  return '';
};
const itemID=(...values)=>{for(const v of values){const x=itemField(v);if(x&&x!=='0')return x}return ''};
const itemNumber=(...values)=>{
  for(const v of values)if((typeof v==='number'||typeof v==='string'&&v.trim()!=='')&&Number.isFinite(Number(v))&&Number(v)>=0)return Number(v);
  return null;
};
const asObject=v=>isObj(v)?v:{};
function variantText(v){
  if(Array.isArray(v))return v.map(f=>isObj(f)?itemField(f.value,f.keyValue):itemField(f)).filter(Boolean).join(' / ');
  return itemField(v);
}
function normalizeProductItem(item,index){
  const v=asObject(item.variation_info),variation=asObject(item.variation),p=asObject(item.product),vp=asObject(v.product);
  const mp=asObject(item.marketplace_product??item.ecommerce_product??v.marketplace_product),mv=asObject(item.marketplace_variation??item.ecommerce_variation??v.marketplace_variation);
  const e=asObject(item.marketplace_info??item.ecommerce_info??item.marketplace_item??item.ecommerce_item??item.shopee_item??item.marketplace??v.marketplace_info);
  const marketProduct=itemID(item.marketplace_product_id,item.marketplace_item_id,item.item_id,v.marketplace_product_id,e.marketplace_product_id,e.item_id,e.product_id,mp.id);
  const marketVariant=itemID(item.marketplace_variation_id,item.marketplace_model_id,item.model_id,v.marketplace_variation_id,e.marketplace_variation_id,e.model_id,e.variation_id,mv.id);
  const posProduct=itemID(item.product_id,v.product_id,variation.product_id,p.id,vp.id);
  const posVariant=itemID(item.variation_id,v.id,variation.id);
  const code=itemID(item.marketplace_sku,item.model_sku,e.model_sku,mv.sku,v.marketplace_sku,item.item_sku,item.sku,e.sku,v.sku,variation.sku,v.custom_id,v.display_id,variation.custom_id,variation.display_id);
  const name=itemField(item.marketplace_product_name,item.item_name,e.marketplace_product_name,e.item_name,e.product_name,mp.name,e.name,v.marketplace_product_name,p.marketplace_product_name,item.product_name,v.name,p.name,vp.name,item.name,variation.name);
  const model=itemField(item.marketplace_variation_name,item.model_name,e.marketplace_variation_name,e.model_name,e.variation_name,mv.name,v.marketplace_variation_name,variantText(v.fields),variantText(variation.fields),v.detail,variation.detail);
  const qty=itemNumber(item.quantity,item.model_quantity_purchased,item.quantity_purchased,item.item_quantity,item.qty,e.model_quantity_purchased,e.quantity);
  const bonus=[true,1,'1','true'].includes(item.is_bonus_product)||[true,1,'1','true'].includes(item.is_gift);
  return {sku:marketVariant||posVariant||code,skuCode:code,product:marketProduct||posProduct,name,model,qty,bonus,index,marketProduct,marketVariant,posProduct,posVariant};
}
function extractOrderItems(o){
  // Prefer POS items. A marketplace item list is an alternative, never added a second time.
  const candidates=[o.items,o.item_list,o.order_items,o.marketplace_items,o.products,o.marketplace_order?.items,o.marketplace_order?.item_list,o.ecommerce_order?.items,o.ecommerce_order?.item_list,o.additional_info?.item_list,o.additional_info?.items];
  const lists=candidates.filter(Array.isArray).map(a=>a.filter(isObj).map(normalizeProductItem)).filter(a=>a.length);
  if(!lists.length)return candidates.some(Array.isArray)?[]:null;
  const preferred=lists[0];
  // Use an alternative only if the original has no names, and line count and quantity agree.
  if(preferred.every(i=>!i.name)){
    const alternate=lists.slice(1).find(a=>a.length===preferred.length&&a.every((i,j)=>i.qty!==null&&i.qty===preferred[j].qty&&i.bonus===preferred[j].bonus)&&a.some(i=>i.name));
    if(alternate)return alternate;
  }
  return preferred;
}
const missingProductName=o=>!Array.isArray(o.items)||!o.items.length||o.items.some(i=>!i.bonus&&(!i.name||i.qty===null));
const orderDetailCache=new Map();
const catalogCache=new Map();
function cacheKey(shop){return JSON.stringify([shop.id,shop.key,shop.proxy])}
function catalogIndex(rows,kind){
  const map=new Map();
  const add=(key,entry)=>{
    if(!key||!entry.name)return;
    const old=map.get(key);
    if(old===undefined)map.set(key,entry);
    else if(old&&JSON.stringify(old)!==JSON.stringify(entry))map.set(key,null); // don't guess ambiguous matches
  };
  for(const r of rows){
    if(kind==='market'){
      if(r.marketplace_id!=null&&!['-3','shopee'].includes(String(r.marketplace_id).toLowerCase()))continue;
      const pid=itemID(r.id),name=itemField(r.name,r.linked_product_name);
      if(pid)add('mp:'+pid,{name,model:'',skuCode:'',marketProduct:pid});
      for(const v of Array.isArray(r.variations)?r.variations:[]){
        if(!isObj(v))continue;
        const vid=itemID(v.id),code=itemID(v.sku,v.linked_variation_custom_id),entry={name,model:itemField(v.name),skuCode:code,marketProduct:pid,marketVariant:vid};
        if(vid)add('mv:'+vid,entry);
        if(pid&&vid)add('pair:'+pid+':'+vid,entry);
        if(code)add('ms:'+code,entry);
      }
      const code=itemID(r.sku);if(code)add('ms:'+code,{name,model:'',skuCode:code,marketProduct:pid});
    }else{
      const p=asObject(r.product),pid=itemID(r.product_id,p.id),vid=itemID(r.id),code=itemID(r.sku,r.custom_id,r.display_id),name=itemField(p.name,r.product_name,r.name);
      const entry={name,model:variantText(r.fields),skuCode:code,posProduct:pid,posVariant:vid};
      if(vid)add('pv:'+vid,entry);
      if(code)add('ps:'+code,entry);
      if(pid)add('pp:'+pid,{name,model:'',skuCode:'',posProduct:pid});
    }
  }
  return map;
}
function fillProductNames(orders,market,pos){
  for(const o of orders){
    for(const i of o.items||[]){
      if(i.bonus||i.name)continue;
      const m=o.channel==='Shopee'?(
        (i.marketProduct&&i.marketVariant&&market?.get('pair:'+i.marketProduct+':'+i.marketVariant))||
        (i.marketVariant&&market?.get('mv:'+i.marketVariant))||
        (i.skuCode&&market?.get('ms:'+i.skuCode))||
        (i.marketProduct&&market?.get('mp:'+i.marketProduct))
      ):null;
      const safeM=m&&(!i.marketProduct||!m.marketProduct||i.marketProduct===m.marketProduct)&&(!i.marketVariant||!m.marketVariant||i.marketVariant===m.marketVariant)?m:null;
      const p=(i.posVariant&&pos?.get('pv:'+i.posVariant))||(i.skuCode&&pos?.get('ps:'+i.skuCode))||(i.posProduct&&pos?.get('pp:'+i.posProduct));
      const safeP=p&&(!i.posProduct||!p.posProduct||i.posProduct===p.posProduct)&&(!i.posVariant||!p.posVariant||i.posVariant===p.posVariant)?p:null;
      const hit=safeM||safeP;
      if(hit){
        i.name=hit.name;i.model=i.model||hit.model||'';i.skuCode=i.skuCode||hit.skuCode||'';
        i.marketProduct=i.marketProduct||hit.marketProduct||'';i.marketVariant=i.marketVariant||hit.marketVariant||'';
        i.posProduct=i.posProduct||hit.posProduct||'';i.posVariant=i.posVariant||hit.posVariant||'';
        i.product=i.marketProduct||i.posProduct;i.sku=i.marketVariant||i.posVariant||i.skuCode;
      }
    }
  }
}
async function readProductCatalog(shop,kind){
  const key=cacheKey(shop)+kind,old=catalogCache.get(key);
  if(old&&Date.now()-old.at<600000)return old;
  const rows=[],seen=new Set();let complete=false,warning='';
  for(let page=1;page<=20;page++){
    const r=await posGet(shop.key,shop.proxy,'/shops/'+shop.id+(kind==='market'?'/marketplace/products':'/products/variations'),{[kind==='market'?'page':'page_number']:page,page_size:100});
    const items=Array.isArray(r.data)?r.data:Array.isArray(r.data?.products)?r.data.products:Array.isArray(r.products)?r.products:r.data?.id?[r.data]:r.id?[r]:null;
    if(!items)throw Error('API danh mục chưa trả về danh sách sản phẩm.');
    const clean=items.filter(isObj);const signature=JSON.stringify(clean.map(x=>[x.id,x.marketplace_shop_name,x.sku]));
    if(clean.length&&seen.has(signature)){warning='API danh mục trả trang lặp.';break}
    seen.add(signature);rows.push(...clean);
    const total=Number(r.total_pages??r.data?.total_pages??0),size=Number(r.page_size??r.data?.page_size??0);
    if(!items.length||(total>0&&page>=total)||(!total&&size>0&&items.length<size)){complete=true;break}
  }
  const result={map:catalogIndex(rows,kind),at:Date.now(),warning:warning||(!complete?'Danh mục giới hạn 20 trang mỗi lần đọc.':'')};
  catalogCache.set(key,result);return result;
}
async function enrichProducts(orders,attempted,notes,limit=80){
  const selected=orders.filter(eligible),byShop=new Map();
  for(const o of selected){
    if(!byShop.has(o.pos_shop))byShop.set(o.pos_shop,[]);
    byShop.get(o.pos_shop).push(o);
  }
  let used=0,progress=0;
  for(const [posId,rows] of byShop){
    const shop=connections.get(posId);if(!shop)continue;
    const knownKey=cacheKey(shop);
    for(const o of rows){
      const cached=o.item_revision&&orderDetailCache.get(JSON.stringify([knownKey,o.pos_id,o.item_revision]));
      if(missingProductName(o)&&cached)o.items=cached.map(i=>({...i}));
    }
    const namedMissing=rows.filter(o=>(o.items||[]).some(i=>!i.bonus&&!i.name&&(i.marketProduct||i.marketVariant||i.posProduct||i.posVariant||i.skuCode)));
    let market=null,pos=null;
    if(namedMissing.length){
      notice('Đang đối chiếu danh mục sản phẩm · '+shop.name+'…');
      if(namedMissing.some(o=>o.channel==='Shopee'))try{const c=await readProductCatalog(shop,'market');market=c.map;if(c.warning)notes.push(shop.name+': '+c.warning)}catch(e){notes.push(shop.name+' · danh mục Shopee: '+e.message)}
      fillProductNames(namedMissing,market,null);
      if(namedMissing.some(o=>(o.items||[]).some(i=>!i.bonus&&!i.name&&(i.posProduct||i.posVariant||i.skuCode))))try{const c=await readProductCatalog(shop,'pos');pos=c.map;if(c.warning)notes.push(shop.name+': '+c.warning)}catch(e){notes.push(shop.name+' · danh mục POS: '+e.message)}
      fillProductNames(namedMissing,market,pos);
    }
    const keyFor=o=>JSON.stringify([o.pos_shop,o.pos_id]);
    const pending=rows.filter(o=>missingProductName(o)&&o.pos_id&&!attempted.has(keyFor(o)));
    let stopped=false,errors=0;const queue=pending.slice(0,Math.max(0,limit-used));
    used+=queue.length;
    await Promise.all(Array.from({length:Math.min(3,queue.length)},async()=>{
      while(queue.length&&!stopped){
        const o=queue.shift();attempted.add(keyFor(o));
        try{
          const r=await posGet(shop.key,shop.proxy,'/shops/'+shop.id+'/orders/'+encodeURIComponent(o.pos_id));
          const raw=isObj(r.data)?r.data:isObj(r.order)?r.order:r;
          if(raw.id!=null&&String(raw.id)!==o.pos_id)throw Error('Chi tiết trả sai mã đơn.');
          const items=extractOrderItems(raw);
          if(Array.isArray(items)&&items.length){
            // A detail response is authoritative only if it doesn't drop known lines or names.
            const old=o.items||[];
            if(!old.length||items.length>=old.length&&items.filter(i=>i.name).length>=old.filter(i=>i.name).length&&items.filter(i=>i.qty!==null).length>=old.filter(i=>i.qty!==null).length)o.items=items;
            fillProductNames([o],market,pos);
            if(o.item_revision&&!missingProductName(o)){
              if(orderDetailCache.size>=4000)orderDetailCache.delete(orderDetailCache.keys().next().value);
              orderDetailCache.set(JSON.stringify([knownKey,o.pos_id,o.item_revision]),o.items.map(i=>({...i})));
            }
          }
        }catch(e){errors++;if(/HTTP (401|403|429)|CORS|mạng|quyền đọc/i.test(e.message)||errors>=3){stopped=true;notes.push(shop.name+' · chi tiết đơn: '+e.message)}}
        progress++;notice('Đang đọc chi tiết sản phẩm: '+progress+' đơn…');await sleep(120);
      }
    }));
    if(errors&&!stopped)notes.push(shop.name+': '+errors+' đơn chưa đọc được chi tiết.');
    if(stopped)for(const o of pending)attempted.add(keyFor(o));
  }
  const missing=selected.filter(missingProductName).length;
  if(missing)notes.push(nf.format(missing)+' đơn vẫn thiếu tên hoặc số lượng sản phẩm; không tự gán tên/ SKU.');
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
  if(channel==='Shopee'){
    // Compare against seller-subsidised item amounts; never assume missing discounts are zero.
    const raw=Array.isArray(o.items)?o.items:null;
    const discounts=raw&&raw.length?raw.map(i=>isObj(i)?n(i.total_discount):null):null;
    if(amount===null||!discounts||discounts.some(x=>x===null||x<0)||discounts.reduce((a,b)=>a+b,0)>amount){
      amount=null;basis='missing_item_discount';
    }else{amount-=discounts.reduce((a,b)=>a+b,0);basis='total_price_minus_item_total_discount'}
  }else if(amount===null){amount=n(o.buyer_paid_amount);basis=amount===null?'missing':'buyer_paid_amount'}
  let currency=String(isObj(o.order_currency)?o.order_currency.code:o.order_currency??(isObj(o.currency)?o.currency.code:o.currency)??s.currency??'VND').toUpperCase();
  if(currency==='VND100'){if(amount!==null)amount/=100;currency='VND'}
  const status=o.status===null||o.status===undefined?-999:Number(o.status);
  const items=extractOrderItems(o);
  const tags=Array.isArray(o.tags)?[...new Set(o.tags.map(t=>isObj(t)?String(t.name??t.id??''):String(t??'')).filter(Boolean))]:null;
  return {id:String(o.marketplace_order_id??o.order_sn??o.order_id??o.id??o.system_id??''),pos_id:String(o.id??''),item_revision:String(o.updated_at??''),pos_shop:s.id,pos_name:s.name,channel,source,source_id,created,day:created.slice(0,10),status,status_name:STATUS[status]??String(o.status_name??'Chưa rõ'),canceled:[6,7].includes(status),returned:[4,5,15].includes(status),amount,basis,currency,items,tags};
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
  products:['BÁO CÁO SẢN PHẨM','Sản phẩm đã bán']
};
const eligible=o=>el('orderScope').value==='placed'?o.status!==7:!o.canceled&&!o.returned;
const validMoney=o=>eligible(o)&&o.amount!==null&&o.currency==='VND';
const sumMoney=rows=>rows.filter(validMoney).reduce((a,o)=>a+o.amount,0);
const validItems=o=>Array.isArray(o.items)&&o.items.length>0;
const soldItems=o=>(o.items||[]).filter(i=>!i.bonus);
const cleanName=s=>String(s??'').replace(/^Shopee\s*·\s*/i,'').trim();
const groupKey=(pos,source)=>JSON.stringify([String(pos),String(source)]);
const MANAGER_STORAGE='vifon_shopee_manager_assignments_v1';
const allowedManager=v=>v==='Nhi'||v==='Bảo';
function cleanAssignments(v){
  const result=Object.create(null);
  if(!isObj(v))return result;
  for(const [k,value] of Object.entries(v)){
    if(k.length>150||!(allowedManager(value)||value===null))continue;
    try{const parts=JSON.parse(k);if(!Array.isArray(parts)||parts.length!==2||!parts.every(x=>typeof x==='string'&&x.length>0&&x.length<65))continue;result[groupKey(parts[0],parts[1])]=value}catch{}
  }
  return result;
}
const defaultAssignments=cleanAssignments(globalThis.VIFON_MANAGERS);
let localAssignments=Object.create(null),managerStorageWorks=true;
try{const saved=localStorage.getItem(MANAGER_STORAGE);if(saved)localAssignments=cleanAssignments(JSON.parse(saved))}
catch{managerStorageWorks=false}
function managerFor(key){
  return Object.prototype.hasOwnProperty.call(localAssignments,key)?localAssignments[key]:defaultAssignments[key]??null;
}
function managerAllows(key){
  const current=el('managerFilter').value,manager=managerFor(key);
  return current==='ALL'||(current==='UNASSIGNED'?!manager:current===manager);
}
function saveManagerAssignment(key,value){
  localAssignments[key]=allowedManager(value)?value:null;
  try{
    localStorage.setItem(MANAGER_STORAGE,JSON.stringify(localAssignments));
    managerStorageWorks=true;
    el('managerMessage').textContent='Đã lưu trên trình duyệt này. Muốn dùng chung trên máy khác, tải cấu hình và thay file phanloai.js trên GitHub.';
  }catch{
    managerStorageWorks=false;
    el('managerMessage').textContent='Không lưu được trên trình duyệt. Hãy tải cấu hình chia sẻ trước khi đóng trang.';
  }
}
function allManagerAssignments(){
  const merged=Object.create(null);
  for(const key of new Set([...Object.keys(defaultAssignments),...Object.keys(localAssignments)])){
    const value=managerFor(key);if(allowedManager(value))merged[key]=value;
  }
  return merged;
}
function exportManagerAssignments(){
  const config=allManagerAssignments();
  const contents='/* Phân loại shop VIFON; tải lên GitHub để chia sẻ. */\nwindow.VIFON_MANAGERS = '+JSON.stringify(config,null,2)+';\n';
  const url=URL.createObjectURL(new Blob([contents],{type:'application/javascript;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download='phanloai.js';a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
  el('managerMessage').textContent='Đã tạo file phanloai.js. Tải file này lên GitHub để máy khác xem cùng phân loại.';
}
function renderManagerSettings(){
  const box=el('managerList'),q=searchText(el('managerSearch').value.trim());box.replaceChildren();
  const groups=getGroups(true).filter(g=>g.channel==='Shopee'&&!['unknown','unknown_shopee'].includes(g.sourceId))
    .sort((a,b)=>a.name.localeCompare(b.name,'vi'));
  let count=0;
  for(const g of groups){
    if(q&&!searchText(g.name+' '+g.posName).includes(q))continue;
    count++;
    const row=document.createElement('div');row.className='manager-row';
    const name=document.createElement('div');name.className='manager-name';name.textContent=g.name;
    if(g.posName!==g.name){const sub=document.createElement('small');sub.textContent=g.posName;name.append(sub)}
    const select=document.createElement('select');select.setAttribute('aria-label','Người quản lý '+g.name);
    select.add(new Option('Chưa phân loại',''));select.add(new Option('Nhi','Nhi'));select.add(new Option('Bảo','Bảo'));
    select.value=managerFor(g.key)||'';
    select.addEventListener('change',()=>{saveManagerAssignment(g.key,select.value);state.page=1;render()});
    row.append(name,select);box.append(row);
  }
  if(!count){const p=document.createElement('p');p.className='muted';p.textContent=groups.length?'Không tìm thấy shop phù hợp.':'Chưa có shop Shopee kết nối.';box.append(p)}
}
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
function channelRows(ignoreFilters=false){
  const channel=el('channel').value;
  return state.orders.filter(o=>ignoreFilters||((channel==='ALL'||o.channel===channel)&&managerAllows(groupKey(o.pos_shop,o.source_id))));
}
function selectedRows(){
  const selection=el('shopSelect').value;
  return channelRows().filter(o=>selection==='ALL'||groupKey(o.pos_shop,o.source_id)===selection);
}
function channelAllows(ch){return el('channel').value==='ALL'||el('channel').value===ch}
function getGroups(ignoreFilters=false){
  const groups=new Map(),shopMap=new Map(state.shops.map(s=>[s.id,s]));
  const add=(pos,sourceId,name,channel)=>{
    const key=groupKey(pos,sourceId);
    if(!groups.has(key))groups.set(key,{key,pos,sourceId,name,channel,posName:shopMap.get(pos)?.name||'POS '+pos,rows:[]});
    return groups.get(key);
  };
  for(const shop of state.shops){
    const shopee=shop.sources.filter(x=>x.parent==='-3'&&x.id);
    if(ignoreFilters||channelAllows('Shopee'))for(const src of shopee)if(ignoreFilters||managerAllows(groupKey(shop.id,src.id)))add(shop.id,src.id,cleanName(src.alias||src.name)||'Shopee '+src.id,'Shopee')
  }
  for(const o of channelRows(ignoreFilters))add(o.pos_shop,o.source_id,o.source_id==='unknown'?o.pos_name+' · Chưa rõ nguồn':cleanName(o.source)||o.pos_name,o.channel).rows.push(o);
  for(const shop of state.shops){
    if((ignoreFilters||channelAllows('Chưa rõ')&&managerAllows(groupKey(shop.id,'unknown')))&&!Array.from(groups.values()).some(g=>g.pos===shop.id))add(shop.id,'unknown',shop.name+' · Chưa rõ nguồn','Chưa rõ');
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
  const manager=el('managerFilter').value,owner=manager==='ALL'?'Tất cả cửa hàng':manager==='UNASSIGNED'?'Chưa phân loại':'Quản lý: '+manager;
  el('shopSubtitle').textContent=chosen?chosen.name+' · '+owner:'Tổng cộng · '+owner;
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
  el('gmv').textContent=!state.ready?'—':m.moneyKnown?vnd(m.amount)+(m.moneyKnown<m.count?'*':''):m.count?'—':'0 ₫';
  el('gmvNote').textContent=m.moneyKnown<m.count?'* Chưa tính '+(m.count-m.moneyKnown)+' đơn thiếu dữ liệu tiền':'Giá sau giảm trên sản phẩm · chưa đối soát voucher shop';
  el('qty').textContent=countDisplay(m.qty,m.qtyKnown,m.missingQty,m.count);
  el('skuOrders').textContent=countDisplay(m.skuOrders,m.skuKnown,m.missingSku,m.count);
  el('total').textContent=state.ready?nf.format(m.count):'—';
  el('qtyNote').textContent=m.missingQty?'* Có '+m.missingQty+' đơn thiếu số lượng':'Số lượng theo dòng sản phẩm';
  el('skuNote').textContent=m.missingSku?'* Có '+m.missingSku+' đơn thiếu SKU':'Số cặp đơn hàng – SKU';
  el('orderNote').textContent=el('orderScope').value==='placed'?'Bao gồm đơn hủy/hoàn; không gồm đơn đã xóa':state.ready?nf.format(m.bad)+' đơn hủy/hoàn không tính':'Không gồm đơn hủy, hoàn';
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
    const sub=document.createElement('span');sub.className='rank-sub';sub.textContent=(state.ready?nf.format(g.metrics.count)+' đơn hàng'+(g.channel==='Shopee'?'':' · '+g.channel):'Đang chờ dữ liệu')+' · '+(managerFor(g.key)||'Chưa phân loại');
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
      // Listings stay scoped to their selling shop: no cross-shop guesses.
      const identity=item.marketProduct||item.posProduct||'';
      const variant=item.marketVariant||item.posVariant||item.skuCode||item.model||'';
      const fingerprint=identity||variant?JSON.stringify([identity,variant]):item.name?JSON.stringify([item.name,item.model]):'unknown';
      const key=JSON.stringify([o.pos_shop,o.source_id,fingerprint]);
      if(!perOrder.has(key))perOrder.set(key,{name:item.name,model:item.model,sku:item.skuCode||item.sku||item.product||'',shop:cleanName(o.source)||o.pos_name,qty:0,known:0,missing:0});
      const p=perOrder.get(key);if(item.qty!==null){p.qty+=item.qty;p.known++}else p.missing++;
      if(!p.name&&item.name)p.name=item.name;
    }
    for(const [key,item] of perOrder){
      if(!products.has(key))products.set(key,{...item,qty:0,known:0,missing:0,orders:0});
      const p=products.get(key);p.qty+=item.qty;p.known+=item.known;p.missing+=item.missing;p.orders++;
      if(!p.name&&item.name)p.name=item.name;if(!p.sku&&item.sku)p.sku=item.sku;
    }
    for(const tag of o.tags||[]){if(!tags.has(tag))tags.set(tag,{tag,count:0,amount:0,known:0});const t=tags.get(tag);t.count++;if(validMoney(o)){t.amount+=o.amount;t.known++}}
  }
  return {products:[...products.values()].sort((a,b)=>Number(!!b.name)-Number(!!a.name)||b.qty-a.qty||b.orders-a.orders),tags:[...tags.values()].sort((a,b)=>b.count-a.count)};
}
const searchText=v=>String(v??'').toLocaleLowerCase('vi').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d');
function renderProducts(rows){
  if(state.tab!=='products')return;
  const {products,tags}=aggregateProducts(rows),q=searchText(el('productSearch').value.trim());
  const valid=rows.filter(eligible),missing=valid.filter(missingProductName).length;
  const named=products.filter(p=>p.name).length;
  el('productSummary').textContent=state.ready?dateCaption()+' · '+nf.format(named)+' dòng sản phẩm theo cửa hàng · '+nf.format(valid.length)+' đơn hợp lệ'+(missing?' · '+nf.format(missing)+' đơn thiếu thông tin SP':''):'Chưa có dữ liệu.';
  el('productNotes').textContent=[...new Set(state.productNotes)].join('\n');
  el('productNotes').hidden=!state.productNotes.length;
  const pending=state.orders.filter(o=>eligible(o)&&missingProductName(o)&&o.pos_id&&!state.productAttempted.has(JSON.stringify([o.pos_shop,o.pos_id]))).length;
  el('moreProducts').hidden=!pending;
  el('moreProducts').disabled=state.loading||state.connecting;
  el('moreProducts').textContent='Bổ sung chi tiết ('+nf.format(pending)+' đơn)';
  const visible=products.filter(p=>searchText([p.name,p.model,p.sku,p.shop].join(' ')).includes(q));
  el('productRows').replaceChildren();
  if(!visible.length)emptyRows('productRows',4,'Không có sản phẩm phù hợp hoặc API chưa trả dòng sản phẩm.');
  for(const p of visible){
    const tr=document.createElement('tr'),info=td(p.name||'Chưa xác định sản phẩm'),sub=document.createElement('small');
    sub.className='product-sku';sub.textContent=[p.model,p.sku?'Mã: '+p.sku:'Chưa có mã'].filter(Boolean).join(' · ');info.append(sub);
    tr.append(info,td(p.shop),td(p.known?nf.format(p.qty)+(p.missing?'*':''):'—','num'),td(nf.format(p.orders),'num'));el('productRows').append(tr)
  }
  el('tagRows').replaceChildren();
  if(!tags.length)emptyRows('tagRows',3,'Chưa có tag đơn hàng trong dữ liệu.');
  for(const t of tags){const tr=document.createElement('tr');tr.append(td(t.tag),td(nf.format(t.count),'num'),td(t.known?vnd(t.amount):'—','num'));el('tagRows').append(tr)}
}
async function moreProductDetails(){
  if(state.loading||state.connecting||!state.ready)return;
  state.loading=true;lockUI(true);el('moreProducts').disabled=true;
  state.productNotes=[];
  try{await enrichProducts(state.orders,state.productAttempted,state.productNotes);notice(dateCaption()+' · Đã bổ sung thông tin sản phẩm.');render()}
  catch(e){state.productNotes.push(e.message);render()}
  finally{state.loading=false;lockUI(false);renderProducts(selectedRows())}
}
function filteredOrders(){
  const q=el('search').value.trim().toLocaleLowerCase('vi');
  return selectedRows().filter(o=>!q||[o.id,o.pos_id,o.source,o.pos_name,o.status_name,...(o.items||[]).flatMap(i=>[i.name,i.model,i.skuCode])].some(s=>searchText(s).includes(searchText(q))));
}
function renderOrders(){
  const rows=filteredOrders(),pages=Math.max(1,Math.ceil(rows.length/25));state.page=Math.min(pages,Math.max(1,state.page));
  el('orderCount').textContent=nf.format(rows.length)+' đơn';el('pageText').textContent=state.page+' / '+pages;
  el('prev').disabled=state.page<=1;el('next').disabled=state.page>=pages;
  el('orderRows').replaceChildren();
  if(!rows.length){emptyRows('orderRows',6,'Không có đơn hàng');return}
  for(const o of rows.slice((state.page-1)*25,state.page*25)){
    const tr=document.createElement('tr'),cell=td(''),tag=document.createElement('span');
    tag.className='tag '+(o.canceled?'bad':o.returned?'orange':[3,16].includes(o.status)?'good':'');tag.textContent=o.status_name;cell.append(tag);
    const productCell=td('');
    if(!o.items?.length)productCell.textContent='Chưa có chi tiết SP';
    else for(const i of o.items){
      const line=document.createElement('div');line.textContent=[i.name||'Chưa rõ sản phẩm',i.model,i.qty===null?'SL chưa rõ':'× '+nf.format(i.qty),i.bonus?'(quà tặng)':''].filter(Boolean).join(' · ');productCell.append(line)
    }
    tr.append(td(o.id||o.pos_id||'—'),td(o.created.slice(0,16).replace('T',' ')),td(o.source),productCell,cell,td(o.amount===null?'—':o.currency==='VND'?vnd(o.amount):nf.format(o.amount)+' '+o.currency,'num'));el('orderRows').append(tr)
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
  if(autoLoad&&state.shops.length&&(tab==='products'||!state.range||r.start!==state.range.start||r.end!==state.range.end)){sync();return}
  if(state.ready)notice(dateCaption()+' · Đã tải '+state.stats.filter(s=>s.complete).length+'/'+state.shops.length+' POS.');
  render()
}
function lockUI(locked){
  for(const id of ['refresh','connectBtn','reportDate','start','end','reportMonth','openConnect','shopSelect','managerFilter','openManagers'])el(id).disabled=locked;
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
    state.productAttempted=new Set();state.productNotes=[];
    if(state.tab==='products')await enrichProducts(d.orders,state.productAttempted,state.productNotes);
    else for(const o of d.orders){
      const shop=connections.get(o.pos_shop),cached=shop&&o.item_revision&&orderDetailCache.get(JSON.stringify([cacheKey(shop),o.pos_id,o.item_revision]));
      if(missingProductName(o)&&cached)o.items=cached.map(i=>({...i}));
    }
    state.orders=d.orders;state.range=r;state.stats=d.stats;state.shops=d.shops;state.ready=d.stats.some(s=>s.pages>0);state.page=1;state.syncedAt=d.synced_at;
    const missing=d.orders.filter(o=>eligible(o)&&o.amount===null).length,fallback=d.orders.filter(o=>eligible(o)&&o.basis==='buyer_paid_amount').length,notVND=d.orders.filter(o=>eligible(o)&&o.currency!=='VND').length,unknown=d.orders.filter(o=>o.channel==='Chưa rõ'||o.source_id==='unknown_shopee').length;
    const warnings=[...d.warnings,...state.configWarnings,...state.warnings];
    if(missing)warnings.push(missing+' đơn thiếu giá hoặc thông tin giảm giá; không cộng vào doanh số.');
    if(fallback)warnings.push(fallback+' đơn dùng buyer_paid_amount thay total_price.');
    if(notVND)warnings.push(notVND+' đơn không phải VND, chưa cộng vào GMV.');
    if(unknown)warnings.push(unknown+' đơn chưa xác định rõ nguồn/shop. Không tự gán vào cửa hàng khác.');
    el('warnings').hidden=!warnings.length;el('warnings').textContent=warnings.join('\n');state.warnings=[];
    const complete=d.stats.filter(s=>s.complete).length;
    notice(dateCaption(r)+' · Đã tải '+complete+'/'+state.shops.length+' POS · '+nf.format(d.orders.length)+' đơn.',complete===state.shops.length?'success':'error');
    renderConnections();render()
  }catch(e){notice(e.message+(priorRange?' · Tiếp tục hiển thị dữ liệu '+dateCaption(priorRange):''),'error')}
  finally{state.loading=false;lockUI(false);el('refresh').textContent='Xem số liệu';renderProducts(selectedRows())}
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
el('orderScope').addEventListener('change',()=>{state.page=1;render()});
el('managerFilter').addEventListener('change',()=>{state.page=1;el('shopSelect').value='ALL';render()});
el('openManagers').addEventListener('click',()=>{renderManagerSettings();if(!el('managerDialog').open)el('managerDialog').showModal()});
el('closeManagers').addEventListener('click',()=>el('managerDialog').close());
el('doneManagers').addEventListener('click',()=>el('managerDialog').close());
el('managerSearch').addEventListener('input',renderManagerSettings);
el('exportManagers').addEventListener('click',exportManagerAssignments);
el('useSharedManagers').addEventListener('click',()=>{
  if(!window.confirm('Xóa phân loại lưu trên trình duyệt này và dùng phân loại từ file phanloai.js đang tải?'))return;
  try{localStorage.removeItem(MANAGER_STORAGE);localAssignments=Object.create(null);managerStorageWorks=true;
    el('managerMessage').textContent='Đã dùng phân loại từ file phanloai.js trên trang.';
    state.page=1;render();renderManagerSettings()
  }catch{el('managerMessage').textContent='Không thể xóa cấu hình lưu trên trình duyệt.'}
});
el('sortShop').addEventListener('change',()=>renderRanking(getGroups()));
el('shopSearch').addEventListener('input',()=>renderRanking(getGroups()));
el('productSearch').addEventListener('input',()=>renderProducts(selectedRows()));
el('moreProducts').addEventListener('click',moreProductDetails);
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

