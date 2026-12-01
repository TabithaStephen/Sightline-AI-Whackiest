import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { FakeVault } from '../src/vault/fakeVault.js';
import flightForm from '../src/fixtures/flight-passenger-form.json' with { type: 'json' };

const app = createApp();
const FIELDS = flightForm.fields;

describe('HTTP surface', () => {
  it('reports health without an API key', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.data.status).toBe('up');
    expect(res.body.aiMode).toBe('mock');
  });

  it('analyses the demo form and flags credential fields', async () => {
    const res = await request(app).post('/api/form/analyze').send({ fields: FIELDS });
    expect(res.status).toBe(200);
    expect(res.body.data.fieldCount).toBe(FIELDS.length);
    expect(res.body.data.summary.neverFillable).toBeGreaterThanOrEqual(3);
    const pw = res.body.data.fields.find((f: any) => f.fieldId === 'account-password');
    expect(pw.category).toBe('password');
    expect(pw.fillable).toBe(false);
  });

  it('matches page fields to vault keys without returning any value', async () => {
    const descriptors = new FakeVault().describeProfileForAI('demo-traveller');
    const res = await request(app)
      .post('/api/vault/match')
      .send({ fields: FIELDS, profileDescriptors: descriptors });
    expect(res.status).toBe(200);
    expect(res.body.data.standardKeysWithValues).toContain('contact.email');
    // The whole response must be value-free.
    const body = JSON.stringify(res.body);
    expect(body).not.toContain('priya.raman@example.com');
    expect(body).not.toContain('Z4821907');
  });

  it('rejects a malformed request with field-level detail', async () => {
    const res = await request(app).post('/api/form/analyze').send({ fields: [] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
  });

  it('has no endpoint that returns a profile value for filling', async () => {
    for (const path of ['/api/fill/approve', '/api/fill/preview']) {
      const res = await request(app).post(path).send({});
      expect(res.status).toBe(404);
    }
  });

  it('404s an unknown endpoint with a predictable envelope', async () => {
    const res = await request(app).get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body.ok).toBe(false);
  });
});
