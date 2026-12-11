'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const createFeedViewport = require('../feed-viewport.js');
const source = fs.readFileSync(path.join(__dirname, '../feed-viewport.js'), 'utf8');

function host(overrides) {
    return Object.assign({
        windowWidth: 390,
        windowHeight: 600,
        screenWidth: 390,
        screenHeight: 844,
        pixelRatio: 3,
        platform: 'ios',
        system: 'iOS'
    }, overrides);
}

function fixture(initial) {
    let info = initial;
    let calls = 0;
    const viewport = createFeedViewport({
        getSystemInfo() {
            calls += 1;
            if (info instanceof Error) throw info;
            return info;
        }
    });
    return {
        viewport,
        set(next) { info = next; },
        calls() { return calls; }
    };
}

function check(actual, expected) {
    for (const key of Object.keys(expected)) {
        assert.deepEqual(actual[key], expected[key], key);
    }
}

function noChange(actual, revision) {
    check(actual, { changed: false, geometryChanged: false, revision });
}

test('CommonJS exports the named factory; snapshots are lazy, plain and reference-stable', () => {
    assert.equal(typeof createFeedViewport, 'function');
    assert.equal(createFeedViewport.name, 'createFeedViewport');
    const f = fixture(host());
    const current = f.viewport.snapshot();
    assert.deepEqual(current, {
        width: null, height: null, dpr: null, basis: 'unavailable', revision: 0,
        changed: false, geometryChanged: false, system: null
    });
    assert.equal(Object.getPrototypeOf(current), Object.prototype);
    assert.equal(f.calls(), 0);
    assert.strictEqual(f.viewport.read(), current);
    assert.strictEqual(f.viewport.snapshot(), current);
    check(current, { width: 390, height: 600, dpr: 3, basis: 'window', revision: 1,
        changed: true, geometryChanged: true });
    assert.equal(f.calls(), 1);
    assert.strictEqual(f.viewport.read(), current);
    noChange(current, 1);
    f.viewport.snapshot();
    assert.equal(f.calls(), 2);
    assert.deepEqual(Object.keys(f.viewport).sort(), ['read', 'snapshot']);
});

test('constant screen never masks a late window change from feed to full game and back', () => {
    const f = fixture(host());
    check(f.viewport.read(), { width: 390, height: 600, revision: 1 });
    noChange(f.viewport.read(), 1);
    f.set(host({ windowHeight: 844 }));
    check(f.viewport.read(), { width: 390, height: 844, basis: 'window', revision: 2,
        changed: true, geometryChanged: true });
    f.set(host());
    check(f.viewport.read(), { width: 390, height: 600, revision: 3 });
});

test('first read prefers a complete window pair over screen, even if dimensions are fractional', () => {
    const f = fixture(host({ windowWidth: 320.5, windowHeight: 480.25 }));
    check(f.viewport.read(), { width: 320.5, height: 480.25, basis: 'window' });
});

test('first read may fall back to a complete screen pair, but never mixes window and screen', () => {
    const f = fixture(host({ windowWidth: 200, windowHeight: 0 }));
    check(f.viewport.read(), { width: 390, height: 844, basis: 'screen-fallback', revision: 1 });
    f.set(host({ windowWidth: 0, windowHeight: 0, screenWidth: 500, screenHeight: 1000 }));
    check(f.viewport.read(), { width: 390, height: 844, basis: 'last-valid-viewport' });
    noChange(f.viewport.snapshot(), 1);
    f.set(host({ windowWidth: 360, windowHeight: 620 }));
    check(f.viewport.read(), { width: 360, height: 620, basis: 'window', revision: 2 });
});

test('no valid first source means null dimensions, not a fabricated viewport or later screen fallback', () => {
    const f = fixture({ windowWidth: 320, windowHeight: 0, screenWidth: 0, screenHeight: 844 });
    check(f.viewport.read(), { width: null, height: null, dpr: null, basis: 'unavailable' });
    noChange(f.viewport.snapshot(), 0);
    f.set({ screenWidth: 390, screenHeight: 844 });
    check(f.viewport.read(), { width: null, height: null, basis: 'unavailable' });
    noChange(f.viewport.snapshot(), 0);
    f.set({ windowWidth: 390, windowHeight: 640 });
    check(f.viewport.read(), { width: 390, height: 640, revision: 1 });
});

