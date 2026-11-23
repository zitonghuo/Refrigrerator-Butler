'use strict';
// Counts come only from unique detector IDs, never from a model's numeric guess.
function applyCounts(rows, raw, objectCount){
 const items=Array.isArray(raw?.candidates)?raw.candidates:[];
 const owners=new Map();
 for(const item of items){
  if(typeof item?.name!=='string'||!Array.isArray(item.ids))continue;
  for(const id of new Set(item.ids)){
   if(!Number.isInteger(id)||id<1||id>objectCount)continue;
   if(!owners.has(id))owners.set(id,item.name.trim());
   else if(owners.get(id)!==item.name.trim())owners.set(id,null);
  }
 }
 return rows.map(row=>{
  const ids=[...owners].filter(([,name])=>name===row.name).map(([id])=>id);
  if(!ids.length)return {...row,countNote:'数量待填写：未获得可核对的检测目标'};
  const countable=/苹果|梨|橙|橘|柑|柠檬|番茄|西红柿|土豆|马铃薯|鸡蛋|鸭蛋|鹅蛋|桃|猕猴桃|牛油果|芒果|茄子|黄瓜|胡萝卜|玉米/.test(row.name);
  return {...row,detectedCount:ids.length,countNote:'检测到 '+ids.length+' 个可见目标，请核对遮挡和漏检',
   quantity:countable?ids.length:null,unit:countable?(/黄瓜|胡萝卜|玉米/.test(row.name)?'根':'个'):row.unit};
 });
}
module.exports={applyCounts};
