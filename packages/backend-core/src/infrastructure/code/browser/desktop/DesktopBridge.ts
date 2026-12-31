import type { RequestHandler } from 'express';
import { CodeError } from '../../../../modules/code/domain/Session.js';
import type { DesktopShares } from './DesktopShares.js';

export function pollDesktop(desktop: Pick<DesktopShares, 'poll'>): RequestHandler {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      res.json(await desktop.poll(req.body));
    } catch (error) {
      // Only authenticated requests can reach a share conflict. A retiring
      // desktop may still be completing its final exchange.
      const status = error instanceof CodeError && error.status === 409 ? 409 : 403;
      res.status(status).json({ error: 'Tab sharing unavailable.' });
    }
  };
}
