export const normalize = value => String(value || '').trim().toLowerCase();
export function senders(value) {
  return new Set(String(value || '').split(',').map(normalize).filter(Boolean));
}
export function matchesSender(addresses, allow) {
  return addresses.length === 1 && allow.has(normalize(addresses[0].address));
}
export const FORWARDED_LABEL = 'SLACK_FORWARDED';
export function forwardingStart(value) {
  // Require an explicit time zone so setup is independent of server locale.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(String(value || ''))) return NaN;
  return Date.parse(value);
}
export function validSenders(allow) {
  return allow.size > 0 && [...allow].every(email => /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email));
}
export function gmailQuery(allow, cutoff) {
  if (!validSenders(allow) || !Number.isFinite(cutoff)) throw new Error('Invalid sender or start date');
  const from = [...allow].map(email => 'from:' + email).join(' ');
  return '{' + from + '} after:' + (Math.floor(cutoff / 1000) - 1) + ' -label:' + FORWARDED_LABEL + ' -in:sent -in:drafts';
}
export function shouldForward(metadata, cutoff, labelId) {
  const labels = metadata.labelIds || [];
  return Number.isFinite(Number(metadata.internalDate)) && Number(metadata.internalDate) >= cutoff &&
    !labels.some(label => [labelId, 'SENT', 'DRAFT', 'SPAM', 'TRASH'].includes(label));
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

export function validChannelId(value) { return /^[CG][A-Z0-9]{8,31}$/.test(String(value||'')); }
