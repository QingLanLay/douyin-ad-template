'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const createFeedViewportController = require('../feed-viewport-controller.js');
const createFeedViewport = require('../feed-viewport.js');
const source = fs.readFileSync(path.join(__dirname, '../feed-viewport-controller.js'), 'utf8');
const viewportSource = fs.readFileSync(path.join(__dirname, '../feed-viewport.js'), 'utf8');

function host(overrides) {
    return Object.assign({
        windowWidth: 390, windowHeight: 600,
        screenWidth: 390, screenHeight: 844, pixelRatio: 3
    }, overrides);
}

function fakeClock() {
    let now = 0;
    let nextId = 0; // Zero is a valid timer/frame ID and must be cancelled too.
    const pending = new Map();
    const cancelled = [];
    function schedule(kind, callback, delay) {
        const id = nextId++;
        pending.set(id, { id, kind, callback, at: now + delay });
        return id;
    }
    function cancel(kind, id) {
        cancelled.push({ kind, id });
        const job = pending.get(id);
        if (job) assert.equal(job.kind, kind, 'use the matching cancellation API');
        pending.delete(id);
    }
    return {
        now: () => now,
        pending: () => Array.from(pending.values()),
        cancelled,
        requestAnimationFrame: callback => schedule('frame', callback, 16),
        cancelAnimationFrame: id => cancel('frame', id),
        setTimeout: (callback, delay) => schedule('timeout', callback, delay),
        clearTimeout: id => cancel('timeout', id),
        advanceTo(target) {
            assert.ok(target >= now, 'fake clock cannot go backward');
            let executions = 0;
            for (;;) {
                const next = Array.from(pending.values())
                    .filter(job => job.at <= target)
                    .sort((a, b) => a.at - b.at || a.id - b.id)[0];
                if (!next) break;
                assert.ok(++executions < 10000, 'unbounded scheduling detected');
                now = next.at;
                pending.delete(next.id);
                next.callback(now);
            }
            now = target;
        }
    };
}

function fixture(extraOptions, factory) {
    const clock = fakeClock();
    const f = { clock, info: host(), queries: [], applies: [], onApply: null };
    const options = Object.assign({
        getSystemInfo() {
            f.queries.push(clock.now());
            return f.info;
        },
        apply(snapshot, meta) {
            f.applies.push({ at: clock.now(), snapshot: Object.assign({}, snapshot),
                meta: Object.assign({}, meta) });
            if (f.onApply) return f.onApply(snapshot, meta);
        },
        requestAnimationFrame: clock.requestAnimationFrame,
        cancelAnimationFrame: clock.cancelAnimationFrame,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout
    }, extraOptions);
    f.options = options;
    f.controller = (factory || createFeedViewportController)(options);
    return f;
}

function replay(jobs) {
    // Model callbacks already queued by a host before cancellation took effect.
    for (const job of jobs) job.callback();
}

test('CommonJS factory is lazy and exposes only explicit lifecycle methods', () => {
    assert.equal(typeof createFeedViewportController, 'function');
    assert.equal(createFeedViewportController.name, 'createFeedViewportController');
    const f = fixture();
    assert.deepEqual(Object.keys(f.controller).sort(), ['begin', 'cancel', 'dispose', 'hide', 'snapshot']);
    assert.strictEqual(f.controller.hide, f.controller.cancel);
    const snapshot = f.controller.snapshot();
    assert.equal(snapshot.width, null);
    assert.strictEqual(f.controller.snapshot(), snapshot);
    f.clock.advanceTo(100000);
    assert.deepEqual(f.queries, []);
    assert.deepEqual(f.applies, []);
    assert.equal(f.clock.pending().length, 0);
});

