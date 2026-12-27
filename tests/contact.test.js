'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const handler = require('../api/contact');

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = global.fetch;

function mockRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: '',
    ended: false,
    setHeader(key, value) {
      headers[String(key).toLowerCase()] = value;
    },
    getHeader(key) {
      return headers[String(key).toLowerCase()];
    },
    end(chunk) {
      if (chunk) this.body += chunk;
      this.ended = true;
    },
    json() {
      return this.body ? JSON.parse(this.body) : null;
    },
  };
}

async function invoke({
  method = 'POST',
  origin,
  body,
  headers = {},
} = {}) {
  const req = {
    method,
    headers: {
      ...(origin ? { origin } : {}),
      ...headers,
    },
    body,
  };
  const res = mockRes();
  await handler(req, res);
  return res;
}

describe('api/contact', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV };
    delete process.env.RESEND_API_KEY;
    delete process.env.CONTACT_FROM_EMAIL;
    delete process.env.CONTACT_TO_EMAIL;
    global.fetch = ORIGINAL_FETCH;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    global.fetch = ORIGINAL_FETCH;
  });

  it('handles OPTIONS preflight for an allowed origin', async () => {
    const res = await invoke({
      method: 'OPTIONS',
      origin: 'https://iamnateprice.com',
    });
    assert.equal(res.statusCode, 204);
    assert.equal(
      res.getHeader('Access-Control-Allow-Origin'),
      'https://iamnateprice.com'
    );
    assert.match(res.getHeader('Access-Control-Allow-Methods'), /POST/);
    assert.notEqual(res.getHeader('Access-Control-Allow-Origin'), '*');
  });

  it('allows CORS for the Vercel production host', async () => {
    const res = await invoke({
      method: 'OPTIONS',
      origin: 'https://iamnateprice-hq.vercel.app',
    });
    assert.equal(
      res.getHeader('Access-Control-Allow-Origin'),
      'https://iamnateprice-hq.vercel.app'
    );
  });

  it('allows CORS for Vercel git preview deployments', async () => {
    const origin =
      'https://iamnateprice-hq-git-resend-contact-form-nate-p-projects6.vercel.app';
    const res = await invoke({ method: 'OPTIONS', origin });
    assert.equal(res.getHeader('Access-Control-Allow-Origin'), origin);
  });

  it('denies CORS for unknown origins and never uses *', async () => {
    const res = await invoke({
      method: 'OPTIONS',
      origin: 'https://evil.example',
    });
    assert.equal(res.statusCode, 204);
    assert.equal(res.getHeader('Access-Control-Allow-Origin'), undefined);
    assert.notEqual(res.getHeader('Access-Control-Allow-Origin'), '*');
  });

  it('returns 405 for methods other than POST and OPTIONS', async () => {
    const res = await invoke({
      method: 'GET',
      origin: 'https://iamnateprice.com',
    });
    assert.equal(res.statusCode, 405);
    assert.deepEqual(res.json(), { ok: false, error: 'Method not allowed.' });
  });

  it('rejects missing required fields', async () => {
    const res = await invoke({
      origin: 'https://iamnateprice.com',
      body: { name: 'Nate', email: 'nate@example.com' },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().ok, false);
    assert.match(res.json().error, /Message is required/);
  });

  it('rejects invalid email format', async () => {
    const res = await invoke({
      origin: 'https://iamnateprice.com',
      body: {
        name: 'Nate',
        email: 'not-an-email',
        message: 'Hello there',
      },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().ok, false);
    assert.match(res.json().error, /valid email/i);
  });

  it('rejects fields that exceed max lengths', async () => {
    const res = await invoke({
      origin: 'https://iamnateprice.com',
      body: {
        name: 'A'.repeat(101),
        email: 'nate@example.com',
        message: 'Hello there',
      },
    });
    assert.equal(res.statusCode, 400);
    assert.match(res.json().error, /Name must be/);
  });

  it('silently returns 200 without sending when the honeypot is tripped', async () => {
    let called = false;
    process.env.RESEND_API_KEY = 're_test_dummy';
    global.fetch = async () => {
      called = true;
      throw new Error('should not send');
    };

    const res = await invoke({
      origin: 'https://iamnateprice.com',
      body: {
        name: 'Bot',
        email: 'bot@example.com',
        message: 'spam',
        website: 'https://spam.example',
      },
    });

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { ok: true });
    assert.equal(called, false);
  });

  it('returns 500 when RESEND_API_KEY is missing', async () => {
    const res = await invoke({
      origin: 'https://iamnateprice.com',
      body: {
        name: 'Nate',
        email: 'nate@example.com',
        message: 'Hello from the site',
      },
    });
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.json(), {
      ok: false,
      error: 'Email is not configured.',
    });
  });

  it('sends through Resend and returns ok on success', async () => {
    process.env.RESEND_API_KEY = 're_test_dummy';
    let captured;
    global.fetch = async (url, opts) => {
      captured = { url, opts };
      return {
        ok: true,
        status: 200,
        json: async () => ({ id: 'email_123' }),
      };
    };

    const res = await invoke({
      origin: 'https://iamnateprice.com',
      body: {
        name: 'Ada Lovelace',
        email: 'ada@example.com',
        message: 'Interested in Vektkey.',
        company: 'Analytical Engines',
        subject: 'Partnership',
      },
    });

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { ok: true });
    assert.equal(captured.url, 'https://api.resend.com/emails');
    assert.equal(captured.opts.method, 'POST');
    assert.equal(captured.opts.headers.Authorization, 'Bearer re_test_dummy');
    assert.ok(captured.opts.headers['Idempotency-Key']);

    const payload = JSON.parse(captured.opts.body);
    assert.equal(payload.from, 'iamnateprice.com <contact@enkilabs.io>');
    assert.deepEqual(payload.to, ['nathaniel.j.price@gmail.com']);
    assert.equal(payload.reply_to, 'ada@example.com');
    assert.equal(payload.subject, 'Partnership');
    assert.match(payload.text, /Ada Lovelace/);
    assert.match(payload.text, /Analytical Engines/);
    assert.match(payload.text, /Interested in Vektkey/);
    assert.equal(
      res.getHeader('Access-Control-Allow-Origin'),
      'https://iamnateprice.com'
    );
  });

  it('honors CONTACT_FROM_EMAIL and CONTACT_TO_EMAIL overrides', async () => {
    process.env.RESEND_API_KEY = 're_test_dummy';
    process.env.CONTACT_FROM_EMAIL = 'HQ <hello@enkilabs.io>';
    process.env.CONTACT_TO_EMAIL = 'inbox@example.com';
    let payload;
    global.fetch = async (_url, opts) => {
      payload = JSON.parse(opts.body);
      return { ok: true, status: 200, json: async () => ({ id: 'email_456' }) };
    };

    const res = await invoke({
      body: {
        name: 'Nate',
        email: 'nate@example.com',
        message: 'Override check',
      },
    });

    assert.equal(res.statusCode, 200);
    assert.equal(payload.from, 'HQ <hello@enkilabs.io>');
    assert.deepEqual(payload.to, ['inbox@example.com']);
  });

  it('returns 502 when Resend returns an error', async () => {
    process.env.RESEND_API_KEY = 're_test_dummy';
    global.fetch = async () => ({
      ok: false,
      status: 403,
      json: async () => ({ message: 'Domain not verified' }),
    });

    const res = await invoke({
      origin: 'https://iamnateprice.com',
      body: {
        name: 'Nate',
        email: 'nate@example.com',
        message: 'Hello from the site',
      },
    });

    assert.equal(res.statusCode, 502);
    assert.equal(res.json().ok, false);
    assert.match(res.json().error, /Domain not verified/);
  });

  it('returns 400 for invalid JSON bodies', async () => {
    const res = await invoke({
      origin: 'https://iamnateprice.com',
      body: '{not json',
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().ok, false);
  });
});
