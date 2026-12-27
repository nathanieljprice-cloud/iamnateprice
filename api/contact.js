'use strict';

const ALLOWED_ORIGINS = new Set([
  'https://iamnateprice.com',
  'https://iamnateprice-hq.vercel.app',
]);

const PREVIEW_ORIGIN =
  /^https:\/\/iamnateprice-hq-git-[a-z0-9-]+\.vercel\.app$/i;

const LIMITS = {
  name: 100,
  email: 254,
  message: 5000,
  company: 120,
  subject: 150,
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEFAULT_FROM = 'iamnateprice.com <contact@enkilabs.io>';
const DEFAULT_TO = 'nathaniel.j.price@gmail.com';
const RESEND_URL = 'https://api.resend.com/emails';

function isAllowedOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  return ALLOWED_ORIGINS.has(origin) || PREVIEW_ORIGIN.test(origin);
}

function applyCors(req, res) {
  const origin = header(req, 'origin');
  res.setHeader('Vary', 'Origin');
  if (isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
    res.setHeader('Access-Control-Max-Age', '86400');
  }
}

function header(req, name) {
  const headers = req.headers || {};
  const key = Object.keys(headers).find(
    (h) => h.toLowerCase() === name.toLowerCase()
  );
  if (!key) return '';
  const value = headers[key];
  return Array.isArray(value) ? value[0] : String(value || '');
}

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

function asTrimmedString(value) {
  if (value == null) return '';
  if (typeof value !== 'string') return null;
  return value.trim();
}

function hasControlChars(value) {
  return /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value);
}

function isValidEmail(email) {
  if (!email || email.length > LIMITS.email) return false;
  if (/[\r\n]/.test(email)) return false;
  return EMAIL_RE.test(email);
}

function honeypotTripped(body) {
  const keys = ['website', '_honey', '_gotcha', 'hp'];
  return keys.some((key) => {
    const value = body[key];
    if (value == null || value === false) return false;
    if (typeof value === 'string') return value.trim() !== '';
    return true;
  });
}

async function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null && req.body !== '') {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
      return req.body;
    }
    const raw = Buffer.isBuffer(req.body)
      ? req.body.toString('utf8')
      : String(req.body);
    return parseJson(raw);
  }

  if (typeof req[Symbol.asyncIterator] !== 'function') {
    return {};
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > 32_768) {
      const err = new Error('Payload too large');
      err.status = 413;
      throw err;
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw.trim()) return {};
  return parseJson(raw);
}

function parseJson(raw) {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const err = new Error('JSON body must be an object');
      err.status = 400;
      throw err;
    }
    return parsed;
  } catch (err) {
    if (err.status) throw err;
    const wrap = new Error('Invalid JSON');
    wrap.status = 400;
    throw wrap;
  }
}

function validate(body) {
  const name = asTrimmedString(body.name);
  const email = asTrimmedString(body.email);
  const message = asTrimmedString(body.message);
  const company = body.company === undefined ? '' : asTrimmedString(body.company);
  const subject = body.subject === undefined ? '' : asTrimmedString(body.subject);

  if (name === null || email === null || message === null) {
    return { error: 'Name, email, and message must be text.' };
  }
  if (company === null || subject === null) {
    return { error: 'Company and subject must be text.' };
  }
  if (!name) return { error: 'Name is required.' };
  if (!email) return { error: 'Email is required.' };
  if (!message) return { error: 'Message is required.' };
  if (name.length > LIMITS.name) {
    return { error: `Name must be ${LIMITS.name} characters or fewer.` };
  }
  if (email.length > LIMITS.email) {
    return { error: `Email must be ${LIMITS.email} characters or fewer.` };
  }
  if (message.length > LIMITS.message) {
    return { error: `Message must be ${LIMITS.message} characters or fewer.` };
  }
  if (company.length > LIMITS.company) {
    return { error: `Company must be ${LIMITS.company} characters or fewer.` };
  }
  if (subject.length > LIMITS.subject) {
    return { error: `Subject must be ${LIMITS.subject} characters or fewer.` };
  }
  if (!isValidEmail(email)) {
    return { error: 'Enter a valid email address.' };
  }
  if (
    hasControlChars(name) ||
    hasControlChars(email) ||
    hasControlChars(company) ||
    hasControlChars(subject)
  ) {
    return { error: 'Submitted fields contain invalid characters.' };
  }

  return {
    fields: { name, email, message, company, subject },
  };
}

function buildEmail(fields) {
  const from = process.env.CONTACT_FROM_EMAIL || DEFAULT_FROM;
  const to = process.env.CONTACT_TO_EMAIL || DEFAULT_TO;
  const subjectLine = fields.subject
    ? fields.subject.replace(/[\r\n]+/g, ' ')
    : `iamnateprice.com contact from ${fields.name.replace(/[\r\n]+/g, ' ')}`;

  const lines = [
    `Name: ${fields.name}`,
    `Email: ${fields.email}`,
  ];
  if (fields.company) lines.push(`Company: ${fields.company}`);
  if (fields.subject) lines.push(`Subject: ${fields.subject}`);
  lines.push('', 'Message:', fields.message);

  return {
    from,
    to: [to],
    reply_to: fields.email,
    subject: subjectLine.slice(0, 200),
    text: lines.join('\n'),
  };
}

async function sendWithResend(payload) {
  const apiKey = process.env.RESEND_API_KEY;
  const idempotencyKey = `contact/${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;

  const response = await fetch(RESEND_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(payload),
  });

  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }

  return { response, data };
}

async function handler(req, res) {
  applyCors(req, res);

  const method = String(req.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendJson(res, err.status || 400, {
      ok: false,
      error: err.message || 'Invalid request body.',
    });
    return;
  }

  if (honeypotTripped(body)) {
    sendJson(res, 200, { ok: true });
    return;
  }

  const checked = validate(body);
  if (checked.error) {
    sendJson(res, 400, { ok: false, error: checked.error });
    return;
  }

  if (!process.env.RESEND_API_KEY) {
    sendJson(res, 500, {
      ok: false,
      error: 'Email is not configured.',
    });
    return;
  }

  try {
    const payload = buildEmail(checked.fields);
    const { response, data } = await sendWithResend(payload);
    if (!response.ok) {
      const detail =
        (data && (data.message || data.error || data.name)) ||
        'Email provider rejected the message.';
      sendJson(res, 502, { ok: false, error: String(detail) });
      return;
    }
    sendJson(res, 200, { ok: true });
  } catch (err) {
    sendJson(res, 502, {
      ok: false,
      error: 'Could not reach the email provider.',
    });
  }
}

module.exports = handler;
module.exports.isAllowedOrigin = isAllowedOrigin;
module.exports.validate = validate;
module.exports.honeypotTripped = honeypotTripped;
module.exports.buildEmail = buildEmail;