test('default batch performs exactly six reads, synchronous first apply, and no idle polling', () => {
    const f = fixture();
    let returned = false;
    const engine = { layout: null, drawing: null, input: null };
    f.onApply = (snapshot, meta) => {
        assert.equal(returned, false, 'first apply runs before begin returns');
        assert.equal(meta.forceLayout, true);
        engine.layout = engine.drawing = engine.input = snapshot;
    };
    const current = f.controller.begin('FeedEnter');
    returned = true;
    assert.strictEqual(current, engine.layout);
    assert.strictEqual(engine.layout, engine.drawing);
    assert.strictEqual(engine.drawing, engine.input);
    assert.deepEqual(f.queries, [0]);
    assert.deepEqual(f.applies[0].meta, { reason: 'FeedEnter', forceLayout: true });
    assert.equal(f.clock.pending().length, 5);
    f.clock.advanceTo(1500);
    assert.deepEqual(f.queries, [0, 16, 150, 400, 800, 1500]);
    assert.equal(f.applies.length, 1, 'unchanged follow-ups do not reapply');
    assert.equal(f.clock.pending().length, 0);
    f.info = host({ windowHeight: 920 });
    f.clock.advanceTo(1000000);
    f.controller.snapshot();
    assert.equal(f.queries.length, 6);
    assert.equal(f.controller.snapshot().height, 600, 'idle snapshot never queries');
});

test('a window expansion at 800ms is applied synchronously despite constant screen dimensions', () => {
    const f = fixture();
    f.controller.begin('FeedEnter');
    f.clock.advanceTo(799);
    assert.equal(f.applies.length, 1);
    f.info = host({ windowHeight: 844 });
    let inputHeight = 600;
    f.onApply = snapshot => { inputHeight = snapshot.height; };
    f.clock.advanceTo(800);
    assert.equal(inputHeight, 844);
    assert.equal(f.applies.length, 2);
    assert.equal(f.applies[1].at, 800);
    assert.equal(f.applies[1].snapshot.height, 844);
    assert.equal(f.applies[1].snapshot.revision, 2);
    assert.deepEqual(f.applies[1].meta, { reason: 'FeedEnter', forceLayout: false });
    f.clock.advanceTo(100000);
    assert.equal(f.applies.length, 2);
    assert.deepEqual(f.queries, [0, 16, 150, 400, 800, 1500]);
});

test('a late last check at 1500ms still applies and then completely stops', () => {
    const f = fixture();
    f.controller.begin('show');
    f.clock.advanceTo(1499);
    f.info = host({ windowHeight: 844 });
    f.clock.advanceTo(1500);
    assert.equal(f.applies[1].at, 1500);
    assert.equal(f.applies[1].meta.forceLayout, false);
    assert.equal(f.clock.pending().length, 0);
    f.clock.advanceTo(100000);
    assert.equal(f.queries.length, 6);
});

test('same-size begin forces once per new batch, not once per unchanged sample', () => {
    const f = fixture();
    f.controller.begin('FeedEnter');
    f.clock.advanceTo(1500);
    const revision = f.controller.snapshot().revision;
    f.controller.begin('show');
    assert.equal(f.applies.length, 2);
    assert.equal(f.applies[1].snapshot.changed, false);
    assert.deepEqual(f.applies[1].meta, { reason: 'show', forceLayout: true });
    f.clock.advanceTo(3000);
    assert.equal(f.applies.length, 2);
    assert.equal(f.controller.snapshot().revision, revision);
});

test('new events cancel all old jobs and queued old callbacks cannot read or apply', () => {
    const f = fixture();
    f.controller.begin('old');
    const oldJobs = f.clock.pending();
    f.clock.advanceTo(10);
    f.controller.begin('resize', { windowWidth: 390, windowHeight: 844 });
    assert.equal(f.clock.cancelled.length, 5);
    assert.ok(f.clock.cancelled.some(job => job.kind === 'frame' && job.id === 0));
    assert.equal(f.clock.pending().length, 5);
    replay(oldJobs);
    assert.deepEqual(f.queries, [0, 10]);
    assert.equal(f.applies.length, 2);
    f.clock.advanceTo(1510);
    assert.deepEqual(f.queries, [0, 10, 26, 160, 410, 810, 1510]);
    assert.equal(f.applies.length, 2);
    assert.equal(f.controller.snapshot().height, 844);
    replay(oldJobs);
    assert.equal(f.queries.length, 7);
});

