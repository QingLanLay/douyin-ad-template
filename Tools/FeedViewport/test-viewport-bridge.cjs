'use strict';

// Run: node --test test-viewport-bridge.cjs
// Read-only VM integration tests: no Unity process, host listeners or output files.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const bridgePath = path.resolve(__dirname, '../../Assets/Plugins/WebGL/FeedViewportBridge.jslib');
const source = fs.readFileSync(bridgePath, 'utf8');
const sourceHash = crypto.createHash('sha256').update(source).digest('hex');
const acornPath = process.env.FEED_ACORN_PATH || 'acorn';
console.log('Bridge under test: ' + bridgePath);
console.log('Bridge SHA256: ' + sourceHash);

function systemInfo(overrides) {
    return Object.assign({ windowWidth: 390, windowHeight: 600,
        screenWidth: 390, screenHeight: 844, pixelRatio: 3,
        platform: 'ios', system: 'iOS 18.0' }, overrides);
}

function check(actual, expected) {
    for (const [key, value] of Object.entries(expected)) {
        assert.deepEqual(actual[key], value, key);
    }
}

function makeHarness(options = {}) {
    let info = Object.hasOwn(options, 'info') ? options.info : systemInfo();
    let queries = 0;
    let nextPointer = 8;
    let mergeCalls = 0;
    const allocations = [];
    const stringWrites = [];
    const messages = [];
    const globalMessages = [];
    const onCalls = [];
    const offCalls = [];
    // An array is deliberate: a Set would hide duplicate host registrations.
    let listeners = [];
    const canvasWrites = [];
    const proxyWrites = [];
    const heap = Buffer.alloc(128 * 1024);
    let proxyWidth = 111;
    let proxyHeight = 222;
    const defaultWindow = { devicePixelRatio: 1 };
    Object.defineProperties(defaultWindow, {
        innerWidth: { enumerable: true, configurable: true,
            get() { return proxyWidth; },
            set(value) { proxyWrites.push(['innerWidth', value]); proxyWidth = value; } },
        innerHeight: { enumerable: true, configurable: true,
            get() { return proxyHeight; },
            set(value) { proxyWrites.push(['innerHeight', value]); proxyHeight = value; } }
    });
    let bufferWidth = 1200;
    let bufferHeight = 2400;
    const canvas = {};
    Object.defineProperties(canvas, {
        width: { enumerable: true,
            get() { return bufferWidth; },
            set(value) { canvasWrites.push(['width', value]); bufferWidth = value; } },
        height: { enumerable: true,
            get() { return bufferHeight; },
            set(value) { canvasWrites.push(['height', value]); bufferHeight = value; } },
        style: { value: new Proxy({}, { set() { assert.fail('Bridge must not style the canvas'); } }) }
    });
    const module = { canvas, SendMessage(...args) { messages.push(args); } };
    if (options.noModuleSendMessage) delete module.SendMessage;
    if (options.noCanvas) delete module.canvas;
    const tt = {
        getSystemInfoSync() {
            queries += 1;
            if (info instanceof Error) throw info;
            return info;
        },
        onWindowResize(callback) { onCalls.push(callback); listeners.push(callback); }
    };
    if (options.withOff !== false) {
        tt.offWindowResize = function (callback) {
            offCalls.push(callback);
            listeners = listeners.filter(item => item !== callback);
        };
    }
    if (options.noOn) delete tt.onWindowResize;
    const library = {};
    const context = vm.createContext({
        LibraryManager: { library },
        mergeInto(target, values) {
            mergeCalls += 1;
            assert.strictEqual(target, library);
            Object.assign(target, values);
        },
        UTF8ToString(pointer) {
            assert.equal(typeof pointer, 'number');
            const end = heap.indexOf(0, pointer);
            assert.ok(end >= pointer, 'UTF8 string must be terminated');
            return heap.toString('utf8', pointer, end);
        },
        lengthBytesUTF8(text) { return Buffer.byteLength(text, 'utf8'); },
        _malloc(size) {
            assert.ok(Number.isInteger(size) && size > 0);
            const pointer = nextPointer;
            nextPointer += size + 8;
            assert.ok(nextPointer < heap.length, 'test heap exhausted');
            allocations.push({ pointer, size });
            return pointer;
        },
        stringToUTF8(text, pointer, size) {
            const bytes = Buffer.from(text, 'utf8');
            assert.ok(size >= bytes.length + 1, 'UTF8 output buffer too small');
            assert.ok(pointer + size <= heap.length);
            bytes.copy(heap, pointer);
            heap[pointer + bytes.length] = 0;
            stringWrites.push({ text, pointer, size });
        },
        SendMessage(...args) { globalMessages.push(args); },
        setTimeout() { assert.fail('Bridge must not own a timer'); },
        setInterval() { assert.fail('Bridge must not own an interval'); },
        requestAnimationFrame() { assert.fail('Bridge must not own an animation loop'); }
    });
    if (!options.noTt) context.tt = Object.hasOwn(options, 'tt') ? options.tt : tt;
    if (!options.noModule) context.Module = module;
    if (!options.noWindow) context.window = options.window || defaultWindow;
    if (options.noGlobalSendMessage) delete context.SendMessage;
    vm.runInContext(source, context, { filename: bridgePath, timeout: 1500 });
    const state = library.$FeedViewportState;
    // Emscripten exposes $FeedViewportState as the global FeedViewportState.
    context.FeedViewportState = state;

    function encode(text) {
        const size = context.lengthBytesUTF8(text) + 1;
        const pointer = context._malloc(size);
        context.stringToUTF8(text, pointer, size);
        return pointer;
    }
    function readPointer() { return library.FeedViewport_Read(); }
    function decode(pointer) { return JSON.parse(context.UTF8ToString(pointer)); }
    return {
        context, library, state, canvas, window: context.window, module, tt,
        allocations, stringWrites, messages, globalMessages, onCalls, offCalls,
        canvasWrites, proxyWrites,
        init(receiver = '视口接收器') { return library.FeedViewport_Init(encode(receiver)); },
        read() { return decode(readPointer()); },
        readPointer, decode,
        dispose() { library.FeedViewport_Dispose(); },
        emit(event) { listeners.slice().forEach(callback => callback(event)); },
        setInfo(next) { info = next; },
        queryCount() { return queries; },
        listenerCount() { return listeners.length; },
        mergeCount() { return mergeCalls; }
    };
}

