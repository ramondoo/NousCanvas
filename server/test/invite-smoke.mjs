// Smoke: verification/invitation mail language + shareable invite links.
//
// Runs with email verification ON and no SMTP (isolated config), so every link
// is echoed in the development outbox. Covers:
//   - verification mail follows body.lang and survives a resend without lang
//   - inviting an unregistered address mails the invitee in the inviter's language
//   - the invite token resolves publicly and prefills data for the landing page
//   - accepting the invite (register + verify) makes the invitee a member
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const port = 9220 + Math.floor(Math.random() * 30);
const base = 'http://127.0.0.1:' + port;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nouscanvas-invite-'));
const child = spawn(process.execPath, ['src/server.js'], {
  cwd: serverDir,
  env: {
    ...process.env,
    PORT: String(port),
    NOUSCANVAS_DATA_DIR: dataDir,
    NOUSCANVAS_CONFIG_FILE: path.join(dataDir, 'no-env-file'),
    NODE_ENV: 'development',
    NOUSCANVAS_EMAIL_VERIFICATION: '1',
    NOUSCANVAS_ADMIN_EMAILS: '',
    AI_DISABLED: '1'
  },
  stdio: ['ignore', 'pipe', 'pipe']
});
let logs = '';
child.stdout.on('data', (d) => { logs += String(d); });
child.stderr.on('data', (d) => { logs += String(d); });

function cookieOf(res) { return String(res.headers.get('set-cookie') || '').split(';')[0]; }
async function req(cookie, p, options = {}) {
  const headers = Object.assign({}, options.headers || {});
  if (cookie) headers.Cookie = cookie;
  if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + p, Object.assign({}, options, { headers }));
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body, cookie: cookieOf(res) };
}
function outbox(prefix, to) {
  const dir = path.join(dataDir, 'outbox');
  let files = [];
  try { files = fs.readdirSync(dir); } catch { return null; }
  const matches = files
    .filter((f) => f.startsWith(prefix + '-') && f.endsWith('.txt'))
    .map((f) => {
      const full = path.join(dir, f);
      const text = fs.readFileSync(full, 'utf8');
      const get = (k) => (text.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1] || '';
      return { file: f, at: fs.statSync(full).mtimeMs, to: get('to'), subject: get('subject'), link: get('link') };
    })
    .filter((m) => !to || m.to === to)
    .sort((a, b) => b.at - a.at);
  return matches[0] || null;
}
async function register(email, username, lang) {
  return req('', '/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email, username, password: 'password123', passwordConfirm: 'password123', lang })
  });
}