for (const method of ['hide', 'cancel']) {
    test(method + ' cleans all pending work, rejects stale callbacks, and allows a later begin', () => {
        const f = fixture();
        f.controller.begin('FeedEnter');
        const stale = f.clock.pending();
        f.controller[method]();
        f.controller[method]();
        assert.equal(f.clock.pending().length, 0);
        assert.equal(f.clock.cancelled.length, 5);
        replay(stale);
        f.clock.advanceTo(10000);
        assert.equal(f.queries.length, 1);
        f.controller.snapshot();
        assert.equal(f.queries.length, 1);
        f.controller.begin('show');
        f.clock.advanceTo(11500);
        assert.deepEqual(f.queries, [0, 10000, 10016, 10150, 10400, 10800, 11500]);
        assert.equal(f.applies.length, 2);
    });
}

test('dispose cancels everything and permanently makes begin a read-free no-op', () => {
    const f = fixture();
    f.controller.begin('FeedEnter');
    const stale = f.clock.pending();
    f.clock.advanceTo(150);
    f.controller.dispose();
    const count = f.queries.length;
    const snapshot = f.controller.snapshot();
    assert.equal(f.clock.pending().length, 0);
    f.controller.dispose();
    f.controller.hide();
    f.controller.cancel();
    assert.strictEqual(f.controller.begin('show', { windowWidth: 500, windowHeight: 900 }), snapshot);
    replay(stale);
    f.clock.advanceTo(100000);
    assert.equal(f.queries.length, count);
    assert.equal(f.applies.length, 1);
});

test('disposing before first begin never reads or schedules', () => {
    const f = fixture();
    f.controller.dispose();
    f.controller.begin('FeedEnter');
    assert.deepEqual(f.queries, []);
    assert.equal(f.clock.pending().length, 0);
});

for (const resizeEvent of [
    { windowWidth: 390, windowHeight: 844 },
    { size: { windowWidth: 390, windowHeight: 844 } }
]) {
    test('resize event is forwarded once and stale synchronous window values cannot undo it: ' + JSON.stringify(resizeEvent), () => {
        const f = fixture();
        f.controller.begin('resize', resizeEvent);
        assert.equal(f.applies[0].snapshot.basis, 'resize-event');
        assert.equal(f.applies[0].snapshot.height, 844);
        f.clock.advanceTo(400);
        assert.equal(f.controller.snapshot().height, 844);
        assert.equal(f.applies.length, 1);
        // A genuinely newer window must win; the old resize event is not replayed.
        f.info = host({ windowHeight: 820 });
        f.clock.advanceTo(800);
        assert.equal(f.applies[1].snapshot.height, 820);
        assert.equal(f.applies[1].snapshot.basis, 'window');
        assert.equal(f.applies[1].meta.forceLayout, false);
    });
}

test('custom finite checkDelays are copied and replace only the timeout checks', () => {
    const delays = [75, 900];
    const f = fixture({ checkDelays: delays });
    delays[0] = 1;
    delays.push(2000);
    f.controller.begin('custom');
    f.clock.advanceTo(100000);
    assert.deepEqual(f.queries, [0, 16, 75, 900]);
    assert.equal(f.applies.length, 1);
    assert.equal(f.clock.pending().length, 0);
    const short = fixture({ checkDelays: [] });
    short.controller.begin();
    short.clock.advanceTo(100000);
    assert.deepEqual(short.queries, [0, 16]);
    assert.equal(short.applies[0].meta.reason, 'begin');
});

test('invalid delays and missing injected functions fail before querying the host', () => {
    for (const delays of [null, {}, '150', [NaN], [Infinity], [-1], ['150'], [undefined], new Array(1)]) {
        assert.throws(() => fixture({ checkDelays: delays }), /checkDelays/);
    }
    for (const name of ['getSystemInfo', 'apply', 'requestAnimationFrame',
        'cancelAnimationFrame', 'setTimeout', 'clearTimeout']) {
        assert.throws(() => fixture({ [name]: null }), new RegExp(name));
    }
    assert.throws(() => fixture({ onError: true }), /onError/);
});

