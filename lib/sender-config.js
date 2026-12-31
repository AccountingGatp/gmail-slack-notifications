import {normalize,senders,validSenders} from './core.js';
export const SENDER_PREFIX='SLACK_SENDER_';
export const MAX_SENDERS=25;
function error(message,status=400){return Object.assign(new Error(message),{status});}
export function parseSenderInput(value){
  if(typeof value!=='string'||value.length>6500)throw error('Enter sender email addresses separated by commas or new lines.');
  const allow=senders(value.replace(/[\n;]+/g,','));
  if(allow.size>MAX_SENDERS)throw error('Enter up to '+MAX_SENDERS+' sender addresses.');
  if(allow.size&&(!validSenders(allow)||[...allow].some(email=>email.length>200)))throw error('Enter valid sender email addresses only.');
  return allow;
}
export function senderLabels(labels){
  return (labels||[]).filter(label=>label.type==='user'&&label.name.startsWith(SENDER_PREFIX)).flatMap(label=>{
    const address=normalize(label.name.slice(SENDER_PREFIX.length));
    return validSenders(new Set([address]))?[{...label,address}]:[];
  });
}
export async function loadSenders(gmail){
  const result=await gmail('labels');
  return new Set(senderLabels(result.labels).map(label=>label.address));
}
export async function persistSenders(gmail,value){
  const desired=parseSenderInput(value);
  const result=await gmail('labels');
  const existing=senderLabels(result.labels);
  // Remove only app-managed labels; never modify tracking or other Gmail labels.
  // Remove revoked addresses before adding new ones so the old allowlist isn't
  // unintentionally broadened during a multi-step save.
  for(const label of existing){
    if(!desired.has(label.address)){
      try{await gmail('labels/'+encodeURIComponent(label.id),null,null,'DELETE');}
      catch(e){if(e.status!==404)throw e;}
    }
  }
  const present=new Set(existing.filter(label=>desired.has(label.address)).map(label=>label.address));
  for(const address of desired){
    if(present.has(address))continue;
    try{await gmail('labels',null,{name:SENDER_PREFIX+address,labelListVisibility:'labelHide',messageListVisibility:'hide'});}
    catch(e){if(e.status!==409)throw e;}
  }
  const saved=await loadSenders(gmail);
  if(saved.size!==desired.size||[...desired].some(address=>!saved.has(address)))throw error('Sender settings changed during saving. Refresh and try again.',503);
  return [...saved].sort();
}