test('ES5: the complete jslib parses with acorn ecmaVersion 5', () => {
    const acorn = require(acornPath);
    const ast = acorn.parse(source, { ecmaVersion: 5, sourceType: 'script' });
    assert.ok(ast.body.length > 0);
});

test('mergeInto/LibraryManager expose state and all three dependency-declared exports without auto-init', () => {
    const h = makeHarness();
    assert.equal(h.mergeCount(), 1);
    for (const name of ['FeedViewport_Init', 'FeedViewport_Read', 'FeedViewport_Dispose']) {
        assert.equal(typeof h.library[name], 'function');
        assert.deepEqual(Array.from(h.library[name + '__deps']), ['$FeedViewportState']);
    }
    assert.equal(typeof h.state.create, 'function');
    assert.equal(h.state.active, false);
    assert.equal(h.queryCount(), 0);
    assert.equal(h.listenerCount(), 0);
    assert.deepEqual(h.canvasWrites, []);
    assert.deepEqual(h.proxyWrites, []);
});

test('tt absent: init returns 0, read is empty, dispose is safe and no listener is attached', () => {
    const h = makeHarness({ noTt: true });
    assert.equal(h.init(), 0);
    assert.equal(h.state.active, false);
    assert.equal(h.state.model, null);
    assert.deepEqual(h.read(), {});
    assert.doesNotThrow(() => h.dispose());
    assert.equal(h.listenerCount(), 0);
    assert.deepEqual(h.proxyWrites, []);
});

test('null or incomplete tt is not enabled', () => {
    for (const tt of [null, {}, { getSystemInfoSync: 7 }]) {
        const h = makeHarness({ tt });
        assert.equal(h.init(), 0);
        assert.equal(h.state.active, false);
        assert.deepEqual(h.read(), {});
    }
});

for (const [label, fields, expected] of [
    ['ios platform', { platform: 'ios', system: '' }, 2],
    ['iPhone platform', { platform: 'iPhone', system: '' }, 2],
    ['iPad platform', { platform: 'iPad', system: '' }, 2],
    ['iOS system fallback', { platform: '', system: 'iOS 18.0' }, 2],
    ['iPadOS system fallback', { platform: '', system: 'iPadOS 18.0' }, 2],
    ['Android platform', { platform: 'android', system: 'Android 14' }, 1],
    ['Android system fallback', { platform: '', system: 'Android 15' }, 1]
]) {
    test('platform identification: ' + label, () => {
        const h = makeHarness({ info: systemInfo(fields) });
        assert.equal(h.init(), expected);
        assert.equal(h.state.active, true);
        assert.equal(h.listenerCount(), 1);
    });
}

