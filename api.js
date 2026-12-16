'use strict';

// Netlify Functions 入口：把 Express 整个应用挂到一个函数上
const serverless = require('serverless-http');
const { app, ready } = require('../../app');

const FN_PREFIX = '/.netlify/functions/api';
const inner = serverless(app);

exports.handler = async (event, context) => {
  // 第一次请求时建表；失败也继续，交给具体接口返回错误
  await ready;

  // Netlify 把 /api/xxx 转发到 /.netlify/functions/api/xxx，
  // Express 里注册的是 /api/xxx，这里补回去
  let p = event.path || '/';
  if (p.startsWith(FN_PREFIX)) {
    const rest = p.slice(FN_PREFIX.length) || '/';
    p = '/api' + (rest.startsWith('/') ? rest : '/' + rest);
    event.path = p;
    if (typeof event.rawUrl === 'string') {
      event.rawUrl = p + (event.rawQuery ? '?' + event.rawQuery : '');
    }
  }
  return inner(event, context);
};
