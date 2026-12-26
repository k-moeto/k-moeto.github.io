import { escape, sealed } from './projects.mjs';

export function invitation(origin, key, request) {
  const deadline = new Date(Date.parse(request.approved_at) + 3 * 3600000).toLocaleString('ja-JP', {timeZone:'Asia/Tokyo'});
  return '入室期限は '+deadline+'（日本時間）です。入室したブラウザで24時間閲覧できます。\n\n'+origin+'/projects/enter?token='+sealed(key,'invite',request.id);
}

export function decisionLinks(domain, token) {
  return ['許可','拒否'].map(decision => {
    const subject = 'Projects '+decision+' '+token;
    return {decision, href:'mailto:projects@'+domain+'?subject='+encodeURIComponent(subject)};
  });
}

export function sendRequestNotification(config, send, applicant, token, digest) {
  const {notifyTo, origin, owner, domain, webhookSecret} = config;
  const subject = 'Projects 閲覧申請';
  const approve = origin+'/projects/approve?token='+token;
  if (notifyTo) {
    // The intermediary must confirm with the owner before following either link.
    const deny = origin+'/projects/deny?token='+token;
    const note = '承認・拒否はオーナーに確認してから処理してください。拒否した場合は申請者へ通知されません。';
    const text = [applicant, note, '許可：'+approve, '拒否：'+deny].join('\n\n');
    const html = '<p>'+escape(applicant)+'</p><p>'+escape(note)+'</p><p><a href="'+escape(approve)+
      '">許可</a>　／　<a href="'+escape(deny)+'">拒否</a></p>';
    return send(notifyTo, subject, text, digest, html);
  }
  if (domain && webhookSecret) {
    const links = decisionLinks(domain, token);
    const note = '許可または拒否を選び、作成されたメールをそのまま送信してください。';
    const text = [applicant, note, ...links.map(link => link.decision+'：'+link.href)].join('\n\n');
    const html = '<p>'+escape(applicant)+'</p><p>'+note+'</p>'+
      links.map(link => '<a href="'+escape(link.href)+'">'+link.decision+'</a>').join('　／　');
    return send(owner, subject, text, digest, html);
  }
  return send(owner, subject, applicant+'\n\n'+approve, digest);
}
