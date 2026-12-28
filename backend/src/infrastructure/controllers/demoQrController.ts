import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { DemoCheckoutException } from '../../domain/exceptions/DemoCheckoutException';
import { accessQr, issueQr, QrError } from '../demoCheckout/qrService';
import * as rtMod from '../maintenance/demoSandboxRuntime';

function object(body: unknown): body is Record<string, unknown> {
  return !!body && typeof body === 'object' && !Array.isArray(body);
}

function handler(action: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return (req, res, next: NextFunction) => {
    void action(req, res).catch((error: unknown) => {
      if (error instanceof QrError)
        return void res.status(error.status).json({ error: 'QR request invalid or unavailable' });
      if (error instanceof DemoCheckoutException && error.code === 'SANDBOX_RESET')
        return void res.status(409).json({ error: 'QR request invalid or unavailable' });
      next(error);
    });
  };
}

export const demoQrController = {
  issue: handler(async (req, res) => {
    const runtime = rtMod.getActiveDemoSandboxRuntime();
    if (!runtime || !req.sandbox || !req.user) throw new QrError(401);
    if (
      (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0') ||
      req.headers['transfer-encoding'] !== undefined ||
      (req.body !== undefined && (!object(req.body) || Object.keys(req.body).length !== 0))
    )
      throw new QrError(400);
    const id = String(req.params.id);
    if (!/^[1-9]\d{0,8}$/.test(id)) throw new QrError(404);
    res.json(await issueQr(runtime, req.sandbox, req.user.userId, Number(id)));
  }),
  preview: handler(async (req, res) => {
    const runtime = rtMod.getActiveDemoSandboxRuntime();
    if (!runtime) throw new QrError(404);
    if (
      !object(req.body) ||
      Object.keys(req.body).length !== 1 ||
      typeof req.body.token !== 'string'
    )
      throw new QrError(400);
    res.json(await accessQr(runtime, req.body.token));
  }),
  resolve: handler(async (req, res) => {
    const runtime = rtMod.getActiveDemoSandboxRuntime();
    if (!runtime) throw new QrError(404);
    if (
      !object(req.body) ||
      Object.keys(req.body).length !== 2 ||
      typeof req.body.token !== 'string' ||
      (req.body.outcome !== 'approved' && req.body.outcome !== 'rejected')
    )
      throw new QrError(400);
    res.json(await accessQr(runtime, req.body.token, req.body.outcome));
  }),
};