test('read synchronizes window proxies, reports measured DPR/buffer, and never writes canvas dimensions', () => {
    const h = makeHarness();
    h.init();
    assert.deepEqual(h.proxyWrites, [], 'init must not resize window proxies');
    const beforeQueries = h.queryCount();
    check(h.read(), { width: 390, height: 600, dpr: 3, basis: 'window', revision: 1,
        geometryChanged: true, canvasWidth: 1200, canvasHeight: 2400, inputReady: true });
    assert.equal(h.queryCount(), beforeQueries + 1);
    assert.equal(h.window.innerWidth, 390);
    assert.equal(h.window.innerHeight, 600);
    assert.equal(h.window.devicePixelRatio, 1, 'measurement must not force a global DPR');
    assert.equal(h.canvas.width, 1200);
    assert.equal(h.canvas.height, 2400);
    assert.deepEqual(h.canvasWrites, []);
    const writes = h.proxyWrites.length;
    check(h.read(), { revision: 1, geometryChanged: false, inputReady: true });
    assert.equal(h.proxyWrites.length, writes, 'unchanged proxies need no extra writes');
});

test('UTF8 exports decode a Chinese receiver and allocate exact JSON bytes plus the null terminator', () => {
    const receiver = '视口桥接_测试对象';
    const h = makeHarness();
    h.init(receiver);
    h.emit({ size: { windowWidth: 400, windowHeight: 800 } });
    assert.deepEqual(h.messages, [[receiver, 'OnFeedViewportChanged', '']]);
    const allocationCount = h.allocations.length;
    const pointer = h.readPointer();
    assert.equal(h.allocations.length, allocationCount + 1);
    const allocation = h.allocations.at(-1);
    const write = h.stringWrites.at(-1);
    assert.equal(pointer, allocation.pointer);
    assert.equal(write.pointer, pointer);
    assert.equal(allocation.size, Buffer.byteLength(write.text, 'utf8') + 1);
    assert.equal(write.size, allocation.size);
    check(h.decode(pointer), { width: 400, height: 800, inputReady: true });
    const nextPointer = h.readPointer();
    assert.notEqual(nextPointer, pointer, 'each exported read must return its own allocation');
    check(h.decode(pointer), { width: 400, height: 800 });
});

test('resize only queues a notification until read, then beats stale queries without touching the buffer', () => {
    const h = makeHarness();
    h.init();
    h.read();
    const queries = h.queryCount();
    const writes = h.proxyWrites.length;
    h.emit({ size: { windowWidth: 390, windowHeight: 844 } });
    assert.equal(h.queryCount(), queries, 'resize callback must not query/schedule itself');
    assert.equal(h.proxyWrites.length, writes);
    assert.equal(h.messages.length, 1);
    check(h.read(), { width: 390, height: 844, basis: 'resize-event', revision: 2, inputReady: true });
    assert.equal(h.state.event, null, 'read must consume the event');
    for (let i = 0; i < 3; i += 1) {
        check(h.read(), { width: 390, height: 844, revision: 2, geometryChanged: false });
    }
    h.setInfo(systemInfo({ windowHeight: 844 }));
    check(h.read(), { width: 390, height: 844, revision: 2, geometryChanged: false });
    h.setInfo(systemInfo({ windowWidth: 844, windowHeight: 390 }));
    check(h.read(), { width: 844, height: 390, revision: 3, inputReady: true });
    assert.deepEqual(h.canvasWrites, []);
});

test('flat resize and multiple queued events keep the newest complete pair', () => {
    const h = makeHarness();
    h.init();
    h.read();
    h.emit({ windowWidth: 400, windowHeight: 700 });
    h.emit({ windowWidth: 410, windowHeight: 800 });
    check(h.read(), { width: 410, height: 800, basis: 'resize-event' });
    check(h.read(), { width: 410, height: 800, geometryChanged: false });
    assert.equal(h.messages.length, 2);
});

test('constant screen does not mask late system window changes', () => {
    const h = makeHarness();
    h.init();
    check(h.read(), { width: 390, height: 600 });
    h.setInfo(systemInfo({ windowHeight: 844 }));
    check(h.read(), { width: 390, height: 844, inputReady: true });
    h.setInfo(systemInfo());
    check(h.read(), { width: 390, height: 600, inputReady: true });
});

