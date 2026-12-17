const express = require('express');

const app = express();

const cart = [
  { id: 1, name: 'Wireless Mouse', price: 19.99, quantity: 2 },
  { id: 2, name: 'Mechanical Keyboard', price: 79.5, quantity: 1 },
  { id: 3, name: 'USB-C Cable', price: 9.99, quantity: 3 },
];

app.get('/', (req, res) => {
  res.json({ name: 'node-shop', endpoints: ['/', '/products', '/health'] });
});

app.get('/products', (req, res) => {
  const total = cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
  res.json({ items: cart, count: cart.length, total: Number(total.toFixed(2)) });
});

app.get('/health', (req, res) => {
  res.json({ status: 'UP', uptime: process.uptime(), timestamp: new Date().toISOString() });
});

module.exports = app;
