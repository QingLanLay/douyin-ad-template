/* Bounded ES5 scheduling; the caller owns lifecycle, engine layout and drawing. */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory(require('./feed-viewport.js'));
    } else if (typeof define === 'function' && define.amd) {
        define(['./feed-viewport'], factory);
    } else {
        root.createFeedViewportController = factory(root.createFeedViewport);
    }
}(this, function (createFeedViewport) {
    'use strict';

    /**
     * Required injections: getSystemInfo, apply, requestAnimationFrame,
     * cancelAnimationFrame, setTimeout, clearTimeout. No host listeners are added.
     *
     * begin(reason, resizeEvent?) cancels the previous batch, reads immediately,
     * then checks once next frame and at checkDelays (default 150/400/800/1500ms).
     * checkDelays is a copied, finite array of nonnegative finite milliseconds;
     * [] keeps only the immediate and next-frame checks. It is not an interval.
     * Forward existing FeedEnter/show/resize handlers to begin and hide to hide().
     *
     * apply(snapshot, { reason, forceLayout }) MUST synchronously perform the
     * engine's own layout/drawing/input updates. The first valid sample of each
     * batch forces layout; subsequent samples apply only when geometry changes.
     * Unknown dimensions never reach apply. DPR policy remains the caller's.
     * A thenable return is an error, not successful asynchronous application.
     *
     * On read/apply/scheduling failure this batch stops; onError(error,
     * { reason, phase }) is called if supplied, otherwise the error is thrown
     * on the same begin/timer/frame call stack. A new begin can retry afterward.
     * hide/cancel are identical, reusable cancellation; dispose is permanent and
     * later begin calls are no-ops. snapshot() never queries the host and returns
     * the measurement module's live snapshot (copy fields to retain history).
     */
    function createFeedViewportController(options) {
        var required = ['getSystemInfo', 'apply', 'requestAnimationFrame',
            'cancelAnimationFrame', 'setTimeout', 'clearTimeout'];
        var defaults = [150, 400, 800, 1500];
        var delays;
        var viewport;
        var apply;
        var onError;
        var requestFrame;
        var cancelFrame;
        var scheduleTimeout;
        var cancelTimeout;
        var epoch = 0;
        var active = null;
        var disposed = false;
        var i;

        options = options || {};
        if (typeof createFeedViewport !== 'function') {
            throw new TypeError('createFeedViewport dependency must be a function');
        }
        for (i = 0; i < required.length; i += 1) {
            if (typeof options[required[i]] !== 'function') {
                throw new TypeError(required[i] + ' must be a function');
            }
        }
        if (options.onError != null && typeof options.onError !== 'function') {
            throw new TypeError('onError must be a function');
        }
        delays = options.checkDelays === undefined ? defaults : options.checkDelays;
        if (!Array.isArray(delays)) {
            throw new TypeError('checkDelays must be a finite array of milliseconds');
        }
        delays = delays.slice();
        for (i = 0; i < delays.length; i += 1) {
            if (typeof delays[i] !== 'number' || !isFinite(delays[i]) || delays[i] < 0) {
                throw new TypeError('checkDelays must contain nonnegative finite numbers');
            }
        }

        apply = options.apply;
        onError = options.onError;
        requestFrame = options.requestAnimationFrame;
        cancelFrame = options.cancelAnimationFrame;
        scheduleTimeout = options.setTimeout;
        cancelTimeout = options.clearTimeout;
        viewport = createFeedViewport({ getSystemInfo: options.getSystemInfo });

        function isCurrent(batch) {
            return !disposed && active === batch && batch.epoch === epoch;
        }

        function clearJob(job) {
            job.pending = false;
            if (job.registered) {
                if (job.kind === 'frame') {
                    cancelFrame(job.id);
                } else {
                    cancelTimeout(job.id);
                }
            }
        }

        function cancel() {
            var previous = active;
            var j;
            epoch += 1;
            active = null;
            if (previous) {
                for (j = 0; j < previous.jobs.length; j += 1) {
                    if (previous.jobs[j].pending) {
                        clearJob(previous.jobs[j]);
                    }
                }
            }
        }

        function fail(batch, error, phase) {
            // A reentrant apply may already have started another batch.
            if (active === batch) {
                cancel();
            }
            if (onError) {
                onError(error, { reason: batch.reason, phase: phase });
            } else {
                throw error;
            }
        }

        function positive(value) {
            return typeof value === 'number' && isFinite(value) && value > 0;
        }

        function check(batch, resizeEvent) {
            var current;
            var result;
            if (!isCurrent(batch)) {
                return;
            }
            try {
                current = viewport.read(resizeEvent);
            } catch (error) {
                fail(batch, error, 'read');
                return;
            }
            if (!isCurrent(batch) || !positive(current.width) || !positive(current.height)) {
                return;
            }
            if (batch.forceLayout || current.changed || current.geometryChanged) {
                try {
                    result = apply(current, {
                        reason: batch.reason,
                        forceLayout: batch.forceLayout
                    });
                    if (result && typeof result.then === 'function') {
                        throw new TypeError('apply must complete synchronously; thenables are not supported');
                    }
                } catch (error) {
                    fail(batch, error, 'apply');
                    return;
                }
                if (isCurrent(batch)) {
                    batch.forceLayout = false;
                }
            }
        }

        function enqueue(batch, kind, delay) {
            var job = { kind: kind, id: null, registered: false, pending: true };
            function callback() {
                if (!job.pending || !isCurrent(batch)) {
                    return;
                }
                job.pending = false;
                check(batch);
            }
            batch.jobs.push(job);
            job.id = kind === 'frame'
                ? requestFrame(callback) : scheduleTimeout(callback, delay);
            job.registered = true;
            // Also handle injected schedulers that reenter before returning an ID.
            if (!isCurrent(batch)) {
                clearJob(job);
            }
        }

        function begin(reason, resizeEvent) {
            var batch;
            var j;
            if (disposed) {
                return viewport.snapshot();
            }
            cancel();
            batch = {
                epoch: epoch,
                reason: reason == null ? 'begin' : reason,
                forceLayout: true,
                jobs: []
            };
            active = batch;
            check(batch, resizeEvent);
            if (isCurrent(batch)) {
                try {
                    enqueue(batch, 'frame');
                    for (j = 0; j < delays.length && isCurrent(batch); j += 1) {
                        enqueue(batch, 'timeout', delays[j]);
                    }
                } catch (error) {
                    fail(batch, error, 'schedule');
                }
            }
            return viewport.snapshot();
        }

        function dispose() {
            disposed = true;
            cancel();
        }

        function snapshot() {
            return viewport.snapshot();
        }

        return {
            begin: begin,
            hide: cancel,
            cancel: cancel,
            dispose: dispose,
            snapshot: snapshot
        };
    }

    return createFeedViewportController;
}));
