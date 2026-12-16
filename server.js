'use strict';

// 本地 / Docker 启动入口：npm start
const { app, ready } = require('./app');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';

ready.then(() => {
  app.listen(PORT, HOST, () => {
    console.log(`本地服务已启动：http://localhost:${PORT}`);
  });
});