test('initial screen fallback is allowed, later invalid window values preserve the last valid pair', () => {
    const h = makeHarness({ info: systemInfo({ windowWidth: 0, windowHeight: 0 }) });
    h.init();
    check(h.read(), { width: 390, height: 844, basis: 'screen-fallback', inputReady: true });
    h.setInfo(systemInfo({ windowWidth: 0, windowHeight: 0, screenWidth: 999, screenHeight: 1999 }));
    check(h.read(), { width: 390, height: 844, geometryChanged: false, inputReady: true });
    h.setInfo(systemInfo());
    check(h.read(), { width: 390, height: 600, basis: 'window' });
});

function lockedWindow(width, height, lockedKeys) {
    const target = {};
    let definitions = 0;
    for (const [key, value] of [['innerWidth', width], ['innerHeight', height]]) {
        Object.defineProperty(target, key, { value, writable: !lockedKeys.includes(key),
            enumerable: true, configurable: true });
    }
    const descriptors = Object.getOwnPropertyDescriptors(target);
    const proxy = new Proxy(target, {
        defineProperty(object, key, descriptor) {
            if (lockedKeys.includes(key)) {
                definitions += 1;
                assert.fail('Must not redefine a readonly host property: ' + key);
            }
            return Reflect.defineProperty(object, key, descriptor);
        }
    });
    return { target, proxy, descriptors, definitions: () => definitions };
}

for (const keys of [['innerWidth'], ['innerHeight'], ['innerWidth', 'innerHeight']]) {
    test('readonly stale proxy reports inputReady=false without defineProperty: ' + keys.join('+'), () => {
        const locked = lockedWindow(111, 222, keys);
        const h = makeHarness({ window: locked.proxy });
        h.init();
        check(h.read(), { width: 390, height: 600, inputReady: false });
        for (const key of keys) {
            assert.deepEqual(Object.getOwnPropertyDescriptor(locked.target, key), locked.descriptors[key]);
        }
        assert.equal(locked.definitions(), 0);
        assert.deepEqual(h.canvasWrites, []);
    });
}

test('partial proxy update rolls back writable width when readonly height rejects the new pair', () => {
    const original = { width: 390, height: 600 };
    const next = { windowWidth: 410, windowHeight: 800 };
    const locked = lockedWindow(original.width, original.height, ['innerHeight']);
    const h = makeHarness({ window: locked.proxy, info: systemInfo({
        windowWidth: original.width, windowHeight: original.height
    }) });
    h.init();
    check(h.read(), { width: original.width, height: original.height, inputReady: true });
    assert.equal(Object.getOwnPropertyDescriptor(locked.target, 'innerWidth').writable, true);
    assert.equal(Object.getOwnPropertyDescriptor(locked.target, 'innerHeight').writable, false);

    // Both requested dimensions change. Width can be written, but height cannot;
    // the bridge must roll width back instead of leaving a mixed input viewport.
    h.emit({ size: next });
    check(h.read(), { width: next.windowWidth, height: next.windowHeight,
        basis: 'resize-event', inputReady: false });
    assert.deepEqual({ width: h.window.innerWidth, height: h.window.innerHeight }, original,
        'Failed height synchronization must restore the original writable width');
    assert.deepEqual(Object.getOwnPropertyDescriptors(locked.target), locked.descriptors);
    assert.equal(locked.definitions(), 0, 'Rollback must not redefine a readonly host property');
    assert.deepEqual(h.canvasWrites, []);

    // An unchanged/stale query must neither hide the failed input synchronization
    // nor reintroduce the half-updated window on the next read.
    check(h.read(), { width: next.windowWidth, height: next.windowHeight,
        geometryChanged: false, inputReady: false });
    assert.deepEqual({ width: h.window.innerWidth, height: h.window.innerHeight }, original);
    assert.deepEqual(Object.getOwnPropertyDescriptors(locked.target), locked.descriptors);
    assert.equal(locked.definitions(), 0);
    assert.deepEqual(h.canvasWrites, []);
});

test('readonly proxies already matching the viewport are input-ready without redefinition', () => {
    const locked = lockedWindow(390, 600, ['innerWidth', 'innerHeight']);
    const h = makeHarness({ window: locked.proxy });
    h.init();
    check(h.read(), { width: 390, height: 600, inputReady: true });
    assert.equal(locked.definitions(), 0);
});

