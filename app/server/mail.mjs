// Email notifications. Changes write to the outbox in their own transaction; a worker delivers later and
// checks, at send time, that the recipient still has access and still wants this kind of email.
import {randomUUID} from 'node:crypto'

export const origin='https://ctis.trialagents.com'
// Personal switches (Settings → Notifications), with their defaults. "share" is not a switch: people must learn they were given access.
export const mailTypes=[
  // No email for every saved draft: only when a document needs you (finding), someone writes to you, or a final is ready.
  ['finding','Action needed','When a document in your project needs your input: the assistant opened a finding on it.',true],
  ['comment','Comment or mention','When someone comments on your project or mentions you.',true],
  ['invite','Shared item opened','When someone opens what you shared with them for the first time.',true],
  ['approval','Ready for your approval','When the last step of a document in your project is done.',true],
  ['source','Source changed','When a newer version of a recorded source is registered.',false]
]
// A kind no longer sent (the former "draft" email) is not delivered, even if it is still queued.
export const wants=(prefs,category)=>{
  if(category==='share')return true
  const type=mailTypes.find(t=>t[0]===category)
  return !!type&&(prefs?.[category]??type[3])
}
export const link=(project,deliverable)=>origin+'/'+(project?'?project='+project+(deliverable?'&deliverable='+encodeURIComponent(deliverable):''):'')

// enqueue(q, {owner, project, recipient, category, subject, message, link, dedupe, delay})
export async function enqueue(q,m){
  if(!m.recipient)return
  await q(`INSERT INTO ctis.mail(id,owner_id,project_id,recipient,category,subject,message,link,dedupe,due_at)
    VALUES($1,$2,$3,lower($4),$5,$6,$7,$8,$9,now()+($10||' seconds')::interval) ON CONFLICT(dedupe) DO NOTHING`,
    [randomUUID(),m.owner,m.project??null,m.recipient,m.category,m.subject.slice(0,200),m.message.slice(0,4000),m.link??'',m.dedupe,String(m.delay??0)])
}

// Can this recipient still see the project? The owner always; others through an active grant while the owner's Team plan is active.
async function stillAllowed(q,job){
  if(!job.project_id)return true
  const [p]=await q('SELECT p.owner_id,a.email,a.plan,a.paid_until FROM ctis.project p JOIN ctis.account a ON a.user_id=p.owner_id WHERE p.id=$1 AND p.archived_at IS NULL',[job.project_id])
  if(!p)return false
  if(p.email.toLowerCase()===job.recipient)return true
  const team=p.plan==='team'&&(!p.paid_until||new Date(p.paid_until)>new Date())
  if(!team)return false
  return (await q('SELECT 1 FROM ctis.share_grant WHERE project_id=$1 AND lower(grantee_email)=$2 AND revoked_at IS NULL',[job.project_id,job.recipient])).length>0
}

// send(job) delivers one email (the shared service's mail provider, with job.id as idempotency key).
export async function deliverMail(db,send,limit=25){
  let sent=0
  for(let i=0;i<limit;i++){
    const found=await db.transaction(async q=>{
      const [job]=await q(`SELECT * FROM ctis.mail WHERE sent_at IS NULL AND due_at<=now() ORDER BY due_at,created_at LIMIT 1 FOR UPDATE SKIP LOCKED`)
      if(!job)return false
      const [account]=await q('SELECT preferences FROM ctis.account WHERE lower(email)=$1',[job.recipient])
      if(!wants(account?.preferences,job.category)||!await stillAllowed(q,job)){await q('DELETE FROM ctis.mail WHERE id=$1',[job.id]);return true}
      try{await send(job);sent++;await q("UPDATE ctis.mail SET sent_at=now(),message='' WHERE id=$1",[job.id])}
      catch{await q("UPDATE ctis.mail SET attempts=attempts+1,due_at=now()+least(3600,30*(attempts+1))*interval '1 second' WHERE id=$1",[job.id])}
      return true
    })
    if(!found)break
  }
  return sent
}

// The email as sent: the plain text and a simple HTML version of the same message. The message is plain text: its first
// paragraph leads, lines starting with "• " form a list, and the link becomes the button.
const H=t=>String(t??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
export const settingsLink=origin+'/?tab=settings&section=Notifications'
export function renderMail(job){
  const footer='You get this email from TrialAgents CTIS. Choose which emails you get in Settings → Notifications: '+settingsLink
  const text=job.message+(job.link?'\n\nOpen in TrialAgents CTIS: '+job.link:'')+'\n\n'+footer
  const blocks=String(job.message).split(/\n{2,}/).map(part=>{
    const lines=part.split('\n'),items=lines.filter(l=>l.startsWith('• ')),rest=lines.filter(l=>!l.startsWith('• '))
    return (rest.length?'<p style="margin:0 0 14px">'+rest.map(H).join('<br>')+'</p>':'')
      +(items.length?'<ul style="margin:0 0 16px;padding-left:20px">'+items.map(l=>'<li style="margin:0 0 6px">'+H(l.slice(2))+'</li>').join('')+'</ul>':'')
  }).join('')
  const html='<!doctype html><html><body style="margin:0;background:#f4f6f4;font-family:Inter,Segoe UI,Helvetica,Arial,sans-serif;color:#1c2922">'
    +'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6f4;padding:24px 12px"><tr><td align="center">'
    +'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #dfe6e0;border-radius:12px">'
    +'<tr><td style="padding:18px 24px;border-bottom:1px solid #e8ede9;font-weight:600;font-size:14px;color:#175c3e">TrialAgents CTIS</td></tr>'
    +'<tr><td style="padding:22px 24px 8px"><h1 style="margin:0 0 14px;font-size:19px;line-height:1.35;font-weight:600">'+H(job.subject)+'</h1>'
    +'<div style="font-size:15px;line-height:1.55">'+blocks+'</div>'
    +(job.link?'<p style="margin:6px 0 22px"><a href="'+H(job.link)+'" style="display:inline-block;background:#175c3e;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:10px 18px;border-radius:8px">Open in TrialAgents CTIS</a></p>':'')
    +'</td></tr><tr><td style="padding:14px 24px;border-top:1px solid #e8ede9;font-size:12px;line-height:1.5;color:#6b7a70">You get this email from TrialAgents CTIS. '
    +'<a href="'+settingsLink+'" style="color:#6b7a70">Choose which emails you get</a>.</td></tr></table></td></tr></table></body></html>'
  return {subject:job.subject,text,html}
}
