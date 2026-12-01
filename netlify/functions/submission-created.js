/**
 * Netlify runs this function automatically after every verified (non-spam) form submission.
 * It emails the "contact" form to your Gmail inbox, so no paid Netlify notification plan is needed.
 *
 * Required environment variables (Netlify -> Project configuration -> Environment variables):
 *   GMAIL_USER          the Gmail address that sends the mail, e.g. info.whitezebraconsulting@gmail.com
 *   GMAIL_APP_PASSWORD  a 16-character Google "App password" (NOT your normal Gmail password)
 * Optional:
 *   NOTIFY_TO           where to deliver the enquiries (defaults to GMAIL_USER)
 */
const nodemailer = require('nodemailer');

const clean = (value, max = 2000) => String(value == null ? '' : value).replace(/[\r\n]+/g, ' ').trim().slice(0, max);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

exports.handler = async (event) => {
  let payload;
  try {
    payload = JSON.parse(event.body).payload;
  } catch (e) {
    return { statusCode: 400, body: 'Bad request' };
  }
  if (!payload || payload.form_name !== 'contact') return { statusCode: 200, body: 'Ignored: not the contact form' };

  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) {
    // The submission is still saved in the Netlify dashboard; only the email is skipped.
    console.error('GMAIL_USER or GMAIL_APP_PASSWORD is not set. Email not sent.');
    return { statusCode: 200, body: 'Email not configured' };
  }

  const d = payload.data || {};
  const name = clean(d.name, 120) || 'Unknown';
  const email = clean(d.email, 200);
  const lines = [
    `Name: ${name}`,
    `Email: ${email}`,
    `Phone: ${clean(d.phone, 60) || '-'}`,
    `Company: ${clean(d.company, 160) || '-'}`,
    `Service: ${clean(d.service, 80) || '-'}`,
    `Newsletter: ${d.newsletter ? 'yes' : 'no'}`,
    '',
    'Project requirements:',
    String(d.message || '').slice(0, 5000),
    '',
    `Submitted: ${payload.created_at || new Date().toISOString()}`,
  ];

  const transporter = nodemailer.createTransport({ service: 'gmail', auth: { user, pass } });
  try {
    await transporter.sendMail({
      from: `"Whitezebra Website" <${user}>`,
      to: process.env.NOTIFY_TO || user,
      replyTo: EMAIL_RE.test(email) ? email : undefined,
      subject: `New enquiry from ${name}`,
      text: lines.join('\n'),
    });
    return { statusCode: 200, body: 'Email sent' };
  } catch (err) {
    console.error('Email failed:', err.message);
    return { statusCode: 500, body: 'Email failed' };
  }
};
