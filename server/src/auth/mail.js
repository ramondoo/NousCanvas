// Verification mail: SMTP in production, an outbox file in development.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { dataDir, env, mailConfigured } from '../config.js';
import { db } from '../db.js';
import { escapeHtml, hashToken } from '../lib/util.js';

let mailTransport = null;

function getMailTransport() {
  if (!mailConfigured()) return null;
  if (mailTransport) return mailTransport;
  const port = Number(env('SMTP_PORT') || 587);
  mailTransport = nodemailer.createTransport({
    host: env('SMTP_HOST'),
    port,
    secure: String(env('SMTP_SECURE') || '') === '1' || port === 465,
    auth: env('SMTP_USER') ? { user: env('SMTP_USER'), pass: env('SMTP_PASS') || '' } : undefined
  });
  return mailTransport;
}

/**
 * Deliver the confirmation link. Without SMTP the link is written to
 * <data>/outbox (development only) and returned so the caller can show it.
 */
export async function sendVerificationEmail(email, username, link) {
  if (!mailConfigured()) {
    if (process.env.NODE_ENV === 'production') {
      const err = new Error('SMTP is not configured'); err.code = 'SMTP_NOT_CONFIGURED'; throw err;
    }
    try {
      const outbox = path.join(dataDir, 'outbox');
      fs.mkdirSync(outbox, { recursive: true });
      fs.writeFileSync(path.join(outbox, 'verify-' + Date.now() + '.txt'), 'to=' + email + '\nlink=' + link + '\n');
    } catch {}
    console.log('[email-verification] ' + email + ' -> ' + link);
    return { sent: false, devUrl: link };
  }
  const from = env('SMTP_FROM') || env('SMTP_USER');
  const text = '你好 ' + username + '，\n\n请点击下面的链接验证邮箱并启用 Nous Canvas 账号（24 小时内有效）：\n' + link + '\n\n如果不是你注册的，请忽略这封邮件。';
  await getMailTransport().sendMail({
    from,
    to: email,
    subject: 'Nous Canvas 邮箱确认',
    text,
    html: '<p>你好 ' + escapeHtml(username) + '，</p><p>请点击下面的链接验证邮箱并启用 Nous Canvas 账号（24 小时内有效）：</p><p><a href="' + escapeHtml(link) + '">' + escapeHtml(link) + '</a></p><p>如果不是你注册的，请忽略这封邮件。</p>'
  });
  return { sent: true };
}

/** Issue a fresh single-use verification token (previous ones are dropped). */
export function createVerificationToken(userId) {
  db.prepare('DELETE FROM email_verification_tokens WHERE user_id = ?').run(userId);
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  db.prepare('INSERT INTO email_verification_tokens (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(hashToken(token), userId, now + 24 * 3600 * 1000, now);
  return token;
}
