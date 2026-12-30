export const normalize = value => String(value || '').trim().toLowerCase();
export function senders(value) {
  return new Set(String(value || '').split(',').map(normalize).filter(Boolean));
}
export function matchesSender(addresses, allow) {
  return addresses.length === 1 && allow.has(normalize(addresses[0].address));
}
export function historyIds(records) {
  return [...new Set(records.flatMap(record => (record.messagesAdded || []).map(item => item.message?.id)).filter(Boolean))];
}
export function formatSlack({from, subject, date, text, id, attachments}) {
  const safe = value => String(value || '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const body = safe(text || '(No plain-text body)');
  const cut = Array.from(body).length > 32000;
  const names = (attachments || []).map(a => safe(a.filename || 'Unnamed attachment')).join(', ').slice(0, 1000);
  return [
    'New Gmail message',
    'From: ' + safe(from).slice(0, 250),
    'Subject: ' + safe(subject || '(No subject)').slice(0, 500),
    'Date: ' + safe(date),
    '',
    cut ? Array.from(body).slice(0, 32000).join('') + '\n[Body truncated; open Gmail for the rest.]' : body,
    names ? '\nAttachments (not uploaded): ' + names : '',
    '\nOpen in Gmail: https://mail.google.com/mail/u/0/#all/' + encodeURIComponent(id)
  ].join('\n');
}
