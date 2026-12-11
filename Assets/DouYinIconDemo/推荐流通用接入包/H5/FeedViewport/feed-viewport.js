/* Standalone ES5 viewport measurement. No host, canvas or scheduler ownership. */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else if (typeof define === 'function' && define.amd) {
        define([], factory);
    } else {
        root.createFeedViewport = factory();
    }
}(this, function () {
    'use strict';

    /* FEED_VIEWPORT_FACTORY_BEGIN */
    /**
     * createFeedViewport({ getSystemInfo: function () { return hostInfo; } })
     *
     * Construction and snapshot() do not query the host. read(event?) queries once
     * and returns the same plain object as snapshot(), updated in place. Copy its
     * fields yourself if a historical snapshot is needed.
     *
     * Unknown width/height/dpr are null. Only the first read may use screen as a
     * fallback. All later reads require a valid window pair or explicit event.
     * DPR is measured, never defaulted, clamped or applied to a drawing buffer.
     *
     * revision starts at 0 and increments once per read changing width/height/dpr.
     * changed and geometryChanged describe that read and are intentionally equal:
     * basis and system are diagnostic, and cannot trigger geometry revisions.
     * basis: unavailable | window | screen-fallback | resize-event |
     *        last-valid-viewport (retained despite unavailable/stale query).
     *
     * getSystemInfo failures retain the last successful diagnostic sample. system
     * is a shallow copy of relevant host fields; safeArea is diagnostic only.
     * No globals, listeners, timers, canvas writes or project dependencies are used
     * by this function. The marker-delimited declaration can be embedded directly.
     */
    function createFeedViewport(options) {
        var getSystemInfo = options && typeof options.getSystemInfo === 'function'
            ? options.getSystemInfo : null;
        var firstRead = true;
        var lastSystemWidth = null;
        var lastSystemHeight = null;
        var current = {
            width: null,
            height: null,
            dpr: null,
            basis: 'unavailable',
            revision: 0,
            changed: false,
            geometryChanged: false,
            system: null
        };

        function positive(value) {
            return typeof value === 'number' && isFinite(value) && value > 0;
        }

        function validPair(value, widthKey, heightKey) {
            return !!value && positive(value[widthKey]) && positive(value[heightKey]);
        }

        function read(resizeEvent) {
            var info = null;
            var size = null;
            var width = current.width;
            var height = current.height;
            var dpr = current.dpr;
            var basis = width === null ? 'unavailable' : 'last-valid-viewport';
            var validWindow;
            var systemChanged;
            var geometryChanged;

            if (getSystemInfo) {
                try {
                    info = getSystemInfo();
                } catch (error) {
                    info = null;
                }
            }
            if (!info || typeof info !== 'object') {
                info = null;
            }

            if (info) {
                current.system = {
                    windowWidth: info.windowWidth,
                    windowHeight: info.windowHeight,
                    screenWidth: info.screenWidth,
                    screenHeight: info.screenHeight,
                    pixelRatio: info.pixelRatio,
                    platform: info.platform,
                    system: info.system,
                    safeArea: info.safeArea
                };
                if (positive(info.pixelRatio)) {
                    dpr = info.pixelRatio;
                }
            }

            validWindow = validPair(info, 'windowWidth', 'windowHeight');
            systemChanged = validWindow && (
                info.windowWidth !== lastSystemWidth ||
                info.windowHeight !== lastSystemHeight
            );

            if (resizeEvent) {
                if (validPair(resizeEvent.size, 'windowWidth', 'windowHeight')) {
                    size = resizeEvent.size;
                } else if (validPair(resizeEvent, 'windowWidth', 'windowHeight')) {
                    size = resizeEvent;
                }
            }

            if (size) {
                width = size.windowWidth;
                height = size.windowHeight;
                basis = 'resize-event';
            } else if (validWindow && (firstRead || systemChanged)) {
                width = info.windowWidth;
                height = info.windowHeight;
                basis = 'window';
            } else if (firstRead && validPair(info, 'screenWidth', 'screenHeight')) {
                width = info.screenWidth;
                height = info.screenHeight;
                basis = 'screen-fallback';
            } else if (validWindow && width === info.windowWidth && height === info.windowHeight) {
                basis = 'window';
            }

            // Record the query even when the event wins. An unchanged query on
            // later reads must not undo the event's newer window dimensions.
            if (validWindow) {
                lastSystemWidth = info.windowWidth;
                lastSystemHeight = info.windowHeight;
            } else if (firstRead && validPair(info, 'screenWidth', 'screenHeight')) {
                // Match the initial fallback baseline without following screen
                // changes later. This also protects an event from a late query
                // which still reports the original screen-sized window.
                lastSystemWidth = info.screenWidth;
                lastSystemHeight = info.screenHeight;
            }

            geometryChanged = width !== current.width || height !== current.height || dpr !== current.dpr;
            current.width = width;
            current.height = height;
            current.dpr = dpr;
            current.basis = basis;
            current.changed = geometryChanged;
            current.geometryChanged = geometryChanged;
            if (geometryChanged) {
                current.revision += 1;
            }
            firstRead = false;
            return current;
        }

        function snapshot() {
            return current;
        }

        return { read: read, snapshot: snapshot };
    }
    /* FEED_VIEWPORT_FACTORY_END */

    return createFeedViewport;
}));
