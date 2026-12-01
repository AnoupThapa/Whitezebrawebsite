/**
 * POST /.netlify/functions/contact
 * Receives the contact-form JSON from /src/contact.html and emails it to Gmail.
 * Netlify Forms is not involved.
 *
 * Environment variables (Netlify -> Project configuration -> Environment variables):
 *   GMAIL_USER          Gmail address that sends the mail, e.g. info.whitezebraconsulting@gmail.com
 *   GMAIL_APP_PASSWORD  16-character Google "App password" (NOT the normal Gmail password)
 *   NOTIFY_TO           optional: inbox that receives enquiries (defaults to GMAIL_USER)
 */
const nodemailer = require('nodemailer');

const JSON_HEADERS = { 'Content-Type': 'application/json' };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const reply = (statusCode, body, extra = {}) => ({ statusCode, headers: { ...JSON_HEADERS, ...extra }, body: JSON.stringify(body) });
const oneLine = (v, max) => String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').trim().slice(0, max);

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return reply(405, { ok: false, error: 'Method not allowed' }, { Allow: 'POST' });

  let d;
  try {
    d = JSON.parse(event.body || '{}');
  } catch (e) {
    return reply(400, { ok: false, error: 'Invalid request' });
  }

  // Spam traps: a hidden "website" field that humans never fill, and a form that was submitted too fast.
  const elapsed = Date.now() - Number(d.startedAt || 0);
  if (d.website || !Number.isFinite(elapsed) || elapsed < 2000) return reply(200, { ok: true });

  const name = oneLine(d.name, 120);
  const email = oneLine(d.email, 200);
  const message = String(d.message || '').trim().slice(0, 5000);
  if (!name || !EMAIL_RE.test(email) || !message) return reply(400, { ok: false, error: 'Please complete the required fields.' });

  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) {
    console.error('GMAIL_USER or GMAIL_APP_PASSWORD is not set.');
    return reply(500, { ok: false, error: 'Email is not configured.' });
  }

  const text = [
    `Name: ${name}`,
    `Email: ${email}`,
    `Phone: ${oneLine(d.phone, 60) || '-'}`,
    `Company: ${oneLine(d.company, 160) || '-'}`,
    `Service: ${oneLine(d.service, 80) || '-'}`,
    `Newsletter: ${d.newsletter ? 'yes' : 'no'}`,
    '',
    'Project requirements:',
    message,
    '',
    `Submitted: ${new Date().toISOString()}`,
  ].join('\n');

  try {
    const transporter = nodemailer.createTransport({ service: 'gmail', auth: { user, pass } });
    await transporter.sendMail({
      from: `"Whitezebra Website" <${user}>`,
      to: process.env.NOTIFY_TO || user,
      replyTo: email,
      subject: `New enquiry from ${name}`,
      text,
    });
    return reply(200, { ok: true });
  } catch (err) {
    console.error('Email failed:', err.message);
    return reply(502, { ok: false, error: 'Could not send your message.' });
  }
};
