import { createHash } from "node:crypto";
const STORE = "selani-main";
const sha = (value) => createHash("sha256").update(value).digest("hex");
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function invalid() { throw new TypeError("Invalid credit snapshot."); }
function integer(value, min = 0, max = Number.MAX_SAFE_INTEGER) { if (!Number.isSafeInteger(value) || value < min || value > max) invalid(); return value; }
function string(value, max) { if (typeof value !== "string" || !value.trim() || value.length > max) invalid(); return value; }
function timestamp(value) { if(typeof value!=="string" || !/^20\d{2}-/.test(value) || value.length>35 || !Number.isFinite(Date.parse(value))) invalid(); return new Date(value).toISOString(); }
function calendar(value) {
  if (typeof value !== "string" || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) invalid();
  const parsed = new Date(value + "T00:00:00Z");
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10) !== value) invalid();
  return value;
}
export function parseCredit(input) {
  if (!input || !UUID.test(input.clientId || "")) invalid();
  if (!["Dine-in","Takeaway","Delivery"].includes(input.orderType) || !Array.isArray(input.items) || !input.items.length || input.items.length>100) invalid();
  calendar(input.orderDate);
  const dailyNumber=integer(input.dailyNumber,1);
  if (input.orderNumber !== input.orderDate.replaceAll("-","")+"-"+String(dailyNumber).padStart(5,"0")) invalid();
  const items=input.items.map((item)=>({name:string(item.name,160),variantLabel:typeof item.variantLabel==='string'&&item.variantLabel.length<=80?item.variantLabel:invalid(),priceCents:integer(item.priceCents,1,100000000),quantity:integer(item.quantity,1,999)}));
  const totalCents=integer(input.totalCents,1);
  if (items.reduce((sum,item)=>sum+item.priceCents*item.quantity,0)!==totalCents) invalid();
  if (!/^\+\d{8,15}$/.test(input.customerPhone || "")) invalid();
  if(input.dueDate != null) calendar(input.dueDate);
  if (!Array.isArray(input.payments)||input.payments.length>500) invalid();
  const payments=input.payments.map((p)=>{
    if(!UUID.test(p.clientId||'')||!["cash","card"].includes(p.method))invalid();
    const value={clientId:p.clientId,method:p.method,amountCents:integer(p.amountCents,1),tenderedCents:integer(p.tenderedCents),changeCents:integer(p.changeCents),paidAt:timestamp(p.paidAt)};
    if(value.tenderedCents-value.changeCents!==value.amountCents||(value.method==='card'&&value.changeCents!==0))invalid();
    return value;
  });
  if(new Set(payments.map(p=>p.clientId)).size!==payments.length||input.revision!==payments.length+1)invalid();
  const receivedCents=payments.reduce((sum,p)=>sum+p.amountCents,0);
  if(!Number.isSafeInteger(receivedCents)||receivedCents>totalCents)invalid();
  const invoice={clientId:input.clientId,orderId:integer(input.orderId,1),orderType:input.orderType,orderDate:input.orderDate,dailyNumber,orderNumber:input.orderNumber,totalCents,
    issuedAt:timestamp(input.issuedAt),customerName:string(input.customerName,160),customerPhone:input.customerPhone,dueDate:input.dueDate||null,items};
  return {...invoice,kind:'credit',revision:input.revision,payments,receivedCents,balanceCents:totalCents-receivedCents,
    invoiceFingerprint:sha(JSON.stringify(invoice)),fingerprint:sha(JSON.stringify({invoice,payments}))};
}
export async function saveCredits(db, credits, session) {
  const acknowledgements=[];
  for(const credit of credits){
    const previous=await db.collection('sales').findOne({storeId:STORE,clientId:credit.clientId},{session});
    if(previous){
      if(previous.kind!=='credit'||previous.invoiceFingerprint!==credit.invoiceFingerprint)throw Object.assign(new Error('Credit invoice conflict.'),{code:11000});
      const common=Math.min(previous.payments.length,credit.payments.length);
      if(JSON.stringify(previous.payments.slice(0,common))!==JSON.stringify(credit.payments.slice(0,common)))throw Object.assign(new Error('Credit payment history conflict.'),{code:11000});
      if(credit.revision===previous.revision&&credit.fingerprint!==previous.fingerprint)throw Object.assign(new Error('Credit snapshot conflict.'),{code:11000});
      if(credit.revision>previous.revision){
        await db.collection('sales').updateOne({storeId:STORE,clientId:credit.clientId,kind:'credit',revision:previous.revision},{$set:{...credit,syncedAt:new Date()}},{session});
      }
    }else{
      await db.collection('sales').insertOne({...credit,storeId:STORE,syncedAt:new Date()},{session});
    }
    acknowledgements.push({clientId:credit.clientId,revision:credit.revision,cloudRevision:Math.max(credit.revision,previous?.revision||0)});
  }
  return acknowledgements;
}

export async function creditReport(db, options) {
  const from=options.from,to=options.to;
  const start=new Date(from+'T00:00:00+05:30');
  const end=new Date(new Date(to+'T00:00:00+05:30').getTime()+86400000);
  const base={storeId:STORE,kind:'credit'};
  const [issued]=await db.collection('sales').aggregate([
    {$match:{...base,issuedAt:{$gte:start.toISOString(),$lt:end.toISOString()}}},
    {$group:{_id:null,count:{$sum:1},totalCents:{$sum:'$totalCents'}}},
  ]).toArray();
  const [collections]=await db.collection('sales').aggregate([
    {$match:base},{$unwind:'$payments'},{$match:{'payments.paidAt':{$gte:start.toISOString(),$lt:end.toISOString()}}},
    {$group:{_id:null,count:{$sum:1},totalCents:{$sum:'$payments.amountCents'},cashCents:{$sum:{$cond:[{$eq:['$payments.method','cash']},'$payments.amountCents',0]}},cardCents:{$sum:{$cond:[{$eq:['$payments.method','card']},'$payments.amountCents',0]}}}},
  ]).toArray();
  const [outstanding]=await db.collection('sales').aggregate([
    {$match:{...base,balanceCents:{$gt:0}}},{$group:{_id:null,count:{$sum:1},totalCents:{$sum:'$balanceCents'}}},
  ]).toArray();
  const page=options.page||1,status=options.status||'outstanding';
  const query={...base};
  if(status==='outstanding')query.balanceCents={$gt:0};
  if(status==='settled')query.balanceCents=0;
  const search=typeof options.search==='string'?options.search.trim().slice(0,100):'';
  if(search){const escaped=search.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');query.$or=[{customerName:{$regex:escaped,$options:'i'}},{customerPhone:{$regex:escaped}}];}
  const rows=options.summaryOnly ? [] : await db.collection('sales').find(query,{projection:{_id:0,clientId:1,orderId:1,orderNumber:1,orderDate:1,dailyNumber:1,customerName:1,customerPhone:1,totalCents:1,receivedCents:1,balanceCents:1,issuedAt:1,dueDate:1,payments:1}}).sort({issuedAt:-1,clientId:1}).skip((page-1)*20).limit(21).toArray();
  return {from,to,page,issued:issued||{count:0,totalCents:0},collections:collections||{count:0,totalCents:0,cashCents:0,cardCents:0},outstanding:outstanding||{count:0,totalCents:0},orders:rows.slice(0,20),hasMore:rows.length>20};
}
