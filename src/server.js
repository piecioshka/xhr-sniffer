'use strict';

const http = require('http');
const https = require('https');
const { formatter } = require('./common');

const MAX_HTTP_METHOD_NAME = 6;

// Every patched function: `module.name` is used as the log label.
const TARGETS = [
    { module: http, moduleName: 'http', name: 'request' },
    { module: http, moduleName: 'http', name: 'get' },
    { module: https, moduleName: 'https', name: 'request' },
    { module: https, moduleName: 'https', name: 'get' }
];

let originals = null;

function requestUrl(req, protocol) {
    const host = req.getHeader('host') || req.host || '';
    return `${req.protocol || protocol}//${host}${req.path}`;
}

function logLine(req, label, protocol, status, startTime) {
    return formatter({
        label,
        method: (req.method || 'GET').padEnd(MAX_HTTP_METHOD_NAME),
        status,
        url: requestUrl(req, protocol),
        duration: Date.now() - startTime
    });
}

// Only observes the request: arguments, callbacks and errors are left as they
// are, so the caller gets exactly what the original function returns.
function observe(req, label, protocol, startTime) {
    req.once('response', (res) => {
        let logged = false;
        const log = () => {
            if (!logged) {
                logged = true;
                console.log(
                    logLine(req, label, protocol, res.statusMessage, startTime)
                );
            }
        };
        res.once('end', log);
        res.once('close', log);
    });

    req.on('error', (error) => {
        console.error(
            logLine(
                req,
                label,
                protocol,
                error.code || error.message,
                startTime
            )
        );
        // Without other listeners Node would crash on this error; keep that.
        if (req.listenerCount('error') === 1) {
            throw error;
        }
    });
}

function sniff(original, label, protocol) {
    return function sniffedRequest(...args) {
        const startTime = Date.now();
        // eslint-disable-next-line no-invalid-this -- keep the caller's receiver
        const req = original.apply(this, args);
        observe(req, label, protocol, startTime);
        return req;
    };
}

module.exports = {
    install() {
        if (originals) {
            return;
        }
        originals = TARGETS.map((target) => target.module[target.name]);
        TARGETS.forEach((target, index) => {
            target.module[target.name] = sniff(
                originals[index],
                `${target.moduleName}.${target.name}`,
                `${target.moduleName}:`
            );
        });
    },
    uninstall() {
        if (!originals) {
            return;
        }
        TARGETS.forEach((target, index) => {
            target.module[target.name] = originals[index];
        });
        originals = null;
    }
};
