import { sealed } from './projects.mjs';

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
