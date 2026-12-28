'use strict';

// A small shop API that sends requests to itself, so the dashboard has something to show.
// Run: node example/shop.js   Port: PORT, or 3000. It listens on 127.0.0.1 only.
const http = require('http');
const Hapi = require('@hapi/hapi');
const { monitor } = require('../index');

const host = '127.0.0.1';
const server = Hapi.server({ host, port: process.env.PORT || 3000 });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Route and typical answer time, in milliseconds
const routes = { '/products': 12, '/products/{id}': 6, '/search': 45, '/cart': 20, '/checkout': 80 };
const visits = ['/products', '/products/7', '/search?q=mug', '/search?q=lamp', '/cart', '/checkout'];

for (const [path, ms] of Object.entries(routes)) {
    server.route({
        method: 'GET',
        path,
        handler: async () => {
            await wait(ms * (0.6 + Math.random()));
            return { ok: true };
        }
    });
}

function sendTraffic(agent) {
    const total = 1 + Math.floor(Math.random() * 8);
    for (let i = 0; i < total; i++) {
        const path = visits[Math.floor(Math.random() * visits.length)];
        http.get({ host, port: server.info.port, path, agent }, (response) => response.resume());
    }
}

(async () => {
    await monitor({ server, title: 'Shop API' });
    await server.start();
    setInterval(sendTraffic, 80, new http.Agent({ keepAlive: true, maxSockets: 20 }));
    console.log(`Dashboard: ${server.info.uri}/appmetrics-dash/`);
})().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
