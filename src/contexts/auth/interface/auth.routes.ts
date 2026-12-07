import { Router, urlencoded } from 'express';
import { AuthController } from './AuthController';
import { requireAuth } from '../../../shared/middleware/auth.middleware';

export function authRouter(controller: AuthController): Router {
  const router = Router();

  router.get('/web/:provider/start', controller.webStart);
  router.get('/web/:provider/callback', controller.webCallback);
  router.post('/web/:provider/callback', urlencoded({extended:false,limit:'16kb'}), controller.webCallback);

  router.post('/review/login', controller.loginReview);
  router.post('/:provider',      controller.login);                   // CA-002 CA-003 CA-004
  router.post('/link/:provider', requireAuth, controller.link);       // CA-002 CA-003 CA-004 (추가 소셜 연동)
  router.post('/token/refresh',  controller.refresh);                 // SO-001a
  router.delete('/signout',      requireAuth, controller.logout);

  return router;
}
