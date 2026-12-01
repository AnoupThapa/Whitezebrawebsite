/**
 * POST /.netlify/functions/contact
 * Receives the contact-form JSON from /src/contact.html, emails it to you through Brevo,
 * and (only when the visitor ticks the newsletter box) adds them to a Brevo contact list.
 * Netlify Forms and Gmail passwords are not involved.
 *
 * Environment variables (Netlify -> Project configuration -> Environment variables):
 *   BREVO_API_KEY        required, secret. Brevo -> SMTP & API -> API keys -> Generate a new API key
 *   NOTIFY_TO            optional: inbox that receives enquiries (default: info.whitezebraconsulting@gmail.com)
 *   BREVO_SENDER_EMAIL   optional: a sender verified in Brevo (default: info.whitezebraconsulting@gmail.com)
 *   BREVO_LIST_ID        optional: list for newsletter subscribers (default: 2, "Your first list")
 */
const BREVO = 'https://api.brevo.com/v3';
const DEFAULT_ADDRESS = 'info.whitezebraconsulting@gmail.com';
const JSON_HEADERS = { 'Content-Type': 'application/json' };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const reply = (statusCode, body, extra = {}) => ({ statusCode, headers: { ...JSON_HEADERS, ...extra }, body: JSON.stringify(body) });
const oneLine = (v, max) => String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').trim().slice(0, max);

async function brevo(path, apiKey, body) {
  const res = await fetch(BREVO + path, {
    method: 'POST',
    headers: { 'api-key': apiKey, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Brevo ${path} returned ${res.status}: ${detail.slice(0, 300)}`);
  }
}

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

  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey) {
    console.error('BREVO_API_KEY is not set.');
    return reply(500, { ok: false, error: 'Email is not configured.' });
  }

  const textContent = [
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
    await brevo('/smtp/email', apiKey, {
      sender: { name: 'Whitezebra Website', email: process.env.BREVO_SENDER_EMAIL || DEFAULT_ADDRESS },
      to: [{ email: process.env.NOTIFY_TO || DEFAULT_ADDRESS }],
      replyTo: { email, name },
      subject: `New enquiry from ${name}`,
      textContent,
    });
  } catch (err) {
    console.error('Enquiry email failed:', err.message);
    return reply(502, { ok: false, error: 'Could not send your message.' });
  }

  // Newsletter signup only with the visitor's explicit tick. A failure here must not lose the enquiry.
  if (d.newsletter === true) {
    try {
      await brevo('/contacts', apiKey, {
        email,
        attributes: { FIRSTNAME: name },
        listIds: [Number(process.env.BREVO_LIST_ID) || 2],
        updateEnabled: true,
      });
    } catch (err) {
      console.error('Newsletter signup failed:', err.message);
    }
  }

  return reply(200, { ok: true });
};
