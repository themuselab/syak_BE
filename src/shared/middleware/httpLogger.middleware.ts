import pinoHttp from 'pino-http';
import { logger } from '../logger';
const safeUrl = (url: string | undefined) => url?.includes('/auth/web/') ? url.split('?')[0] : url;

export const httpLogger = pinoHttp({
  logger,
  customLogLevel(req, res, err) {
    if (err || res.statusCode >= 500) return 'error';
    if (res.statusCode >= 400) return 'warn';
    return 'info';
  },
  customSuccessMessage(req, res) {
    return `${req.method} ${safeUrl(req.url)} ${res.statusCode}`;
  },
  customErrorMessage(req, res, err) {
    return `${req.method} ${safeUrl(req.url)} ${res.statusCode} — ${err.message}`;
  },
  serializers: {
    req(req) {
      return { method: req.method, url: safeUrl(req.url) };
    },
    res(res) {
      return { statusCode: res.statusCode };
    },
  },
});
