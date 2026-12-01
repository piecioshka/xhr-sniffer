import {
    describe,
    it,
    expect,
    vi,
    beforeAll,
    afterAll,
    afterEach
} from 'vitest';

import http from 'node:http';
import https from 'node:https';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import nock from 'nock';

import sniffer from './server.js';

const serverEntry = fileURLToPath(new URL('./server.js', import.meta.url));

function listen(server) {
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve(server.address().port));
    });
}

function close(server) {
    return new Promise((resolve) => server.close(() => resolve()));
}

// Resolves with the response once its body has been fully read.
function readBody(res) {
    return new Promise((resolve) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve(body));
    });
}

function waitForLogs(logger, count) {
    return vi.waitFor(() => expect(logger).toHaveBeenCalledTimes(count));
}

describe('xhr-sniffer (Node.js)', () => {
    let server;
    let port;
    let base;
    let logger;

    beforeAll(async () => {
        server = http.createServer((req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            res.end(`${req.method} ${req.url}`);
        });
        port = await listen(server);
        base = `http://127.0.0.1:${port}`;
    });

    afterAll(async () => {
        await close(server);
    });

    afterEach(() => {
        sniffer.uninstall();
        nock.cleanAll();
        vi.restoreAllMocks();
    });

    function spyLog() {
        logger = vi.spyOn(console, 'log').mockImplementation(() => {});
        return logger;
    }

    it('should not log before install()', async () => {
        spyLog();
        await new Promise((resolve) => {
            http.get(`${base}/before`, (res) => readBody(res).then(resolve));
        });
        expect(logger).not.toHaveBeenCalled();
    });

    it('should pass the real response to the callback of http.request(options, cb)', async () => {
        spyLog();
        sniffer.install();

        const res = await new Promise((resolve) => {
            http.request(
                { hostname: '127.0.0.1', port, path: '/a', method: 'POST' },
                resolve
            ).end();
        });

        expect(res.statusCode).toBe(200);
        expect(await readBody(res)).toBe('POST /a');
        await waitForLogs(logger, 1);

        const line = logger.mock.calls[0][0];
        expect(line).toContain('http.request');
        expect(line).toContain('POST');
        expect(line).toContain('OK');
        expect(line).toContain(`${base}/a`);
    });

    it('should support http.request(url, options, cb)', async () => {
        spyLog();
        sniffer.install();

        const res = await new Promise((resolve) => {
            http.request(`${base}/b`, { method: 'PUT' }, resolve).end();
        });

        expect(await readBody(res)).toBe('PUT /b');
        await waitForLogs(logger, 1);
        expect(logger.mock.calls[0][0]).toContain('PUT');
    });

    it('should log http.get', async () => {
        spyLog();
        sniffer.install();

        const res = await new Promise((resolve) => {
            http.get(`${base}/c`, resolve);
        });

        expect(await readBody(res)).toBe('GET /c');
        await waitForLogs(logger, 1);
        expect(logger.mock.calls[0][0]).toContain('http.get');
    });

    it('should log https.request and https.get', async () => {
        nock('https://example.org').get('/d').reply(200, 'd');
        nock('https://example.org').get('/e').reply(200, 'e');
        spyLog();
        sniffer.install();

        const first = await new Promise((resolve) => {
            https
                .request({ hostname: 'example.org', path: '/d' }, resolve)
                .end();
        });
        expect(await readBody(first)).toBe('d');

        const second = await new Promise((resolve) => {
            https.get('https://example.org/e', resolve);
        });
        expect(await readBody(second)).toBe('e');

        await waitForLogs(logger, 2);
        expect(logger.mock.calls[0][0]).toContain('https.request');
        expect(logger.mock.calls[0][0]).toContain('https://example.org/d');
        expect(logger.mock.calls[1][0]).toContain('https.get');
    });

    it('should log a request once when install() is called twice', async () => {
        spyLog();
        sniffer.install();
        sniffer.install();

        const res = await new Promise((resolve) => {
            http.get(`${base}/f`, resolve);
        });
        await readBody(res);
        await waitForLogs(logger, 1);
    });

    it('should restore the original functions on uninstall()', () => {
        const original = {
            httpRequest: http.request,
            httpGet: http.get,
            httpsRequest: https.request,
            httpsGet: https.get
        };

        sniffer.install();
        expect(http.request).not.toBe(original.httpRequest);
        sniffer.uninstall();

        expect(http.request).toBe(original.httpRequest);
        expect(http.get).toBe(original.httpGet);
        expect(https.request).toBe(original.httpsRequest);
        expect(https.get).toBe(original.httpsGet);
    });

    it("should leave connection errors to the caller's error handler", async () => {
        const closed = http.createServer();
        const closedPort = await listen(closed);
        await close(closed);

        const errorLogger = vi
            .spyOn(console, 'error')
            .mockImplementation(() => {});
        sniffer.install();

        const error = await new Promise((resolve) => {
            http.get(`http://127.0.0.1:${closedPort}/`).on('error', resolve);
        });

        expect(error.code).toBe('ECONNREFUSED');
        expect(errorLogger).toHaveBeenCalled();
    });

    it('should keep the default crash when the caller has no error handler', async () => {
        const closed = http.createServer();
        const closedPort = await listen(closed);
        await close(closed);

        const script = `
            require(process.argv[1]).install();
            require('http').get('http://127.0.0.1:' + process.argv[2] + '/');
        `;
        const result = await new Promise((resolve) => {
            execFile(
                process.execPath,
                ['-e', script, serverEntry, String(closedPort)],
                (error, stdout, stderr) => resolve({ error, stderr })
            );
        });

        expect(result.error).not.toBe(null);
        expect(result.stderr).toContain('ECONNREFUSED');
    });
});
