// 当前窗口契约：只测量并同步宿主窗口代理，绘制缓冲由Unity Screen.SetResolution维护。
mergeInto(LibraryManager.library, {
  $FeedViewportState: {
    api: null, model: null, receiver: '', handler: null, attached: false, active: false, event: null,
    create: function createFeedViewport(options) {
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
    },
    syncDimension: function (target, key, value) {
      if (!target) return false;
      if (Number(target[key]) === value) return true;
      try { target[key] = value; } catch (_) {}
      return Number(target[key]) === value;
    },
    syncWindow: function (target, width, height) {
      if (!target) return false;
      var oldWidth = target.innerWidth, oldHeight = target.innerHeight;
      var widthReady = this.syncDimension(target, 'innerWidth', width);
      var heightReady = this.syncDimension(target, 'innerHeight', height);
      if (widthReady && heightReady) return true;
      // 不可写代理不能留下半更新的输入坐标系。
      try { if (target.innerWidth !== oldWidth) target.innerWidth = oldWidth; } catch (_) {}
      try { if (target.innerHeight !== oldHeight) target.innerHeight = oldHeight; } catch (_) {}
      return false;
    },
    read: function () {
      if (!this.model) return {};
      var snapshot = this.model.read(this.event);
      this.event = null;
      var canvas = typeof Module !== 'undefined' ? Module.canvas : null;
      var hostWindow = typeof window !== 'undefined' ? window : null;
      var valid = typeof snapshot.width === 'number' && snapshot.width > 0 && typeof snapshot.height === 'number' && snapshot.height > 0;
      var inputReady = valid && this.syncWindow(hostWindow, snapshot.width, snapshot.height);
      return {
        width: snapshot.width, height: snapshot.height, dpr: snapshot.dpr,
        basis: snapshot.basis, revision: snapshot.revision, geometryChanged: snapshot.geometryChanged,
        canvasWidth: canvas ? Number(canvas.width) : 0, canvasHeight: canvas ? Number(canvas.height) : 0,
        inputReady: inputReady
      };
    },
    init: function (receiver) {
      var api = typeof tt !== 'undefined' ? tt : null;
      if (!api || typeof api.getSystemInfoSync !== 'function') return 0;
      var state = this;
      this.api = api; this.receiver = receiver; this.active = true;
      if (!this.model) this.model = this.create({getSystemInfo: function () { return api.getSystemInfoSync(); }});
      if (!this.handler) this.handler = function (event) {
        if (!state.active) return;
        state.event = event;
        if (typeof Module !== 'undefined' && typeof Module.SendMessage === 'function')
          Module.SendMessage(state.receiver, 'OnFeedViewportChanged', '');
        else if (typeof SendMessage === 'function') SendMessage(state.receiver, 'OnFeedViewportChanged', '');
      };
      if (!this.attached && typeof api.onWindowResize === 'function') {
        api.onWindowResize(this.handler); this.attached = true;
      }
      var info = {};
      try { info = api.getSystemInfoSync() || {}; } catch (_) {}
      return /ios|iphone|ipad/i.test(String(info.platform || '') + ' ' + String(info.system || '')) ? 2 : 1;
    },
    dispose: function () {
      this.active = false; this.receiver = ''; this.event = null; this.model = null;
      if (this.attached && this.api && typeof this.api.offWindowResize === 'function') {
        this.api.offWindowResize(this.handler); this.attached = false;
      }
    }
  },
  FeedViewport_Init__deps: ['$FeedViewportState'],
  FeedViewport_Init: function (receiver) { return FeedViewportState.init(UTF8ToString(receiver)); },
  FeedViewport_Read__deps: ['$FeedViewportState'],
  FeedViewport_Read: function () {
    var text = JSON.stringify(FeedViewportState.read());
    var size = lengthBytesUTF8(text) + 1, buffer = _malloc(size);
    stringToUTF8(text, buffer, size);
    return buffer;
  },
  FeedViewport_Dispose__deps: ['$FeedViewportState'],
  FeedViewport_Dispose: function () { FeedViewportState.dispose(); }
});