test('nested resize beats a stale query; unchanged, invalid and throwing queries cannot roll it back', () => {
    const f = fixture(host());
    f.viewport.read();
    check(f.viewport.read({ size: { windowWidth: 390, windowHeight: 844 } }), {
        width: 390, height: 844, basis: 'resize-event', revision: 2
    });
    check(f.viewport.snapshot().system, { windowWidth: 390, windowHeight: 600 });
    for (let i = 0; i < 3; i += 1) {
        check(f.viewport.read(), { width: 390, height: 844, basis: 'last-valid-viewport' });
        noChange(f.viewport.snapshot(), 2);
    }
    f.set(host({ windowWidth: 0, windowHeight: 0 }));
    noChange(f.viewport.read(), 2);
    f.set(new Error('host temporarily unavailable'));
    noChange(f.viewport.read(), 2);
    f.set(host());
    check(f.viewport.read(), { width: 390, height: 844 });
    noChange(f.viewport.snapshot(), 2);
    f.set(host({ windowHeight: 844 }));
    check(f.viewport.read(), { width: 390, height: 844, basis: 'window' });
    noChange(f.viewport.snapshot(), 2);
    f.set(host({ windowWidth: 844, windowHeight: 390 }));
    check(f.viewport.read(), { width: 844, height: 390, revision: 3 });
});

test('flat resize wins even when query changes in the same read; only a later query change may override', () => {
    const f = fixture(host());
    f.viewport.read();
    f.set(host({ windowHeight: 700 }));
    check(f.viewport.read({ windowWidth: 400, windowHeight: 850 }), {
        width: 400, height: 850, basis: 'resize-event', revision: 2
    });
    noChange(f.viewport.read(), 2);
    f.set(host({ windowHeight: 710 }));
    check(f.viewport.read(), { width: 390, height: 710, basis: 'window', revision: 3 });
});

test('an initial resize overrides window and screen; duplicate events do not advance revision', () => {
    const f = fixture(host());
    check(f.viewport.read({ size: { windowWidth: 410, windowHeight: 880 } }), {
        width: 410, height: 880, basis: 'resize-event', revision: 1
    });
    noChange(f.viewport.read({ windowWidth: 410, windowHeight: 880 }), 1);
    check(f.viewport.read(), { width: 410, height: 880 });
    noChange(f.viewport.snapshot(), 1);
});

test('screen fallback baseline protects a resize from a late original screen-sized window query', () => {
    const f = fixture(host({ windowWidth: 0, windowHeight: 0 }));
    f.viewport.read();
    f.viewport.read({ windowWidth: 390, windowHeight: 600 });
    f.set(host({ windowHeight: 844 }));
    check(f.viewport.read(), { width: 390, height: 600 });
    noChange(f.viewport.snapshot(), 2);
    f.set(host({ windowHeight: 620 }));
    check(f.viewport.read(), { width: 390, height: 620, revision: 3 });
});

test('nested valid pair has priority; invalid nested pair can use a complete flat pair', () => {
    const f = fixture(host());
    check(f.viewport.read({
        size: { windowWidth: 300, windowHeight: 500 },
        windowWidth: 800, windowHeight: 900
    }), { width: 300, height: 500 });
    check(f.viewport.read({
        size: { windowWidth: 300, windowHeight: 0 },
        windowWidth: 500, windowHeight: 800
    }), { width: 500, height: 800 });
});

const invalidNumbers = [0, -0, -1, NaN, Infinity, -Infinity, '390', '', null, undefined, true, {}, []];
for (let index = 0; index < invalidNumbers.length; index += 1) {
    test('invalid dimensions are rejected as whole pairs (case ' + index + ')', () => {
        const invalid = invalidNumbers[index];
        for (const invalidKey of ['windowWidth', 'windowHeight']) {
            const f = fixture(host());
            f.viewport.read();
            f.set(host(Object.assign({ windowWidth: 999, windowHeight: 888 }, { [invalidKey]: invalid })));
            check(f.viewport.read(), { width: 390, height: 600, basis: 'last-valid-viewport' });
            noChange(f.viewport.snapshot(), 1);
            f.set(host());
            const badEvent = Object.assign({ windowWidth: 777, windowHeight: 666 }, { [invalidKey]: invalid });
            noChange(f.viewport.read(badEvent), 1);
            noChange(f.viewport.read({ size: badEvent }), 1);
            check(f.viewport.snapshot(), { width: 390, height: 600 });
        }
        for (const invalidKey of ['screenWidth', 'screenHeight']) {
            const f = fixture(Object.assign({ screenWidth: 390, screenHeight: 844 }, { [invalidKey]: invalid }));
            check(f.viewport.read(), { width: null, height: null, dpr: null });
            noChange(f.viewport.snapshot(), 0);
        }
    });
}

