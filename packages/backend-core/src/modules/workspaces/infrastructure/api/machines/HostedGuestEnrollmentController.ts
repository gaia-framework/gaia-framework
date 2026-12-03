import type { Request, Response } from 'express';
import { HostedGuestEnrollmentDenied, type HostedGuestEnrollmentService } from '../../../application/services/computers/HostedGuestEnrollmentService.js';
import { hostedGuestEnrollmentRequest } from './requests/HostedGuestEnrollmentRequest.js';

export class HostedGuestEnrollmentController {
  constructor(private readonly service: HostedGuestEnrollmentService) { }

  async issue(req: Request, res: Response, mode: 'initialize' | 'enroll') {
    const authorization = req.header('Authorization') ?? '';
    const bearer = /^Bearer ([A-Za-z0-9_.-]{1,16384})$/.exec(authorization);
    if (!bearer) {
      res.status(401).json({ code: 'guest_identity_required' });
      return;
    }
    const input = hostedGuestEnrollmentRequest.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ code: 'machine_invalid_request' });
      return;
    }
    try { res.status(201).json(mode === 'initialize' ? await this.service.initialize(bearer[1]!, input.data) : await this.service.issue(bearer[1]!, input.data)); }
    catch (error) {
      if (error instanceof HostedGuestEnrollmentDenied) {
        res.status(403).json({ code: 'hosted_guest_refused' });
        return;
      }
      res.status(503).json({ code: 'machine_authority_unavailable' });
    }
  }
}
