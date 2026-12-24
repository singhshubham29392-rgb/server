import { app, init } from '../server.js';
let ready;
export default async function handler(req, res) {
  try {
    ready ||= init();
    await ready;
    return app(req, res);
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Database initialization failed' });
  }
}
