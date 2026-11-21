'use strict';

const nodemailer = require('nodemailer');

function createEmailSender(env = process.env) {
  const configured = !!(env.SMTP_HOST && env.SMTP_PORT);
  if (!configured) return { configured: false, send: async () => { throw new Error('Email delivery is not configured. Set SMTP_HOST and SMTP_PORT.'); } };
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: Number(env.SMTP_PORT),
    secure: env.SMTP_SECURE === 'true',
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD || '' } : undefined,
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 10000,
  });
  const from = env.MAIL_FROM || 'AVCP <no-reply@localhost>';
  return {
    configured: true,
    async sendVerification(email, url) {
      await transport.sendMail({ from, to: email, subject: 'Verify your AVCP email', text: 'Verify your AVCP email address: ' + url, html: '<p>Verify your AVCP email address:</p><p><a href="' + escapeHtml(url) + '">Verify email</a></p>' });
    },
    async sendPasswordReset(email, url) {
      await transport.sendMail({ from, to: email, subject: 'Reset your AVCP password', text: 'Reset your AVCP password: ' + url, html: '<p>Reset your AVCP password:</p><p><a href="' + escapeHtml(url) + '">Reset password</a></p>' });
    },
  };
}

function escapeHtml(value) { return String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }

module.exports = { createEmailSender };
