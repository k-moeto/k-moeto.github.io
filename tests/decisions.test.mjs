import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import standardwebhooks from 'standardwebhooks';
import handler from '../api/project-decisions.mjs';
import {decisionLinks} from '../server/decision-mail.mjs';

test('signed decision emails approve or reject only the matching pending request',async t=>{
  const secret='whsec_'+Buffer.alloc(32,4).toString('base64');
  Object.assign(process.env,{RESEND_WEBHOOK_SECRET:secret,PROJECTS_OWNER:'owner@example.com',PROJECTS_INBOUND_DOMAIN:'demo.resend.app',PROJECTS_SECRET:'test',PROJECTS_ORIGIN:'https://example.com',SUPABASE_URL:'https://db.example'});
  const token='A'.repeat(43);
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    calls.push([url,opts]);
    return Response.json(url.includes('/rpc/') ? [{approved_at:'2026-12-01T00:00:00Z',id:'id',email:'guest@example.com'}] : {});
  });
  async function receive(subject,sender='owner@example.com',valid=true) {
    const body=JSON.stringify({type:'email.received',data:{subject,from:sender,to:['projects@demo.resend.app']}});
    const now=new Date();
    const req=Readable.from([Buffer.from(body)]);
    req.method='POST';
    req.headers={'svix-id':'msg_1','svix-timestamp':String(Math.floor(now/1000)),'svix-signature':valid?new standardwebhooks.Webhook(secret).sign('msg_1',now,body):'invalid'};
    const res={status(n){this.code=n;return this},end(){}};
    await handler(req,res);
    return res.code;
  }
  const [approve,reject]=decisionLinks('demo.resend.app',token).map(l=>new URL(l.href).searchParams.get('subject'));
  assert.equal(await receive(approve,'owner@example.com',false),401);
  assert.equal(await receive(approve,'other@example.com'),204);
  assert.equal(calls.length,0);
  assert.equal(await receive(approve),204);
  assert.equal(JSON.parse(calls[1][1].body).to[0],'owner@example.com');
  assert.match(JSON.parse(calls[1][1].body).text,/guest@example.com/);
  assert.equal(await receive(reject),204);
  assert.equal(calls[2][1].method,'DELETE');
  assert.match(calls[2][0],/approved_at=is.null/);
});