test('a throwing proxy setter does not escape read and still reports inputReady=false', () => {
    const window = {};
    Object.defineProperties(window, {
        innerWidth: { get() { return 111; }, set() { throw new Error('readonly proxy'); } },
        innerHeight: { get() { return 222; }, set() { throw new Error('readonly proxy'); } }
    });
    const h = makeHarness({ window });
    h.init();
    check(h.read(), { width: 390, height: 600, inputReady: false });
});

test('repeated init attaches one listener and sends one notification to the latest receiver', () => {
    const h = makeHarness();
    for (let i = 0; i < 8; i += 1) h.init('receiver-' + i);
    assert.equal(h.onCalls.length, 1);
    assert.equal(h.listenerCount(), 1);
    h.emit({ windowWidth: 400, windowHeight: 800 });
    assert.deepEqual(h.messages, [['receiver-7', 'OnFeedViewportChanged', '']]);
});

test('dispose with off unregisters the exact callback and ignores in-flight old callbacks', () => {
    const h = makeHarness();
    h.init();
    const callback = h.onCalls[0];
    h.emit({ windowWidth: 400, windowHeight: 800 });
    h.dispose();
    assert.equal(h.state.active, false);
    assert.equal(h.state.event, null);
    assert.equal(h.state.model, null);
    assert.equal(h.listenerCount(), 0);
    assert.deepEqual(h.offCalls, [callback]);
    const count = h.messages.length;
    h.emit({ windowWidth: 900, windowHeight: 1000 });
    callback({ windowWidth: 800, windowHeight: 900 });
    assert.equal(h.messages.length, count);
    assert.equal(h.state.event, null);
    assert.deepEqual(h.read(), {});
    h.dispose();
    assert.equal(h.offCalls.length, 1, 'dispose should be idempotent');
});

test('off-capable dispose/reinit cycles keep one live listener and discard the old pending viewport', () => {
    const h = makeHarness();
    for (let i = 0; i < 6; i += 1) {
        h.init('receiver-' + i);
        assert.equal(h.listenerCount(), 1);
        check(h.read(), { width: 390, height: 600 });
        h.emit({ windowWidth: 400 + i, windowHeight: 800 });
        h.dispose();
        assert.equal(h.listenerCount(), 0);
    }
    assert.equal(h.onCalls.length, 6);
    assert.equal(h.offCalls.length, 6);
    assert.equal(h.messages.length, 6);
});

test('without off, dispose suppresses notifications and reinit reuses rather than accumulates a listener', () => {
    const h = makeHarness({ withOff: false });
    for (let i = 0; i < 8; i += 1) {
        h.init('receiver-' + i);
        assert.equal(h.listenerCount(), 1);
        check(h.read(), { width: 390, height: 600 });
        h.emit({ windowWidth: 400 + i, windowHeight: 800 });
        assert.deepEqual(h.messages.at(-1), ['receiver-' + i, 'OnFeedViewportChanged', '']);
        h.dispose();
        const before = h.messages.length;
        h.emit({ windowWidth: 999, windowHeight: 999 });
        assert.equal(h.messages.length, before);
        assert.equal(h.state.event, null);
    }
    assert.equal(h.onCalls.length, 1);
    assert.equal(h.listenerCount(), 1);
    assert.equal(h.offCalls.length, 0);
    assert.equal(h.messages.length, 8);
});

test('Module.SendMessage takes precedence over the global fallback', () => {
    const h = makeHarness();
    h.init();
    h.emit({ windowWidth: 400, windowHeight: 800 });
    assert.equal(h.messages.length, 1);
    assert.equal(h.globalMessages.length, 0);
});

test('missing Module.SendMessage uses global SendMessage', () => {
    const h = makeHarness({ noModuleSendMessage: true });
    h.init('fallback-receiver');
    h.emit({ windowWidth: 400, windowHeight: 800 });
    assert.deepEqual(h.globalMessages, [['fallback-receiver', 'OnFeedViewportChanged', '']]);
    check(h.read(), { width: 400, height: 800 });
});

test('without either SendMessage entry, resize still queues safely for explicit read', () => {
    const h = makeHarness({ noModuleSendMessage: true, noGlobalSendMessage: true });
    h.init();
    assert.doesNotThrow(() => h.emit({ windowWidth: 400, windowHeight: 800 }));
    check(h.read(), { width: 400, height: 800 });
});

test('missing Module/canvas does not prevent measurement or global notification', () => {
    for (const options of [{ noModule: true }, { noCanvas: true }]) {
        const h = makeHarness(options);
        h.init();
        h.emit({ windowWidth: 400, windowHeight: 800 });
        check(h.read(), { width: 400, height: 800, canvasWidth: 0, canvasHeight: 0 });
    }
});

