'use strict';

const proxyquire = require('proxyquire');
const sinon = require('sinon');
const { expect } = require('chai');

describe('Monitor Integration', function () {
    let mod;
    let mockSocketIo;
    let mockAppmetrics;
    let mockMonitoring;
    let mockServer;
    let mockListener;

    beforeEach(async function () {
        mockSocketIo = sinon.stub();
        mockSocketIo.returns({
            emit: sinon.stub(),
            on: sinon.stub()
        });

        mockListener = { on: sinon.stub() };

        mockServer = {
            route: sinon.stub(),
            register: sinon.stub().resolves(),
            listener: mockListener
        };

        mockMonitoring = {
            getEnvironment: sinon.stub().returns({}),
            on: sinon.stub(),
            enable: sinon.stub(),
            disable: sinon.stub()
        };

        mockAppmetrics = {
            monitor: sinon.stub().returns(mockMonitoring),
            writeSnapshot: sinon.stub()
        };

        mod = proxyquire('../../index', {
            'socket.io': mockSocketIo,
            inert: {},
            appmetrics: mockAppmetrics,
            'appmetrics-dash': {}
        });
    });

    afterEach(function () {
        sinon.restore();
    });

    // monitor() resolve appmetrics/socket.io em tempo de execucao, entao o
    // proxyquire nao intercepta esses requires: injeta os mocks explicitamente.
    function monitorServer(options) {
        return mod.monitor(
            Object.assign(
                { appmetrics: mockAppmetrics, socketIo: mockSocketIo },
                options
            )
        );
    }

    it('should export monitor function', async function () {
        expect(mod).to.have.property('monitor');
        expect(mod.monitor).to.be.a('function');
    });

    it('should call server.register when monitor is invoked', async function () {
        await monitorServer({ server: mockServer });
        expect(mockServer.register.calledOnce).to.be.true;
    });

    it('should initialize socket.io after plugin registration', async function () {
        await monitorServer({ server: mockServer });
        expect(mockSocketIo.calledOnce).to.be.true;
        expect(mockSocketIo.firstCall.args[0]).to.equal(mockListener);
    });

    it('should handle Inert registration failure without throwing', async function () {
        var loggedMsg;
        var origLog = console.log;
        console.log = function (msg) { loggedMsg = msg; };

        mockServer.register = sinon.stub().rejects(new Error('Plugin not found'));
        await monitorServer({ server: mockServer });

        expect(loggedMsg.message).to.equal('Plugin not found');
        console.log = origLog;
    });

    // monitor() engole erros em try/catch: a rota registrada é o sinal real de sucesso.
    it('should accept monitor with minimal options', async function () {
        await monitorServer({ server: mockServer });
        expect(mockServer.route.calledOnce).to.be.true;
        expect(mockServer.route.firstCall.args[0].path).to.equal('/appmetrics-dash/{param*}');
    });

    it('should accept monitor with all custom options', async function () {
        await monitorServer({
            server: mockServer,
            url: '/custom/{param*}',
            title: 'My Metrics',
            docs: 'https://example.com'
        });
        expect(mockServer.route.calledOnce).to.be.true;
        expect(mockServer.route.firstCall.args[0].path).to.equal('/custom/{param*}');
    });

    it('should set up default route when no url specified', async function () {
        await monitorServer({ server: mockServer });
        expect(mockServer.route.firstCall.args[0].path).to.equal('/appmetrics-dash/{param*}');
    });

    it('should set up custom route when url specified', async function () {
        await monitorServer({ server: mockServer, url: '/custom/{param*}' });
        expect(mockServer.route.firstCall.args[0].path).to.equal('/custom/{param*}');
    });

    it('should support multiple server instances', async function () {
        const mockServer2 = {
            route: sinon.stub(),
            register: sinon.stub().resolves(),
            listener: { on: sinon.stub() }
        };

        await monitorServer({ server: mockServer });
        await monitorServer({ server: mockServer2 });

        expect(mockServer.route.calledOnce).to.be.true;
        expect(mockServer2.route.calledOnce).to.be.true;
    });
});
