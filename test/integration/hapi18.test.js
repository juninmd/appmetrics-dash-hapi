'use strict';

// Runs the adapter against a real Hapi 18 server. The mock-based suites cannot catch
// Hapi-version drift (register() signature, onPreResponse toolkit), so this one does.
const EventEmitter = require('events');
const Hapi = require('hapi');
const { expect } = require('chai');
const sinon = require('sinon');
const { format } = require('util');
const { monitor } = require('../../index');

describe('Monitor against a real Hapi 18 server', function () {
    let server;

    function fakeAppmetrics() {
        const monitoring = Object.assign(new EventEmitter(), {
            getEnvironment: () => ({}),
            enable: () => {},
            disable: () => {}
        });
        return { monitor: () => monitoring, writeSnapshot: () => {} };
    }

    beforeEach(async function () {
        server = Hapi.server({ port: 0 });
        await monitor({ server, appmetrics: fakeAppmetrics() });
        await server.initialize();
    });

    afterEach(async function () {
        await server.stop();
    });

    it('should serve the dashboard index from the public directory', async function () {
        const res = await server.inject({ method: 'GET', url: '/appmetrics-dash/index.html' });
        expect(res.statusCode).to.equal(200);
        expect(res.headers['x-frame-options']).to.equal('DENY');
    });

    it('should apply security headers to error responses too', async function () {
        const res = await server.inject({ method: 'GET', url: '/no-such-route' });
        expect(res.statusCode).to.equal(404);
        expect(res.headers['x-content-type-options']).to.equal('nosniff');
    });

    it('should resolve register() without a callback, as Hapi 18 requires', async function () {
        const fresh = Hapi.server({ port: 0 });
        const result = monitor({ server: fresh, appmetrics: fakeAppmetrics() });
        expect(result).to.be.an.instanceOf(Promise);
        await result;
        await fresh.stop();
    });

    it('should work in an application that already registered inert', async function () {
        const fresh = Hapi.server({ port: 0 });
        await fresh.register(require('inert'));
        await monitor({ server: fresh, appmetrics: fakeAppmetrics() });
        const res = await fresh.inject('/appmetrics-dash/index.html');
        expect(res.statusCode).to.equal(200);
    });

    it('should say why the dashboard did not start and let the application go on', async function () {
        const errors = sinon.stub(console, 'error');
        const fresh = Hapi.server({ port: 0 });
        try {
            const broken = {
                monitor: () => {
                    throw new Error("Cannot find module './appmetrics.node'\nRequire stack:\n- /app/index.js");
                }
            };
            await monitor({ server: fresh, appmetrics: broken });
        } finally {
            errors.restore();
        }
        expect(errors.calledOnce).to.equal(true);
        const line = format(...errors.firstCall.args);
        expect(line).to.equal("appmetrics-dash-hapi: dashboard not started: Cannot find module './appmetrics.node'");
        fresh.route({ method: 'GET', path: '/', handler: () => 'ok' });
        expect((await fresh.inject('/')).statusCode).to.equal(200);
    });
});