test('host without onWindowResize supports explicit reads and safe dispose', () => {
    const h = makeHarness({ noOn: true });
    h.init();
    check(h.read(), { width: 390, height: 600 });
    assert.equal(h.onCalls.length, 0);
    h.dispose();
    assert.equal(h.offCalls.length, 0);
});

test('query failure after a valid read preserves the viewport, DPR and synchronized window proxies', () => {
    const h = makeHarness();
    h.init();
    const good = h.read();
    h.setInfo(new Error('getSystemInfoSync failed'));
    check(h.read(), { width: good.width, height: good.height, dpr: good.dpr,
        revision: good.revision, geometryChanged: false, inputReady: true });
    h.emit({ windowWidth: 400, windowHeight: 800 });
    check(h.read(), { width: 400, height: 800, dpr: good.dpr, inputReady: true });
    assert.deepEqual(h.canvasWrites, []);
});

test('invalid subsequent system/event dimensions cannot replace the last complete pair', () => {
    const h = makeHarness();
    h.init();
    h.read();
    for (const invalid of [0, -1, NaN, Infinity, '400', null, undefined]) {
        h.setInfo({ windowWidth: invalid, windowHeight: 999, pixelRatio: invalid });
        h.emit({ size: { windowWidth: 888, windowHeight: invalid } });
        check(h.read(), { width: 390, height: 600, dpr: 3, revision: 1,
            geometryChanged: false, inputReady: true });
    }
    assert.equal(h.window.innerWidth, 390);
    assert.equal(h.window.innerHeight, 600);
});

test('valid DPR changes remain measured, including high and fractional values, with no buffer writes', () => {
    const h = makeHarness();
    h.init();
    h.read();
    for (const dpr of [4.5, 0.75]) {
        h.setInfo(systemInfo({ pixelRatio: dpr }));
        check(h.read(), { width: 390, height: 600, dpr, geometryChanged: true });
    }
    h.setInfo(systemInfo({ pixelRatio: 0 }));
    check(h.read(), { dpr: 0.75, geometryChanged: false });
    assert.equal(h.window.devicePixelRatio, 1);
    assert.deepEqual(h.canvasWrites, []);
});

test('initial query failure returns unknown dimensions, not window/canvas guesses, and can recover', () => {
    const h = makeHarness({ info: new Error('initial query failed') });
    assert.doesNotThrow(() => h.init());
    check(h.read(), { width: null, height: null, dpr: null,
        basis: 'unavailable', revision: 0, geometryChanged: false, inputReady: false });
    h.setInfo(systemInfo());
    check(h.read(), { width: 390, height: 600, dpr: 3, inputReady: true });
});

test('no valid source must leave existing window proxies untouched, not write null/zero/guessed dimensions', () => {
    const h = makeHarness({ info: {} });
    h.init();
    check(h.read(), { width: null, height: null, dpr: null, inputReady: false });
    assert.deepEqual({ width: h.window.innerWidth, height: h.window.innerHeight,
        writes: h.proxyWrites }, { width: 111, height: 222, writes: [] },
    'An unknown measurement must not clobber the host window used by Unity input');
    assert.deepEqual(h.canvasWrites, []);
});

test('a failed initial query must not null out previously existing window properties', () => {
    const h = makeHarness({ info: new Error('getSystemInfoSync unavailable') });
    h.init();
    h.read();
    assert.deepEqual({ width: h.window.innerWidth, height: h.window.innerHeight,
        writes: h.proxyWrites }, { width: 111, height: 222, writes: [] });
});

test('DPR-only input must not mutate window dimensions when no complete size exists', () => {
    const h = makeHarness({ info: { pixelRatio: 3 } });
    h.init();
    check(h.read(), { width: null, height: null, dpr: 3, inputReady: false });
    assert.deepEqual(h.proxyWrites, [], 'DPR alone cannot authorize a window size write');
});

test('without a window proxy, valid measured dimensions must not claim inputReady=true', () => {
    const h = makeHarness({ noWindow: true });
    h.init();
    check(h.read(), { width: 390, height: 600, inputReady: false });
});

test('without a window proxy or valid dimensions, inputReady must remain false', () => {
    const h = makeHarness({ noWindow: true, info: {} });
    h.init();
    check(h.read(), { width: null, height: null, dpr: null, inputReady: false });
});