let ok = false;
let out = {};
try {
  let healthy = false;
  for (let i = 0; i < 60 && !healthy; i++) {
    try { healthy = (await fetch(base + '/api/health')).ok; } catch {}
    if (!healthy) await wait(100);
  }
  if (!healthy) throw new Error('server not healthy: ' + logs.slice(-400));

  // --- verification mail language ------------------------------------------
  const zh = await register('zhuser@example.com', 'zhuser', 'zh');
  const zhMail = outbox('verify', 'zhuser@example.com');
  const en = await register('enuser@example.com', 'enuser', 'en');
  const enMail = outbox('verify', 'enuser@example.com');
  // Retrying registration for the same unverified address must re-send (the
  // original token is replaced); otherwise a lost first mail strands the account.
  const dupe = await register('enuser@example.com', 'enuser', 'en');
  const dupeMail = outbox('verify', 'enuser@example.com');
  const oldLink = await fetch(enMail.link, { redirect: 'manual' });
  await wait(20);
  const resend = await req('', '/api/auth/resend-verification', {
    method: 'POST', body: JSON.stringify({ email: 'enuser@example.com' })
  });
  const enResend = outbox('verify', 'enuser@example.com');

  // --- owner (zh) invites an unregistered address --------------------------
  const owner = await register('owner@example.com', 'owneruser', 'zh');
  const ownerVerify = await fetch(owner.body.devVerificationUrl, { redirect: 'manual' });
  // A *verified* address must not receive another link on a duplicate attempt.
  const ownerDupe = await register('owner@example.com', 'owneruser', 'zh');
  const docs = await req(owner.cookie, '/api/documents');
  const docId = docs.body.documents && docs.body.documents[0] && docs.body.documents[0].id;
  const invite1 = await req(owner.cookie, '/api/documents/' + encodeURIComponent(docId) + '/invites', {
    method: 'POST', body: JSON.stringify({ email: 'invitee-zh@example.com' })
  });
  const token1 = String(invite1.body.invitePath || '').replace('/?invite=', '');
  const invite1Again = await req(owner.cookie, '/api/documents/' + encodeURIComponent(docId) + '/invites', {
    method: 'POST', body: JSON.stringify({ email: 'invitee-zh@example.com' })
  });
  const stableToken = invite1Again.body.invitePath === invite1.body.invitePath;
  const invite1Mail = outbox('invite', 'invitee-zh@example.com');
  const members1 = await req(owner.cookie, '/api/documents/' + encodeURIComponent(docId) + '/members');
  const pending1 = (members1.body.invites || [])[0] || {};
  const lookup1 = await req('', '/api/invites/' + encodeURIComponent(token1));
  const lookupBad = await req('', '/api/invites/deadbeef');

  // --- the inviter switches to English, then invites again -----------------
  const login = await req('', '/api/auth/login', {
    method: 'POST', body: JSON.stringify({ email: 'owner@example.com', password: 'password123', lang: 'en' })
  });
  const ownerCookie = login.cookie || owner.cookie;
  const invite2 = await req(ownerCookie, '/api/documents/' + encodeURIComponent(docId) + '/invites', {
    method: 'POST', body: JSON.stringify({ email: 'invitee-en@example.com' })
  });
  const token2 = String(invite2.body.invitePath || '').replace('/?invite=', '');
  const invite2Mail = outbox('invite', 'invitee-en@example.com');
  const lookup2 = await req('', '/api/invites/' + encodeURIComponent(token2));

  // --- the invitee registers with that address and proves it ---------------
  const invitee = await register('invitee-en@example.com', 'inviteeuser', 'en');
  const inviteeVerify = await fetch(invitee.body.devVerificationUrl, { redirect: 'manual' });
  const members2 = await req(ownerCookie, '/api/documents/' + encodeURIComponent(docId) + '/members');
  const accepted = (members2.body.members || []).some((m) => m.email === 'invitee-en@example.com');
  const lookupAfter = await req('', '/api/invites/' + encodeURIComponent(token2));

  // --- sandbox upgrade also mails in the chosen language --------------------
  const guest = await req('', '/api/guest/session', {
    method: 'POST', body: JSON.stringify({ lang: 'zh' })
  });
  const guestUpgrade = await req(guest.cookie, '/api/guest/upgrade', {
    method: 'POST',
    body: JSON.stringify({
      email: 'guestup@example.com', username: 'guestupuser',
      password: 'password123', passwordConfirm: 'password123', lang: 'en'
    })
  });
  const guestMail = outbox('verify', 'guestup@example.com');

  out = {
    register: { zh: zh.status, en: en.status, owner: owner.status, invitee: invitee.status },
    verifyMail: {
      zhSubject: zhMail && zhMail.subject,
      enSubject: enMail && enMail.subject,
      resendStatus: resend.status,
      resendSubject: enResend && enResend.subject
    },
    duplicateRegister: {
      status: dupe.status,
      requiresVerification: dupe.body.verification_required === true,
      newLink: typeof dupe.body.devVerificationUrl === 'string',
      replacedOld: dupe.body.devVerificationUrl !== enMail.link,
      latestMailIsNew: !!(dupeMail && dupeMail.link === dupe.body.devVerificationUrl),
      oldLinkStatus: oldLink.status,
      oldLinkInvalid: /verify=invalid/.test(String(oldLink.headers.get('location') || '')),
      verifiedNoMail: !ownerDupe.body.devVerificationUrl
    },
    ownerVerify: ownerVerify.status,
    docId: !!docId,
    invite1: {
      status: invite1.status,
      state: invite1.body.status,
      emailSent: invite1.body.emailSent,
      hasPath: String(invite1.body.invitePath || '').indexOf('/?invite=') === 0,
      tokenLength: token1.length,
      mailTo: invite1Mail && invite1Mail.to,
      mailSubject: invite1Mail && invite1Mail.subject,
      mailHasLink: !!(invite1Mail && invite1Mail.link.indexOf(token1) >= 0),
      pendingToken: pending1.token,
      stableToken
    },
    lookup: {
      status: lookup1.status,
      email: lookup1.body.email,
      inviter: lookup1.body.inviter,
      docTitle: lookup1.body.docTitle,
      hasAccount: lookup1.body.hasAccount,
      bad: lookupBad.status
    },
    invite2: {
      status: invite2.status,
      emailSent: invite2.body.emailSent,
      mailSubject: invite2Mail && invite2Mail.subject,
      lookupEmail: lookup2.body.email
    },
    accept: {
      status: inviteeVerify.status,
      accepted,
      lookupAfter: lookupAfter.status
    },
    guestUpgrade: {
      status: guestUpgrade.status,
      mailSubject: guestMail && guestMail.subject
    },
    mailLog: {
      verify: /\[mail\] verify outbox/.test(logs),
      invite: /\[mail\] invite outbox/.test(logs)
    }
  };

  ok = out.register.zh === 200 && out.register.en === 200 &&
    out.register.owner === 200 && out.register.invitee === 200 &&
    out.verifyMail.zhSubject === 'Nous Canvas 邮箱确认' &&
    out.verifyMail.enSubject === 'Confirm your Nous Canvas email' &&
    out.verifyMail.resendStatus === 200 && out.verifyMail.resendSubject === out.verifyMail.enSubject &&
    out.duplicateRegister.status === 200 && out.duplicateRegister.requiresVerification &&
    out.duplicateRegister.newLink && out.duplicateRegister.replacedOld &&
    out.duplicateRegister.latestMailIsNew &&
    out.duplicateRegister.oldLinkStatus === 302 && out.duplicateRegister.oldLinkInvalid &&
    out.duplicateRegister.verifiedNoMail &&
    out.ownerVerify === 302 && out.docId &&
    out.invite1.status === 200 && out.invite1.state === 'invited' && out.invite1.emailSent &&
    out.invite1.hasPath && out.invite1.tokenLength === 48 &&
    out.invite1.mailTo === 'invitee-zh@example.com' &&
    /邀请你协作编辑/.test(out.invite1.mailSubject || '') &&
    (out.invite1.mailSubject || '').indexOf('owneruser') >= 0 && out.invite1.mailHasLink &&
    out.invite1.pendingToken === token1 &&
    out.invite1.stableToken &&
    out.lookup.status === 200 && out.lookup.email === 'invitee-zh@example.com' &&
    out.lookup.inviter === 'owneruser' && out.lookup.docTitle === 'My Nous' &&
    out.lookup.hasAccount === false && out.lookup.bad === 404 &&
    out.invite2.status === 200 && out.invite2.emailSent &&
    /invited you to edit/.test(out.invite2.mailSubject || '') &&
    (out.invite2.mailSubject || '').indexOf('owneruser') === 0 &&
    out.invite2.lookupEmail === 'invitee-en@example.com' &&
    out.accept.status === 302 && out.accept.accepted && out.accept.lookupAfter === 404 &&
    out.guestUpgrade.status === 200 &&
    out.guestUpgrade.mailSubject === 'Confirm your Nous Canvas email' &&
    out.mailLog.verify && out.mailLog.invite;

  if (!ok) {
    console.error('FAIL details', JSON.stringify(out, null, 2));
    console.error('server logs:', logs.slice(-1200));
  }
} catch (e) {
  console.error('FAIL', e && e.message ? e.message : e);
  if (logs) console.error('server logs:', logs.slice(-1200));
} finally {
  child.kill('SIGTERM');
  await wait(200);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
}
console.log(JSON.stringify({ ok, ...out }));
process.exit(ok ? 0 : 1);
