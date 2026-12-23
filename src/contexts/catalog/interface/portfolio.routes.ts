import { Router, Request } from 'express';
import { PortfolioService } from '../application/PortfolioService';
import { optionalAuth } from '../../../shared/middleware/auth.middleware';
import { Errors } from '../../../shared/errors/AppError';
import { PORTFOLIO_CATEGORIES, PortfolioQuery } from '../domain/Portfolio';

function text(req: Request, key: string, max=100): string {
  const value=req.query[key]; if(value===undefined)return '';
  if(typeof value!=='string'||value.length>max) throw Errors.validation({field:key});
  return value.trim();
}
export function portfolioRouter(service: PortfolioService): Router {
  const router=Router();
  router.get('/',optionalAuth,async(req,res,next)=>{
    try {
      const category=text(req,'category'); const sort=text(req,'sort')||'recommend';
      const limit=Number(text(req,'limit')||24);
      const collection=text(req,'collection')||'all';
      if(!['all','vacancy','deal'].includes(collection))throw Errors.validation({field:'collection'});
      if(category&&!(PORTFOLIO_CATEGORIES as readonly string[]).includes(category))throw Errors.validation({field:'category'});
      if(!['recommend','latest'].includes(sort)||!Number.isInteger(limit)||limit<1||limit>48)throw Errors.validation();
      const anchorShop=text(req,'anchorShop',30);
      if(anchorShop && !/^\d+$/.test(anchorShop))throw Errors.validation({field:'anchorShop'});
      const query:PortfolioQuery={category,anchorShop,collection:collection as PortfolioQuery['collection'],sort:sort as PortfolioQuery['sort'],region:text(req,'region',40),
        search:text(req,'search',80),shopId:text(req,'shopId',30),interests:text(req,'interests').split(',').filter(Boolean),limit};
      res.set('Cache-Control','private, no-store');
      res.json(await service.list(query,text(req,'cursor',4096)||undefined,req.user?.sub));
    } catch(error){next(error);}
  });
  // Must stay before /:id.
  router.get('/deal-counts',async(_req,res,next)=>{
    try {
      const counts=await service.dealCounts();
      res.set('Cache-Control','public, max-age=60');
      res.json(counts);
    } catch(error){next(error);}
  });
  router.get(['/:id/thumbnail/480','/:id/thumbnail/480/:revision'],async(req,res,next)=>{
    res.set('Cache-Control','no-store');
    res.set('Cross-Origin-Resource-Policy','cross-origin');
    try {
      if(!/^\d{1,30}:[A-Za-z0-9_-]{1,64}:[a-f0-9]{64}$/.test(req.params.id))throw Errors.notFound();
      if(req.params.revision&&!/^[a-f0-9]{64}$/.test(req.params.revision))throw Errors.notFound();
      const body=await service.thumbnail(req.params.id,req.params.revision);
      // Revalidate eligibility at the origin at least every five minutes.
      res.set('Cache-Control','public, max-age=300, s-maxage=300');
      res.set('Timing-Allow-Origin','*');
      res.type('image/webp').send(body);
    }catch(error){next(error);}
  });
  router.get('/:id/image',async(req,res,next)=>{
    try {if(!/^\d{1,30}:[A-Za-z0-9_-]{1,64}:[a-f0-9]{64}$/.test(req.params.id))throw Errors.notFound();
      res.set('Cross-Origin-Resource-Policy','cross-origin');
      res.set('Cache-Control','private, no-store');res.redirect(302,await service.image(req.params.id));
    }catch(error){next(error);}
  });
  router.get('/:id',async(req,res,next)=>{
    try {if(!/^\d{1,30}:[A-Za-z0-9_-]{1,64}:[a-f0-9]{64}$/.test(req.params.id))throw Errors.notFound();
      res.set('Cache-Control','private, no-store');res.json(await service.detail(req.params.id));
    }catch(error){next(error);}
  });
  return router;
}