test('invalid initial dimensions defer forced layout until a valid sample without resetting quality policy', () => {
    const f = fixture();
    f.info = {};
    f.controller.begin('FeedEnter');
    f.clock.advanceTo(16);
    assert.equal(f.applies.length, 0);
    f.info = host({ pixelRatio: 2.75 });
    f.clock.advanceTo(150);
    assert.equal(f.applies.length, 1);
    assert.equal(f.applies[0].snapshot.dpr, 2.75);
    assert.equal(f.applies[0].meta.forceLayout, true);
    f.info = { windowWidth: 0, windowHeight: 0, screenWidth: 100, screenHeight: 200 };
    f.clock.advanceTo(1500);
    assert.equal(f.applies.length, 1);
    assert.equal(f.controller.snapshot().width, 390);
    assert.equal(f.controller.snapshot().height, 600);
});

test('DPR-only changes are applied without a controller-owned DPR cap or buffer writes', () => {
    const f = fixture();
    f.controller.begin('show');
    f.info = host({ pixelRatio: 4 });
    f.clock.advanceTo(16);
    assert.equal(f.applies.length, 2);
    assert.equal(f.applies[1].snapshot.dpr, 4);
    assert.equal(f.applies[1].snapshot.width, 390);
    assert.equal(f.applies[1].meta.forceLayout, false);
    f.clock.advanceTo(1500);
    assert.equal(f.applies.length, 2);
});

test('initial apply error throws synchronously, schedules nothing, and a new begin can retry', () => {
    const f = fixture();
    const failure = new Error('layout failed');
    f.onApply = () => { throw failure; };
    assert.throws(() => f.controller.begin('FeedEnter'), error => error === failure);
    assert.equal(f.clock.pending().length, 0);
    assert.equal(f.queries.length, 1);
    f.clock.advanceTo(10000);
    assert.equal(f.queries.length, 1);
    f.onApply = null;
    f.controller.begin('retry');
    assert.equal(f.applies[1].meta.forceLayout, true);
    f.clock.advanceTo(11500);
    assert.equal(f.applies.length, 2);
});

test('delayed apply error is thrown on that callback stack and clears the rest of the batch', () => {
    const f = fixture();
    const failure = new Error('draw failed');
    f.controller.begin('FeedEnter');
    f.clock.advanceTo(400);
    f.info = host({ windowHeight: 844 });
    f.onApply = () => { throw failure; };
    assert.throws(() => f.clock.advanceTo(800), error => error === failure);
    assert.equal(f.clock.pending().length, 0);
    f.clock.advanceTo(10000);
    assert.equal(f.queries.length, 5);
});

test('onError reports an apply failure once and does not leave a silent retry loop', () => {
    const errors = [];
    const failure = new Error('input update failed');
    const f = fixture({ onError: (error, meta) => errors.push({ error, meta }) });
    f.controller.begin('FeedEnter');
    f.clock.advanceTo(400);
    f.info = host({ windowHeight: 844 });
    f.onApply = () => { throw failure; };
    f.clock.advanceTo(800);
    assert.deepEqual(errors, [{ error: failure, meta: { reason: 'FeedEnter', phase: 'apply' } }]);
    assert.equal(f.clock.pending().length, 0);
    f.clock.advanceTo(100000);
    assert.equal(f.queries.length, 5);
    assert.equal(errors.length, 1);
});

test('thenable apply is rejected rather than treated as synchronous success', () => {
    const errors = [];
    const f = fixture({ onError: (error, meta) => errors.push({ error, meta }) });
    f.onApply = () => ({ then() {} });
    f.controller.begin('FeedEnter');
    assert.equal(errors.length, 1);
    assert.match(errors[0].error.message, /synchronously/);
    assert.equal(errors[0].meta.phase, 'apply');
    assert.equal(f.clock.pending().length, 0);
});

test('a scheduling error reports its phase and cancels the already registered frame', () => {
    const failure = new Error('timer unavailable');
    const errors = [];
    const f = fixture({ setTimeout() { throw failure; },
        onError: (error, meta) => errors.push({ error, meta }) });
    f.controller.begin('show');
    assert.deepEqual(errors, [{ error: failure, meta: { reason: 'show', phase: 'schedule' } }]);
    assert.equal(f.clock.pending().length, 0);
    f.clock.advanceTo(100000);
    assert.equal(f.queries.length, 1);
});

