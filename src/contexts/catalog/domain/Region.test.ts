import express from 'express';
import request from 'supertest';
import { Pool } from 'pg';
import { countDeals, inRegion, provinceOf, regionSql } from './Region';
import { PortfolioQuery } from './Portfolio';
import { PgPortfolioRepository, rankPhotos } from '../infrastructure/PgPortfolioRepository';
import { portfolioRouter } from '../interface/portfolio.routes';
import { PortfolioService } from '../application/PortfolioService';
import { IPortfolioRepository } from '../ports/IPortfolioRepository';

const query:PortfolioQuery={category:'',region:'',search:'',shopId:'',sort:'latest',interests:[],limit:24};

test.each([
  ['강남구','서울'],['중구','서울'],['부산 중구','부산'],['대구 군위군','대구'],['광주 북구','광주'],['광주시','경기'],
  ['수원시','경기'],['청주시','충북'],['천안시','충남'],['전주시','전북'],['여수시','전남'],['포항시','경북'],['창원시','경남'],
  ['세종시','세종'],['제주시','제주'],['고성군',undefined],['모르는구',undefined],['',undefined],[null,undefined],
])('%s belongs to %s',(gu,province)=>expect(provinceOf(gu)).toBe(province));

test('a district stays an exact match and a province covers its districts',()=>{
  expect(inRegion('중구','중구')).toBe(true);
  expect(inRegion('부산 중구','중구')).toBe(false);
  expect(inRegion('부산 중구','부산')).toBe(true);
  expect(inRegion('광주시','광주')).toBe(false);
  expect(inRegion('광주시','광주시')).toBe(true);
  expect(inRegion('광주 북구','광주시')).toBe(false);
  expect(inRegion(null,'서울')).toBe(false);
  expect(inRegion(null,'')).toBe(true);
  expect(inRegion('toString','toString')).toBe(true);
});
test('SQL values describe the same region as the in-memory filter',()=>{
  expect(regionSql('강남구')).toEqual({labels:['강남구'],prefix:null});
  expect(regionSql('광주').prefix).toBe('광주 %');
  expect(regionSql('광주').labels).not.toContain('광주시');
  expect(regionSql('충북').labels).toContain('청주시');
});
test('the feed expands a province in both the filter and its center',()=>{
  const at='2026-01-01T00:00:00.000000Z';
  const gus={1:'강남구',2:'중구',3:'부산 중구',4:'광주시',5:'광주 북구'};
  const shops=new Map(Object.entries(gus).map(([id,gu])=>[id,{id,name:'샵',gu,lat:37,lng:127,is_partner:false,min_price:1,review_count:1,rating:4.5}]));
  const photos=Object.keys(gus).map(shop=>({id:`${shop}:p`,shop,category:'네일',at,name:null,price:null}));
  const ids=(region:string,sort:PortfolioQuery['sort']='latest')=>
    rankPhotos(photos,shops,[],{},{...query,region,sort},'2026-01-02T00:00:00Z').map(row=>row.id.split(':')[0]).sort();
  expect(ids('서울')).toEqual(['1','2']);
  expect(ids('서울','recommend')).toEqual(['1','2']);
  expect(ids('광주')).toEqual(['5']);
  expect(ids('경기')).toEqual(['4']);
  expect(ids('중구')).toEqual(['2']);
  expect(ids('')).toHaveLength(5);
});
test('the shop gallery query receives the expanded region',async()=>{
  const db={query:jest.fn().mockResolvedValue({rows:[]})};
  await new PgPortfolioRepository(db as unknown as Pool).list({...query,shopId:'1',region:'부산'},'2026-01-02T00:00:00Z');
  const [sql,params]=db.query.mock.calls[0];
  expect(sql).toContain('s.gu=ANY($9::text[]) OR s.gu LIKE $10::text');
  expect(params).toHaveLength(10);
  expect(params[8]).toEqual(['부산']);
  expect(params[9]).toBe('부산 %');
});
test('deal counts are grouped once per shop region, including unmapped labels in the total only',()=>{
  expect(countDeals([{region:'강남구',count:2},{region:'중구',count:1},{region:'부산 중구',count:3},{region:'고성군',count:1},{region:null,count:1}]))
    .toEqual({total:8,provinces:{서울:3,부산:3},districts:{강남구:2,중구:1,'부산 중구':3,고성군:1}});
});
test('GET /deal-counts is public, cached and not swallowed by /:id',async()=>{
  const repo={dealShops:jest.fn().mockResolvedValue([{region:'강남구',count:2}])};
  const stored=new Map<string,unknown>();
  const cache={get:async<T>(key:string)=>(stored.get(key) as T)??null,set:async(key:string,value:unknown)=>{stored.set(key,value);},del:async()=>{}};
  const service=new PortfolioService(repo as unknown as IPortfolioRepository,'secret','bucket',async()=>'',cache);
  const app=express().use('/portfolios',portfolioRouter(service));
  const response=await request(app).get('/portfolios/deal-counts');
  expect(response.status).toBe(200);
  expect(response.headers['cache-control']).toBe('public, max-age=60');
  expect(response.body).toEqual({total:2,provinces:{서울:2},districts:{강남구:2}});
  await request(app).get('/portfolios/deal-counts');
  expect(repo.dealShops).toHaveBeenCalledTimes(1);
});
