import { z } from 'zod';
import { name,sheetImage } from './domain.js';
import { answers } from './scans.js';
import { allow,internal,trace,equal,type App } from './http.js';
import { db,tx,check,digest } from './store.js';
import { departmentMac } from './results.js';
const settings=z.object({timeout:z.boolean(),callbackCopies:z.number().int().min(0).max(5),queryPending:z.boolean(),smsDropPercent:z.number().min(0).max(100),waDelaySeconds:z.number().min(0).max(120),departmentDown:z.boolean()}).partial().strict();
const options=async(exam:string)=>(await db.query('SELECT options FROM settings WHERE exam=$1',[exam])).rows[0]?.options||{};
export function simulator(app:App){
  app.put('/exams/:exam/options',async(r,s)=>{allow(r,'admin');const value=settings.parse(r.body);await db.query('INSERT INTO settings VALUES($1,$2) ON CONFLICT(exam) DO UPDATE SET options=settings.options||excluded.options',[r.params.exam,JSON.stringify(value)]);s.sendStatus(204);});
  app.put('/gateway/:ref',async(r,s)=>{allow(r,'internal');const ref=r.params.ref,exam=ref.split('.')[0],amount=z.number().int().positive().parse(r.body.amount);const o=await options(exam);
    const row=await db.query('INSERT INTO payments(ref,amount) VALUES($1,$2) ON CONFLICT(ref) DO UPDATE SET amount=excluded.amount WHERE payments.amount=excluded.amount RETURNING ref',[ref,amount]);check(row.rowCount,409,'Payment amount conflict');
    if(o.timeout)return s.status(504).json({error:'Gateway timed out after debit'});
    for(let i=0;i<(o.callbackCopies??1);i++)await callback(ref,amount,trace(r));s.json({ref,status:'success'});});
  app.get('/gateway/:ref',async(r,s)=>{allow(r,'admin','internal');const row=(await db.query('SELECT * FROM payments WHERE ref=$1',[r.params.ref])).rows[0];check(row,404,'Unknown payment');
    s.json({...row,status:(await options(r.params.ref.split('.')[0])).queryPending?'pending':'success'});});
  app.post('/gateway/:ref/replay',async(r,s)=>{allow(r,'admin');const row=(await db.query('SELECT * FROM payments WHERE ref=$1',[r.params.ref])).rows[0];check(row,404,'Unknown payment');await callback(row.ref,row.amount,trace(r));s.sendStatus(204);});
  app.put('/gateway/:ref/refund',async(r,s)=>{allow(r,'internal');const credited=await db.query('UPDATE payments SET refunded=true WHERE ref=$1 RETURNING amount',[r.params.ref]);check(credited.rowCount,404,'Unknown payment');s.json({refunded:true});});
  app.post('/hub/generate',(r,s)=>{allow(r,'admin','hub');const data=sheetImage(answers.parse(r.body.answers));s.json({data:data.toString('base64'),hash:digest(data)});});
  app.put('/vendors/:channel',async(r,s)=>{allow(r,'internal');const channel=z.enum(['sms','whatsapp']).parse(r.params.channel);const {exam,key}=z.object({exam:name,key:z.string().max(256)}).parse(r.body);
    const o=await options(exam),k=channel+'/'+key;const result=await tx(async c=>{
      const old=await c.query('SELECT 1 FROM messages WHERE k=$1',[k]);if(old.rowCount)return {accepted:true};
      if(channel==='sms'){const q=await c.query("INSERT INTO throttles VALUES(floor(extract(epoch from clock_timestamp()))::bigint,1) ON CONFLICT(second) DO UPDATE SET used=throttles.used+1 WHERE throttles.used<100 RETURNING used");if(!q.rowCount)return {limited:true};}
      const delivered=channel==='whatsapp'||parseInt(digest(key).slice(0,8),16)%100>=(o.smsDropPercent??2);
      const delay=channel==='whatsapp'?(o.waDelaySeconds??0):0;
      await c.query('INSERT INTO messages(k,channel,delivered,receipt_at) VALUES($1,$2,$3,now()+make_interval(secs=>$4)) ON CONFLICT DO NOTHING',[k,channel,delivered,delay]);return {accepted:true};});s.json(result);});
  app.get('/receipts/:channel',async(r,s)=>{allow(r,'internal');const q=await db.query('SELECT delivered AND receipt_at<=now() AS delivered FROM messages WHERE k=$1',[r.params.channel+'/'+r.query.key]);s.json({delivered:q.rows[0]?.delivered??false});});
  app.post('/departments/:dept',async(r,s)=>{const body=JSON.stringify(r.body),dept=name.parse(r.params.dept);
    check(equal(r.get('X-Signature')||'',departmentMac(dept,body))&&r.body.department===dept,401,'Invalid department signature');
    if((await options(r.body.exam)).departmentDown)return s.sendStatus(503);
    await db.query("INSERT INTO messages(k,channel,delivered) VALUES($1,'department',true) ON CONFLICT DO NOTHING",[[dept,r.body.exam,r.body.revision].join('/')]);s.sendStatus(204);});
}
async function callback(ref:string,amount:number,traceId:string){
  await internal(process.env.REGISTRY_URL+'/gateway/callback','POST',{ref,amount,status:'success'},traceId);
}