for (const method of ['hide', 'dispose']) {
    test('reentrant ' + method + ' from synchronous apply does not leak a new batch', () => {
        const f = fixture();
        f.onApply = () => f.controller[method]();
        f.controller.begin('FeedEnter');
        assert.equal(f.clock.pending().length, 0);
        f.clock.advanceTo(100000);
        assert.equal(f.queries.length, 1);
    });
}

test('reentrant begin from apply leaves only the newest batch scheduled', () => {
    const f = fixture();
    f.onApply = (snapshot, meta) => {
        if (meta.reason === 'outer') f.controller.begin('inner');
    };
    f.controller.begin('outer');
    assert.equal(f.clock.pending().length, 5);
    assert.deepEqual(f.applies.map(call => call.meta.reason), ['outer', 'inner']);
    f.clock.advanceTo(1500);
    assert.equal(f.queries.length, 7);
    assert.equal(f.applies.length, 2);
});

test('failure in an old reentrant apply does not cancel a newer successful batch', () => {
    const errors = [];
    const failure = new Error('old apply failed after reentry');
    const f = fixture({ onError: (error, meta) => errors.push({ error, meta }) });
    f.onApply = (snapshot, meta) => {
        if (meta.reason === 'outer') {
            f.controller.begin('inner');
            throw failure;
        }
    };
    f.controller.begin('outer');
    assert.deepEqual(errors, [{ error: failure, meta: { reason: 'outer', phase: 'apply' } }]);
    assert.equal(f.clock.pending().length, 5);
    f.clock.advanceTo(1500);
    assert.equal(f.queries.length, 7);
});

function guardedContext() {
    const context = vm.createContext({});
    for (const name of ['window', 'document', 'navigator', 'screen', 'canvas', 'tt',
        'GameGlobal', 'globalThis', 'setInterval', 'setTimeout', 'clearTimeout',
        'requestAnimationFrame', 'cancelAnimationFrame', 'addEventListener', 'onWindowResize']) {
        Object.defineProperty(context, name, {
            configurable: true,
            get() { throw new Error('unexpected global access: ' + name); },
            set() { throw new Error('unexpected global mutation: ' + name); }
        });
    }
    vm.runInContext('Number.isFinite = undefined; Object.assign = undefined; Array.from = undefined;' +
        'Promise = undefined; Map = undefined; Set = undefined;', context);
    return context;
}

test('browser UMD uses only injected scheduling, with no host registration or post-ES5 runtime APIs', () => {
    const context = guardedContext();
    vm.runInContext(viewportSource, context);
    const before = Object.getOwnPropertyNames(context);
    vm.runInContext(source, context);
    assert.deepEqual(Object.getOwnPropertyNames(context).filter(name => !before.includes(name)),
        ['createFeedViewportController']);
    const f = fixture(undefined, context.createFeedViewportController);
    f.controller.begin('FeedEnter');
    f.clock.advanceTo(1500);
    assert.deepEqual(f.queries, [0, 16, 150, 400, 800, 1500]);
    assert.equal(f.applies.length, 1);
    f.controller.dispose();
});

test('AMD requests only its viewport dependency and does not create a browser global', () => {
    const context = guardedContext();
    let exported;
    context.define = (dependencies, factory) => {
        assert.deepEqual(Array.from(dependencies), ['./feed-viewport']);
        exported = factory(createFeedViewport);
    };
    context.define.amd = {};
    vm.runInContext(source, context);
    assert.equal(context.createFeedViewportController, undefined);
    const f = fixture(undefined, exported);
    f.controller.begin('show');
    f.clock.advanceTo(1500);
    assert.equal(f.queries.length, 6);
});

test('CommonJS takes precedence over AMD and requires exactly the sibling module', () => {
    const context = guardedContext();
    context.module = { exports: {} };
    context.require = name => {
        assert.equal(name, './feed-viewport.js');
        return createFeedViewport;
    };
    context.define = () => assert.fail('AMD must not run in CommonJS');
    context.define.amd = {};
    vm.runInContext(source, context);
    assert.equal(context.createFeedViewportController, undefined);
    const f = fixture(undefined, context.module.exports);
    f.controller.begin('show');
    f.clock.advanceTo(1500);
    assert.equal(f.queries.length, 6);
});
