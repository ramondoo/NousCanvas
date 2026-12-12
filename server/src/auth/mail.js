// Verification and invitation mail: SMTP in production, an outbox file in
// development. Both are rendered in the recipient-facing language (zh/en) that
// the client sends and the account stores, never a hardcoded default.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { dataDir, env, mailConfigured } from '../config.js';
import { db } from '../db.js';
import { escapeHtml, hashToken } from '../lib/util.js';
import { logInfo, logWarn } from '../lib/logger.js';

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

const VERIFY_COPY = {
  zh: {
    subject: 'Nous Canvas 邮箱确认',
    text: (username, link) => '你好 ' + username + '，\n\n请点击下面的链接验证邮箱并启用 Nous Canvas 账号（24 小时内有效）：\n' + link + '\n\n如果不是你注册的，请忽略这封邮件。',
    html: (username, link) => '<p>你好 ' + escapeHtml(username) + '，</p><p>请点击下面的链接验证邮箱并启用 Nous Canvas 账号（24 小时内有效）：</p><p><a href="' + escapeHtml(link) + '">' + escapeHtml(link) + '</a></p><p>如果不是你注册的，请忽略这封邮件。</p>'
  },
  en: {
    subject: 'Confirm your Nous Canvas email',
    text: (username, link) => 'Hi ' + username + ',\n\nClick the link below to verify your email and activate your Nous Canvas account (valid for 24 hours):\n' + link + '\n\nIf you did not sign up, you can ignore this email.',
    html: (username, link) => '<p>Hi ' + escapeHtml(username) + ',</p><p>Click the link below to verify your email and activate your Nous Canvas account (valid for 24 hours):</p><p><a href="' + escapeHtml(link) + '">' + escapeHtml(link) + '</a></p><p>If you did not sign up, you can ignore this email.</p>'
  }
};

const INVITE_COPY = {
  zh: {
    subject: (inviter, docTitle) => inviter + ' 邀请你协作编辑「' + docTitle + '」',
    text: (inviter, docTitle, link) => inviter + ' 邀请你协作编辑「' + docTitle + '」。\n\n如果还没有账号，请用这封邮件收到的地址注册；如果已有账号，直接登录即可加入：\n' + link + '\n\n如果这不是你预期的邀请，请忽略这封邮件。',
    html: (inviter, docTitle, link) => '<p>' + escapeHtml(inviter) + ' 邀请你协作编辑「' + escapeHtml(docTitle) + '」。</p><p>如果还没有账号，请用这封邮件收到的地址注册；如果已有账号，直接登录即可加入：</p><p><a href="' + escapeHtml(link) + '">' + escapeHtml(link) + '</a></p><p>如果这不是你预期的邀请，请忽略这封邮件。</p>'
  },
  en: {
    subject: (inviter, docTitle) => inviter + ' invited you to edit "' + docTitle + '"',
    text: (inviter, docTitle, link) => inviter + ' invited you to collaborate on "' + docTitle + '".\n\nIf you do not have an account yet, sign up with this address. If you already have one, just sign in to join:\n' + link + '\n\nIf you did not expect this invitation, you can ignore this email.',
    html: (inviter, docTitle, link) => '<p>' + escapeHtml(inviter) + ' invited you to collaborate on "' + escapeHtml(docTitle) + '".</p><p>If you do not have an account yet, sign up with this address. If you already have one, just sign in to join:</p><p><a href="' + escapeHtml(link) + '">' + escapeHtml(link) + '</a></p><p>If you did not expect this invitation, you can ignore this email.</p>'
  }
};

function langOf(lang) {
  return lang === 'en' ? 'en' : 'zh';
}

/** Development fallback: write the link to <data>/outbox and return it. */
function devOutbox(prefix, email, subject, link) {
  try {
    const outbox = path.join(dataDir, 'outbox');
    fs.mkdirSync(outbox, { recursive: true });
    fs.writeFileSync(
      path.join(outbox, prefix + '-' + Date.now() + '.txt'),
      'to=' + email + '\nsubject=' + subject + '\nlink=' + link + '\n'
    );
  } catch {}
  return { sent: false, devUrl: link };
}

async function deliver(prefix, email, subject, text, html, link) {
  if (!mailConfigured()) {
    if (process.env.NODE_ENV === 'production') {
      logWarn('[mail] ' + prefix + ' not sent: SMTP is not configured (to=' + email + ')');
      const err = new Error('SMTP is not configured'); err.code = 'SMTP_NOT_CONFIGURED'; throw err;
    }
    const out = devOutbox(prefix, email, subject, link);
    logInfo('[mail] ' + prefix + ' outbox to=' + email + ' subject="' + subject + '" link=' + link);
    return out;
  }
  const from = env('SMTP_FROM') || env('SMTP_USER');
  try {
    const info = await getMailTransport().sendMail({ from, to: email, subject, text, html });
    const messageId = (info && info.messageId) || '-';
    logInfo('[mail] ' + prefix + ' sent to=' + email + ' id=' + messageId + ' subject="' + subject + '"');
    return { sent: true, messageId };
  } catch (e) {
    const detail = (e && (e.response || e.message)) || String(e);
    logWarn('[mail] ' + prefix + ' failed to=' + email + ': ' + detail);
    throw e;
  }
}

/**
 * Deliver the confirmation link, in the recipient's language. Without SMTP the
 * link is written to <data>/outbox (development only) and returned so the caller
 * can show it.
 */
export async function sendVerificationEmail(email, username, link, lang) {
  const copy = VERIFY_COPY[langOf(lang)];
  return deliver('verify', email, copy.subject, copy.text(username, link), copy.html(username, link), link);
}

/** Invitation to a document for an address that has no account yet. */
export async function sendInvitationEmail(email, inviter, docTitle, link, lang) {
  const copy = INVITE_COPY[langOf(lang)];
  const subject = copy.subject(inviter, docTitle);
  return deliver('invite', email, subject, copy.text(inviter, docTitle, link), copy.html(inviter, docTitle, link), link);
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

