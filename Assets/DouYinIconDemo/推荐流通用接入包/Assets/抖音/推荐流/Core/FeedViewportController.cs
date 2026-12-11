using System;
using System.Collections;
using System.Runtime.InteropServices;
using UnityEngine;

/// <summary>推荐流窗口交接：按宿主当前窗口做有界复测，由Unity自己调整绘制缓冲与输入。</summary>
public sealed class FeedViewportController : IDisposable
{
    [Serializable]
    private sealed class Snapshot
    {
        public float width, height, dpr;
        public int canvasWidth, canvasHeight;
        public bool geometryChanged, inputReady;
    }

    private readonly MonoBehaviour owner;
    private Coroutine pending;
    private bool visible, initialized, warned;
    private bool ios;
    private float renderScale;
    private float previousWidth, previousHeight;
    private int lastRequestedWidth, lastRequestedHeight;
    private static readonly float[] CheckTimes = { 0f, 0f, .15f, .4f, .8f, 1.5f };

#if UNITY_WEBGL && !UNITY_EDITOR
    [DllImport("__Internal")] private static extern int FeedViewport_Init(string receiver);
    [DllImport("__Internal")] private static extern string FeedViewport_Read();
    [DllImport("__Internal")] private static extern void FeedViewport_Dispose();
#endif

    public FeedViewportController(MonoBehaviour owner) { this.owner = owner; }

    /// <summary>预览、FeedEnter、前台恢复或真实resize启动新批次；不会常驻轮询。</summary>
    public void Begin()
    {
#if UNITY_WEBGL && !UNITY_EDITOR
        if (!initialized)
        {
            int mode = FeedViewport_Init(owner.gameObject.name);
            if (mode == 0) return; // 普通浏览器/非抖音不接管。
            initialized = true;
            ios = mode == 2;
        }
        visible = true;
        StopPending();
        pending = owner.StartCoroutine(CheckWindow());
#endif
    }

    public void OnHostResize() { if (visible) Begin(); }
    public void Hide() { visible = false; StopPending(); }
    private void StopPending()
    {
        if (pending != null && owner != null) owner.StopCoroutine(pending);
        pending = null;
    }

    private IEnumerator CheckWindow()
    {
        float started = Time.realtimeSinceStartup;
        int count = ios ? CheckTimes.Length : 1;
        bool yieldedAfterFirst = false;
        for (int i = 0; i < count && visible; i++)
        {
            if (i == 1 && !yieldedAfterFirst) yield return null;
            else if (i > 1)
            {
                float wait = CheckTimes[i] - (Time.realtimeSinceStartup - started);
                if (wait > 0) yield return new WaitForSecondsRealtime(wait);
            }
            if (!visible) break;
            if (ApplySnapshot(i == 0))
            {
                // SetResolution在Unity帧尾生效，下一帧再刷新UGUI；不直接清空JS Canvas。
                yield return null;
                if (i == 0) yieldedAfterFirst = true;
                if (visible) Canvas.ForceUpdateCanvases();
            }
        }
        pending = null;
    }

    private bool ApplySnapshot(bool forceLayout)
    {
#if UNITY_WEBGL && !UNITY_EDITOR
        Snapshot next;
        try { next = JsonUtility.FromJson<Snapshot>(FeedViewport_Read()); }
        catch (Exception e) { WarnOnce("无法读取窗口快照：" + e.Message); return false; }
        if (next == null || !Valid(next.width) || !Valid(next.height)) return false;
        if (!next.inputReady)
        {
            WarnOnce("当前SDK窗口代理仍是旧尺寸且不可同步；保留原缓冲，需按该SDK适配，不猜测输入缩放。");
            return false;
        }
        float bufferWidth = next.canvasWidth > 0 ? next.canvasWidth : Screen.width;
        if (!Valid(bufferWidth)) return false;
        if (!Valid(renderScale)) renderScale = bufferWidth / next.width;
        // 允许项目本身在稳定窗口下调整画质；保留其实际横向渲染比例，不强制原生DPR。
        else if (Valid(previousWidth) && next.width == previousWidth && next.height == previousHeight && Screen.width != lastRequestedWidth)
            renderScale = bufferWidth / previousWidth;
        int width = Mathf.Max(1, Mathf.RoundToInt(next.width * renderScale));
        int height = Mathf.Max(1, Mathf.RoundToInt(next.height * renderScale));
        bool changed = next.width != previousWidth || next.height != previousHeight;
        previousWidth = next.width; previousHeight = next.height;
        lastRequestedWidth = width; lastRequestedHeight = height;
        if (Screen.width != width || Screen.height != height)
        {
            Screen.SetResolution(width, height, Screen.fullScreenMode);
            return true;
        }
        if (changed || next.geometryChanged || forceLayout) Canvas.ForceUpdateCanvases();
#endif
        return false;
    }

    private static bool Valid(float value) { return value > 0 && !float.IsNaN(value) && !float.IsInfinity(value); }
    private void WarnOnce(string message)
    {
        if (warned) return;
        warned = true;
        Debug.LogWarning("[FeedViewport] " + message);
    }

    public void Dispose()
    {
        Hide();
#if UNITY_WEBGL && !UNITY_EDITOR
        if (initialized) FeedViewport_Dispose();
#endif
        initialized = false;
    }
}
