'use strict';

// The dashboard as a browser uses it: real Hapi server, real Socket.IO client, metrics from Node.js itself.
const http = require('http');
const Hapi = require('@hapi/hapi');
const { expect } = require('chai');
const proxyquire = require('proxyquire');
const sinon = require('sinon');
const { io: connect } = require('socket.io-client');

describe('Live dashboard without the native addon', function () {
    let server;
    let client;
    let warn;

    before(async function () {
        warn = sinon.stub(console, 'warn');
        const { monitor } = proxyquire('../../index', { appmetrics: null });
        server = Hapi.server({ port: 0, host: '127.0.0.1' });
        server.route({ method: 'GET', path: '/orders', handler: () => 'ok' });
        await monitor({ server, title: 'Orders' });
        await server.start();
        client = connect(server.info.uri, { path: '/appmetrics-dash/socket.io', transports: ['websocket'] });
    });

    after(async function () {
        client.close();
        await server.stop({ timeout: 100 });
        warn.restore();
    });

    const next = event => new Promise(resolve => client.once(event, data => resolve(JSON.parse(data))));

    it('should say that it is using the built-in metrics', function () {
        expect(warn.calledOnce).to.equal(true);
        expect(warn.firstCall.args[0]).to.include('using Node.js built-in metrics');
    });

    it('should serve the Socket.IO client where the page asks for it', async function () {
        const res = await new Promise((resolve, reject) => http.get(`${server.info.uri}/appmetrics-dash/socket.io/socket.io.js`, resolve).on('error', reject));
        res.resume();
        expect(res.statusCode).to.equal(200);
    });

    it('should send process and traffic metrics to the page', async function () {
        const events = Promise.all(['title', 'cpu', 'memory', 'loop', 'http', 'http-urls'].map(next));
        client.emit('connected');
        http.get(`${server.info.uri}/orders?token=secret`, res => res.resume());
        const [title, cpu, memory, loop, web, urls] = await events;
        expect(title.title).to.equal('Orders');
        expect(cpu.process).to.be.within(0, 1);
        expect(cpu.system).to.be.within(0, 1);
        expect(memory.physical).to.be.above(0);
        expect(memory.physical_used + memory.physical_free).to.equal(memory.physical_total);
        expect(loop.minimum).to.be.at.least(0);
        expect(loop.maximum).to.be.at.least(loop.average);
        expect(web.total).to.be.at.least(1);
        expect(urls.map(entry => entry.url)).to.include('/orders');
        expect(JSON.stringify(urls)).to.not.include('secret');
    });

    it('should refuse a heap dump instead of failing silently', async function () {
        const answer = new Promise(resolve => client.once('heapdump', resolve));
        client.emit('heapdump');
        expect(await answer).to.deep.equal({ error: 'Failed to generate heapdump' });
    });
});