test('invalid resize does not block a valid changed query, and never joins partial event/query dimensions', () => {
    const f = fixture(host());
    f.viewport.read();
    f.set(host({ windowWidth: 400, windowHeight: 800 }));
    check(f.viewport.read({ size: { windowWidth: 999, windowHeight: 0 } }), {
        width: 400, height: 800, basis: 'window', revision: 2
    });
    f.set({ windowWidth: 0, windowHeight: 900 });
    noChange(f.viewport.read({ windowWidth: 999 }), 2);
    noChange(f.viewport.read({ size: { windowWidth: 999 }, windowHeight: 888 }), 2);
});

test('DPR remains unknown until a positive finite number, retains valid values and is never clamped', () => {
    const f = fixture({ windowWidth: 390, windowHeight: 600 });
    check(f.viewport.read(), { dpr: null, revision: 1 });
    for (const invalid of invalidNumbers) {
        f.set({ windowWidth: 390, windowHeight: 600, pixelRatio: invalid });
        noChange(f.viewport.read(), 1);
        assert.equal(f.viewport.snapshot().dpr, null);
    }
    f.set({ windowWidth: 390, windowHeight: 600, pixelRatio: 4.5 });
    check(f.viewport.read(), { dpr: 4.5, changed: true, geometryChanged: true, revision: 2 });
    for (const invalid of invalidNumbers) {
        f.set({ windowWidth: 390, windowHeight: 600, pixelRatio: invalid });
        noChange(f.viewport.read(), 2);
        assert.equal(f.viewport.snapshot().dpr, 4.5);
    }
    f.set({ pixelRatio: 0.75 });
    check(f.viewport.read(), { width: 390, height: 600, dpr: 0.75, revision: 3 });
    noChange(f.viewport.read({ pixelRatio: 9, dpr: 8 }), 3);
    f.set(new Error('query failed'));
    noChange(f.viewport.read(), 3);
    assert.equal(f.viewport.snapshot().dpr, 0.75);
});

test('DPR-only data cannot invent dimensions; geometry updates increment revision only once per read', () => {
    const f = fixture({ pixelRatio: 2 });
    check(f.viewport.read(), { width: null, height: null, dpr: 2, revision: 1,
        changed: true, geometryChanged: true, basis: 'unavailable' });
    f.set(host());
    check(f.viewport.read(), { width: 390, height: 600, dpr: 3, revision: 2 });
});

test('throwing, absent and malformed system providers are safe, including event-only operation', () => {
    for (const options of [undefined, null, {}, { getSystemInfo: 7 }]) {
        const viewport = createFeedViewport(options);
        noChange(viewport.read(), 0);
        check(viewport.read({ windowWidth: 320, windowHeight: 480 }), {
            width: 320, height: 480, dpr: null, revision: 1
        });
    }
    const f = fixture(new Error('initial failure'));
    noChange(f.viewport.read(), 0);
    check(f.viewport.read({ size: { windowWidth: 320, windowHeight: 480 } }), {
        width: 320, height: 480, dpr: null, revision: 1
    });
    for (const result of [null, undefined, false, true, 9, 'bad', [], {}]) {
        f.set(result);
        noChange(f.viewport.read(), 1);
    }
    f.set(host());
    check(f.viewport.read(), { width: 390, height: 600, dpr: 3, revision: 2 });
    const diagnostics = f.viewport.snapshot().system;
    f.set(new Error('later failure'));
    noChange(f.viewport.read(), 2);
    assert.strictEqual(f.viewport.snapshot().system, diagnostics);
});

test('system is diagnostic only: metadata and screen changes do not advance geometry revision', () => {
    const info = host({ safeArea: { top: 10, bottom: 800 } });
    const f = fixture(info);
    f.viewport.read();
    assert.notStrictEqual(f.viewport.snapshot().system, info);
    info.windowHeight = 601;
    assert.equal(f.viewport.snapshot().system.windowHeight, 600);
    f.set(host({ screenWidth: 999, screenHeight: 1999,
        platform: 'another-host', system: 'other-system', safeArea: { top: 30, bottom: 700 } }));
    noChange(f.viewport.read(), 1);
    check(f.viewport.snapshot().system, { screenWidth: 999, screenHeight: 1999,
        platform: 'another-host', system: 'other-system', safeArea: { top: 30, bottom: 700 } });
    const loop = {};
    loop.self = loop;
    f.set(host({ safeArea: loop }));
    noChange(f.viewport.read(), 1);
});

