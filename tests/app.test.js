const request = require('supertest');
const app = require('../src/app');

describe('GET /', () => {
  it('lists the available endpoints', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.body.endpoints).toEqual(['/', '/products', '/health']);
  });
});

describe('GET /products', () => {
  it('returns the cart items with count and total', async () => {
    const res = await request(app).get('/products');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/json/);
    expect(Array.isArray(res.body.items)).toBe(true);
    expect(res.body.items.length).toBeGreaterThan(0);
    expect(res.body.count).toBe(res.body.items.length);
    res.body.items.forEach((item) => {
      expect(item).toEqual(
        expect.objectContaining({
          id: expect.any(Number),
          name: expect.any(String),
          price: expect.any(Number),
          quantity: expect.any(Number),
        })
      );
    });
    const expected = res.body.items.reduce((s, i) => s + i.price * i.quantity, 0);
    expect(res.body.total).toBeCloseTo(expected, 2);
  });
});

describe('GET /health', () => {
  it('reports status UP', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('UP');
    expect(typeof res.body.uptime).toBe('number');
    expect(new Date(res.body.timestamp).toString()).not.toBe('Invalid Date');
  });
});

describe('unknown route', () => {
  it('returns 404', async () => {
    const res = await request(app).get('/does-not-exist');
    expect(res.status).toBe(404);
  });
});
