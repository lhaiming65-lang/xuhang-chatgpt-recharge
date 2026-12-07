import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
test("Six-language catalog covers navigation and financial actions without missing variants",()=>{
 const sandbox={window:{}};vm.runInNewContext(readFileSync(new URL("../public/translations.js",import.meta.url),"utf8"),sandbox);
 const catalog=sandbox.window.XuhangTranslations;
 for(const key of ["数据分析","订单管理","供应商管理","系统设置","订单授权","结算配置","保存单价","登记已付款","界面语言"])assert(catalog[key],key);
 for(const [key,values]of Object.entries(catalog)){assert.equal(values.length,5,key);assert(values.every(value=>typeof value==="string"&&value.trim()),key);}
 for(const name of ["admin","supplier","index"]){const html=readFileSync(new URL("../public/"+name+".html",import.meta.url),"utf8");assert(html.includes('/translations.js'));assert(html.includes('/i18n.js'));}
});

test("Long disclosures and dynamic messages translate in every language",()=>{
 const sandbox={window:{},localStorage:{getItem:()=>null}};
 vm.createContext(sandbox);vm.runInContext(readFileSync(new URL("../public/translations.js",import.meta.url),"utf8"),sandbox);
 const source=readFileSync(new URL("../public/i18n.js",import.meta.url),"utf8");
 vm.runInContext(source.slice(source.indexOf('const languages='),source.indexOf('function apply')),sandbox);
 for(const code of ['en','vi','es','pt','ja']){
 vm.runInContext('language='+JSON.stringify(code),sandbox);
 for(const text of ['填写卡密与登录信息，核对账号后提交充值订单。','请先复制保存。离开页面后将无法再次查看完整卡密。','每 15 秒同步订单','Session 充值 / ChatGPT Plus 单笔结算价（元）']){
 const translated=vm.runInContext('translate('+JSON.stringify(text)+')',sandbox);assert.notEqual(translated,text);if(code!=="ja")assert(!/[\u4e00-\u9fff]/.test(translated),translated);
 }
 }
 vm.runInContext('language="zh-CN"',sandbox);assert.equal(vm.runInContext('translate("填写卡密与登录信息，核对账号后提交充值订单。")',sandbox),'填写卡密与登录信息，核对账号后提交充值订单。');
});