test('host and event inputs are not mutated, and diagnostic fields are not state inputs', () => {
    const info = Object.freeze(host({ safeArea: Object.freeze({ top: 0 }) }));
    const f = fixture(info);
    f.viewport.read();
    const event = Object.freeze({ size: Object.freeze({ windowWidth: 400, windowHeight: 800 }) });
    f.viewport.read(event);
    f.viewport.snapshot().system.windowHeight = 123;
    check(f.viewport.read(), { width: 400, height: 800, revision: 2 });
    assert.equal(info.windowHeight, 600);
    assert.equal(event.size.windowHeight, 800);
});

test('independent instances never share viewport, query baseline, diagnostics or revision', () => {
    const first = fixture(host());
    const second = fixture(host({ windowWidth: 320, windowHeight: 480, pixelRatio: 2 }));
    first.viewport.read();
    second.viewport.read();
    first.viewport.read({ windowWidth: 390, windowHeight: 844 });
    assert.notStrictEqual(first.viewport.snapshot(), second.viewport.snapshot());
    assert.notStrictEqual(first.viewport.snapshot().system, second.viewport.snapshot().system);
    check(second.viewport.snapshot(), { width: 320, height: 480, dpr: 2, revision: 1 });
    noChange(first.viewport.read(), 2);
    noChange(second.viewport.read(), 1);
});

function guardedContext() {
    const context = vm.createContext({});
    const forbidden = ['window', 'document', 'navigator', 'screen', 'tt', 'GameGlobal',
        'globalThis', 'canvas', 'setTimeout', 'setInterval', 'requestAnimationFrame',
        'addEventListener', 'onWindowResize'];
    for (const name of forbidden) {
        Object.defineProperty(context, name, {
            configurable: true,
            get() { throw new Error('Unexpected global access: ' + name); },
            set() { throw new Error('Unexpected global write: ' + name); }
        });
    }
    vm.runInContext(`
        Number.isFinite = undefined;
        Object.assign = undefined;
        Array.from = undefined;
        Promise = undefined;
        Map = undefined;
        Set = undefined;
    `, context);
    return context;
}

test('browser UMD exports only the factory; no host globals, listeners, timers or modern runtime helpers', () => {
    const context = guardedContext();
    const before = Object.getOwnPropertyNames(context);
    vm.runInContext(source, context);
    assert.deepEqual(Object.getOwnPropertyNames(context).filter(key => !before.includes(key)), ['createFeedViewport']);
    const viewport = context.createFeedViewport({ getSystemInfo: () => host() });
    check(viewport.read(), { width: 390, height: 600, dpr: 3, revision: 1 });
    viewport.read({ size: { windowWidth: 400, windowHeight: 800 } });
    check(viewport.read(), { width: 400, height: 800, revision: 2 });
    assert.strictEqual(viewport.read(), viewport.snapshot());
});

test('AMD UMD returns the same API without writing a browser global', () => {
    let exported;
    const context = guardedContext();
    context.define = function (dependencies, factory) {
        assert.equal(dependencies.length, 0);
        exported = factory();
    };
    context.define.amd = {};
    vm.runInContext(source, context);
    assert.equal(context.createFeedViewport, undefined);
    check(exported({ getSystemInfo: () => host() }).read(), { width: 390, height: 600 });
});

test('CommonJS UMD takes precedence over AMD and has no browser global side effects', () => {
    const context = guardedContext();
    context.module = { exports: {} };
    context.define = function () { assert.fail('AMD must not run for CommonJS'); };
    context.define.amd = {};
    vm.runInContext(source, context);
    assert.equal(typeof context.module.exports, 'function');
    assert.equal(context.createFeedViewport, undefined);
    check(context.module.exports({ getSystemInfo: () => host() }).read(), { width: 390, height: 600 });
});

test('marker-delimited factory declaration runs standalone with no wrapper or project dependency', () => {
    const begin = '/* FEED_VIEWPORT_FACTORY_BEGIN */';
    const end = '/* FEED_VIEWPORT_FACTORY_END */';
    assert.equal(source.split(begin).length, 2);
    assert.equal(source.split(end).length, 2);
    const declaration = source.slice(source.indexOf(begin) + begin.length, source.indexOf(end));
    assert.match(declaration, /function createFeedViewport\(options\)/);
    const context = guardedContext();
    vm.runInContext("'use strict';\n" + declaration, context);
    const f = context.createFeedViewport({ getSystemInfo: () => host() });
    check(f.read(), { width: 390, height: 600, dpr: 3 });
    f.read({ windowWidth: 390, windowHeight: 844 });
    check(f.read(), { width: 390, height: 844 });
    noChange(f.snapshot(), 2);
});
