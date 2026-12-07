import {test} from "node:test";
import assert from "node:assert/strict";
import {openDatabase} from "../scripts/sqlite.mjs";
import {analytics} from "../server/analytics.mjs";
test("analytics validates dates and aggregates Beijing date boundaries",async()=>{
 const db=openDatabase(":memory:");try{
 assert.equal(await analytics(db,{start:"2026-02-30",end:"2026-03-01"}),null);
 assert.equal(await analytics(db,{start:"2026-01-01",end:"2028-01-01"}),null);
 await db.prepare("INSERT INTO vouchers(code_hash,plan,issued_at,recharge_method,order_id,account_email,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)").bind("test1","ChatGPT Plus","2026-12-06T15:00:00.000Z","session","GPT-1","test@example.com","pending","2026-12-06T16:00:00.000Z","2026-12-06T16:00:00.000Z").run();
 const previous=await analytics(db,{start:"2026-12-06",end:"2026-12-06"});assert.equal(previous.orders.total,0);
 const today=await analytics(db,{start:"2026-12-07",end:"2026-12-07"});assert.equal(today.orders.total,1);assert.equal(today.orders.pending,1);assert.equal(today.trend[0].day,"2026-12-07");assert.equal(today.inventory[0].used,1);assert.equal(today.finance.earned,0);assert.equal(today.alerts.queue,1);
 }finally{db.close();}
});

test("Profit snapshots preserve historical prices and exclude incomplete pricing",async()=>{
 const db=openDatabase(":memory:");try{
 await db.prepare("INSERT INTO product_pricing(order_type,sale_cents,extra_cost_cents) VALUES(?,?,?)").bind("session:ChatGPT Plus",20000,15000).run();
 const now=new Date().toISOString(),day=new Date(Date.now()+28800000).toISOString().slice(0,10);
 await db.prepare("INSERT INTO vouchers(code_hash,plan,issued_at,recharge_method,order_id,account_email,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)").bind("profit-test","ChatGPT Plus",now,"session","GPT-PROFIT","test@example.com","pending",now,now).run();
 await db.prepare("UPDATE vouchers SET status='completed' WHERE order_id=?").bind("GPT-PROFIT").run();
 let result=await analytics(db,{start:day,end:day});assert.equal(result.todayProfit.profit,5000);assert.equal(result.todayProfit.cost,15000);assert.equal(result.todayProfit.unpriced,0);
 await db.prepare("UPDATE product_pricing SET sale_cents=1").run();
 result=await analytics(db,{start:day,end:day});assert.equal(result.todayProfit.profit,5000);
 }finally{db.close();}
});

test("USD and CNY profits remain separate and currency snapshots survive repricing",async()=>{
 const db=openDatabase(":memory:");try{
 const now=new Date().toISOString(),day=new Date(Date.now()+28800000).toISOString().slice(0,10);
 await db.prepare("INSERT INTO product_pricing(order_type,sale_cents,extra_cost_cents,currency) VALUES(?,?,?,?)").bind("account:ChatGPT Pro",2500,1500,"USD").run();
 await db.prepare("INSERT INTO vouchers(code_hash,plan,issued_at,recharge_method,order_id,account_email,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)").bind("usd-test","ChatGPT Pro",now,"account","GPT-USD","test@example.com","pending",now,now).run();
 await db.prepare("UPDATE vouchers SET status='completed' WHERE order_id=?").bind("GPT-USD").run();
 const usd=await analytics(db,{start:day,end:day,currency:"USD"}),cny=await analytics(db,{start:day,end:day,currency:"CNY"});
 assert.equal(usd.todayProfit.profit,1000);assert.equal(usd.todayProfit.revenue,2500);assert.equal(cny.todayProfit.profit,0);
 await db.prepare("UPDATE product_pricing SET currency='CNY',sale_cents=1").run();
 assert.equal((await analytics(db,{start:day,end:day,currency:"USD"})).todayProfit.profit,1000);
 assert.equal(await analytics(db,{start:day,end:day,currency:"EUR"}),null);
 }finally{db.close();}
});
