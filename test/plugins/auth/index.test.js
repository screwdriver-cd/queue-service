'use strict';

const chai = require('chai');
const { assert, expect } = chai;
const hapi = require('@hapi/hapi');
const { generateKeyPairSync } = require('crypto');
const jwt = require('jsonwebtoken');
const { validate: validateUuid, version: uuidVersion } = require('uuid');

describe('auth plugin test', () => {
    let plugin;
    let authPlugin;
    let server;
    const jwtPrivateKey = 'test key';
    const jwtPublicKey = 'test public key';
    const jwtSDApiPublicKey = 'test api pubclic key';

    beforeEach(async () => {
        /* eslint-disable global-require */
        plugin = require('../../../plugins/auth');
        authPlugin = require('hapi-auth-jwt2');
        /* eslint-enable global-require */
        server = new hapi.Server({
            port: 1234
        });

        await server.register({ plugin: authPlugin });
        await server.register({
            plugin,
            options: {
                jwtPrivateKey,
                jwtPublicKey,
                jwtSDApiPublicKey
            }
        });
    });

    afterEach(() => {
        server = null;
    });

    describe('constructor', () => {
        it('registers the auth plugin', () => {
            assert.isOk(server.registrations.auth);
        });

        it('registers the hapi-auth-jwt2 plugin', () => {
            assert.isOk(server.registrations['hapi-auth-jwt2']);
        });
    });

    it('throws exception when config not passed', async () => {
        const testServer = new hapi.Server({
            port: 1234
        });

        await testServer.register({ plugin: authPlugin });

        try {
            await testServer.register({
                plugin,
                options: {}
            });
        } catch (err) {
            assert.exists(err, 'Invalid config for plugin-auth');
        }
    });

    describe('generate profiles', () => {
        beforeEach(() => {
            server = new hapi.Server({
                port: 1234
            });
            server.register({ plugin: authPlugin });
            server.register({
                plugin,
                options: {
                    jwtPrivateKey,
                    jwtPublicKey,
                    jwtSDApiPublicKey,
                    admins: ['github:batman', 'batman']
                }
            });
        });

        it('adds environment', async () => {
            const newServer = new hapi.Server({
                port: 1234
            });

            await newServer.register({ plugin: authPlugin });
            await newServer.register({
                plugin,
                options: {
                    jwtPrivateKey,
                    jwtPublicKey,
                    jwtSDApiPublicKey,
                    jwtEnvironment: 'beta'
                }
            });

            const profile = newServer.plugins.auth.generateProfile('batman', 'github:github.com', ['user'], {});

            expect(profile.environment).to.equal('beta');
        });

        it('adds admin scope for admins', () => {
            const profile = server.plugins.auth.generateProfile('batman', 'github:github.com', ['user'], {});

            expect(profile.username).to.contain('batman');
            expect(profile.scmContext).to.contain('github:github.com');
            expect(profile.scope).to.contain('user');
            expect(profile.scope).to.contain('admin');
            expect(profile.environment).to.equal(undefined);
        });

        it('does not add admin scope for non-admins', () => {
            const profile = server.plugins.auth.generateProfile('robin', 'github:mygithub.com', ['user'], {});

            expect(profile.username).to.contain('robin');
            expect(profile.scmContext).to.contain('github:mygithub.com');
            expect(profile.scope).to.contain('user');
            expect(profile.scope).to.not.contain('admin');
            expect(profile.environment).to.equal(undefined);
        });
    });
});

describe('generate tokens', () => {
    let server;
    let privateKey;
    let publicKey;
    let apiPrivateKey;
    let apiPublicKey;

    before(async () => {
        ({ privateKey, publicKey } = generateKeyPairSync('rsa', {
            modulusLength: 2048,
            publicKeyEncoding: { type: 'spki', format: 'pem' },
            privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
        }));
        ({ privateKey: apiPrivateKey, publicKey: apiPublicKey } = generateKeyPairSync('rsa', {
            modulusLength: 2048,
            publicKeyEncoding: { type: 'spki', format: 'pem' },
            privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
        }));

        server = new hapi.Server();
        /* eslint-disable global-require */
        await server.register({ plugin: require('hapi-auth-jwt2') });
        await server.register({
            plugin: require('../../../plugins/auth'),
            options: {
                jwtPrivateKey: privateKey,
                jwtPublicKey: publicKey,
                jwtSDApiPublicKey: apiPublicKey
            }
        });
        /* eslint-enable global-require */
        server.route({
            method: 'GET',
            path: '/protected',
            options: { auth: 'token' },
            handler: () => 'ok'
        });
    });

    after(async () => {
        await server.stop();
    });

    it('signs RS256 tokens with unique UUID v4 IDs and verifies them through Hapi', async () => {
        const profile = server.plugins.auth.generateProfile('user', 'github:github.com', ['user'], {
            pipelineId: 1,
            service: 'queue',
            jobId: 3
        });
        const token = server.plugins.auth.generateToken(profile, 1);
        const anotherToken = server.plugins.auth.generateToken(profile, 1);
        const payload = jwt.verify(token, publicKey, { algorithms: ['RS256'] });
        const anotherPayload = jwt.verify(anotherToken, publicKey, { algorithms: ['RS256'] });

        assert.equal(payload.username, 'user');
        assert.equal(payload.scmContext, 'github:github.com');
        assert.deepEqual(payload.scope, ['user']);
        assert.equal(payload.pipelineId, 1);
        assert.equal(payload.service, 'queue');
        assert.equal(payload.jobId, 3);
        assert.equal(payload.exp - payload.iat, 60);
        assert.isTrue(validateUuid(payload.jti));
        assert.equal(uuidVersion(payload.jti), 4);
        assert.notEqual(payload.jti, anotherPayload.jti);

        const response = await server.inject({
            method: 'GET',
            url: '/protected',
            headers: { authorization: `Bearer ${token}` }
        });

        assert.equal(response.statusCode, 200);
    });

    it('uses a one-hour expiry when no timeout is specified', () => {
        const token = server.plugins.auth.generateToken({ scope: ['user'] });
        const payload = jwt.verify(token, publicKey, { algorithms: ['RS256'] });

        assert.equal(payload.exp - payload.iat, 60 * 60);
    });

    it('rejects a token with a modified signature', async () => {
        const profile = server.plugins.auth.generateProfile('user', 'github:github.com', ['user']);
        const token = server.plugins.auth.generateToken(profile, 1);
        const [header, payload, signature] = token.split('.');
        const modifiedSignature = `${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
        const modifiedToken = `${header}.${payload}.${modifiedSignature}`;

        assert.throws(() => jwt.verify(modifiedToken, publicKey, { algorithms: ['RS256'] }), /invalid signature/);

        const response = await server.inject({
            method: 'GET',
            url: '/protected',
            headers: { authorization: `Bearer ${modifiedToken}` }
        });

        assert.equal(response.statusCode, 401);
    });

    it('accepts a token signed with the Screwdriver API key', async () => {
        const token = jwt.sign({ username: 'api-user', scope: ['user'] }, apiPrivateKey, {
            algorithm: 'RS256',
            expiresIn: 60
        });
        const response = await server.inject({
            method: 'GET',
            url: '/protected',
            headers: { authorization: `Bearer ${token}` }
        });

        assert.equal(response.statusCode, 200);
    });
});
